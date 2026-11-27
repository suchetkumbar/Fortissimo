/**
 * Feature detection as pure functions over injected values, so it can be unit tested without a
 * browser. `probes.ts` gathers the values from the real environment.
 */

export interface FeatureEnv {
  readonly isSecureContext: boolean;
  readonly crossOriginIsolated: boolean;
  readonly hasSharedArrayBuffer: boolean;
  readonly hasAudioContext: boolean;
  readonly hasAudioWorklet: boolean;
  readonly hasOutputLatency: boolean;
  readonly hasGetOutputTimestamp: boolean;
  readonly hasWakeLock: boolean;
  readonly hasGetUserMedia: boolean;
  readonly hasBatteryApi: boolean;
  readonly userAgent: string;
}

export type CheckStatus = 'ok' | 'warn' | 'fail' | 'info';

export interface Check {
  readonly id: string;
  readonly label: string;
  readonly status: CheckStatus;
  /** Plain-language consequence, shown next to the result. */
  readonly detail: string;
}

const check = (
  id: string,
  label: string,
  present: boolean,
  missing: Exclude<CheckStatus, 'ok'>,
  detail: string,
): Check => ({ id, label, status: present ? 'ok' : missing, detail });

export function staticChecks(env: FeatureEnv): Check[] {
  return [
    check(
      'secureContext',
      'Secure context (HTTPS)',
      env.isSecureContext,
      'fail',
      'Needed for the microphone, AudioWorklet and Wake Lock.',
    ),
    check(
      'crossOriginIsolated',
      'Cross-origin isolated',
      env.crossOriginIsolated,
      'fail',
      'Needed for precise timers and shared audio buffers.',
    ),
    check(
      'sharedArrayBuffer',
      'SharedArrayBuffer',
      env.hasSharedArrayBuffer,
      'fail',
      'Used for low-latency buffers between audio threads.',
    ),
    check('audioContext', 'Web Audio', env.hasAudioContext, 'fail', 'Required to play anything.'),
    check(
      'audioWorklet',
      'AudioWorklet',
      env.hasAudioWorklet,
      'fail',
      'Required for custom audio processing.',
    ),
    check(
      'outputLatency',
      'AudioContext.outputLatency',
      env.hasOutputLatency,
      'warn',
      'Missing: latency will come from acoustic measurement only.',
    ),
    check(
      'getOutputTimestamp',
      'AudioContext.getOutputTimestamp',
      env.hasGetOutputTimestamp,
      'warn',
      'Missing: the audio clock is mapped from paired clock samples instead.',
    ),
    check(
      'wakeLock',
      'Screen Wake Lock',
      env.hasWakeLock,
      'warn',
      'Missing: the screen may sleep and suspend audio; keep the phone awake manually.',
    ),
    check(
      'getUserMedia',
      'Microphone API',
      env.hasGetUserMedia,
      'fail',
      'Required for this device to measure others.',
    ),
    check(
      'battery',
      'Battery Status API',
      env.hasBatteryApi,
      'info',
      'Optional: lets low-battery devices take lighter duties.',
    ),
  ];
}

/**
 * Smallest positive step of a clock, in ms. Reads until it has seen `wantedSteps` steps or
 * `maxReads` reads. Returns null if the clock never moved.
 */
export function estimateTimerResolutionMs(
  read: () => number,
  maxReads = 200_000,
  wantedSteps = 50,
): number | null {
  let previous = read();
  let smallest = Number.POSITIVE_INFINITY;
  let steps = 0;
  for (let i = 0; i < maxReads && steps < wantedSteps; i += 1) {
    const current = read();
    const delta = current - previous;
    if (delta > 0) {
      smallest = Math.min(smallest, delta);
      steps += 1;
    }
    previous = current;
  }
  return Number.isFinite(smallest) ? smallest : null;
}

export interface OutputTimestampSample {
  readonly contextTimeSec: number;
  readonly performanceTimeMs: number;
  /** `performance.now()` read right after `getOutputTimestamp()`. */
  readonly perfNowMs: number;
}

export type OutputTimestampAssessment =
  | { readonly status: 'missing' }
  | { readonly status: 'zeros' }
  | { readonly status: 'stalled' }
  | { readonly status: 'implausible'; readonly reason: string }
  | {
      readonly status: 'ok';
      /** Audio clock rate relative to performance time (1 = same rate). */
      readonly clockRatio: number;
      /** How long ago the reported frame was presented, at the time of reading (median). */
      readonly lagMs: number;
    };

const MAX_CLOCK_RATIO_ERROR = 0.01;
const MIN_LAG_MS = -50;
const MAX_LAG_MS = 1_000;

/** Decides whether `getOutputTimestamp()` values are usable for the presentation map. */
export function assessOutputTimestamps(
  samples: readonly OutputTimestampSample[] | null,
): OutputTimestampAssessment {
  if (samples === null) return { status: 'missing' };
  if (samples.every((s) => s.contextTimeSec === 0 && s.performanceTimeMs === 0)) {
    return { status: 'zeros' };
  }
  const first = samples[0];
  const last = samples[samples.length - 1];
  if (
    first === undefined ||
    last === undefined ||
    last.contextTimeSec <= first.contextTimeSec ||
    last.performanceTimeMs <= first.performanceTimeMs
  ) {
    return { status: 'stalled' };
  }

  const clockRatio =
    ((last.contextTimeSec - first.contextTimeSec) * 1000) /
    (last.performanceTimeMs - first.performanceTimeMs);
  if (Math.abs(clockRatio - 1) > MAX_CLOCK_RATIO_ERROR) {
    return {
      status: 'implausible',
      reason: `audio/performance clock ratio ${clockRatio.toFixed(4)}`,
    };
  }

  const lagMs = median(samples.map((s) => s.perfNowMs - s.performanceTimeMs));
  if (lagMs < MIN_LAG_MS || lagMs > MAX_LAG_MS) {
    return { status: 'implausible', reason: `presentation time ${lagMs.toFixed(1)} ms from now` };
  }
  return { status: 'ok', clockRatio, lagMs };
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const upper = sorted[mid] ?? Number.NaN;
  const lower = sorted[mid - 1] ?? upper;
  return sorted.length % 2 === 0 ? (lower + upper) / 2 : upper;
}
