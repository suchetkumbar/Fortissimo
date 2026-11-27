import {
  assessOutputTimestamps,
  type FeatureEnv,
  type OutputTimestampAssessment,
  type OutputTimestampSample,
} from './checks.ts';

/** Reads capability flags from the real browser. No prompts, no audio. */
export function readFeatureEnv(): FeatureEnv {
  const hasAudioContext = typeof AudioContext === 'function';
  return {
    isSecureContext: window.isSecureContext,
    crossOriginIsolated: window.crossOriginIsolated,
    hasSharedArrayBuffer: typeof SharedArrayBuffer === 'function',
    hasAudioContext,
    hasAudioWorklet: typeof AudioWorkletNode === 'function',
    hasOutputLatency: hasAudioContext && 'outputLatency' in AudioContext.prototype,
    hasGetOutputTimestamp:
      hasAudioContext && typeof AudioContext.prototype.getOutputTimestamp === 'function',
    hasWakeLock: 'wakeLock' in navigator,
    hasGetUserMedia:
      'mediaDevices' in navigator && typeof navigator.mediaDevices.getUserMedia === 'function',
    hasBatteryApi: 'getBattery' in navigator,
    userAgent: navigator.userAgent,
  };
}

export interface AudioProbeResult {
  readonly state: AudioContextState;
  readonly sampleRateHz: number;
  readonly baseLatencyMs: number | null;
  readonly outputLatencyMs: number | null;
  readonly worklet: { readonly ok: true } | { readonly ok: false; readonly error: string };
  readonly outputTimestamp: OutputTimestampAssessment;
}

const PROBE_PROCESSOR = 'fortissimo-probe';
const PROBE_WORKLET_SOURCE = `registerProcessor('${PROBE_PROCESSOR}', class extends AudioWorkletProcessor {
  process() { return true; }
});`;

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const errorText = (error: unknown) =>
  error instanceof Error ? `${error.name}: ${error.message}` : String(error);
const toMs = (seconds: number | undefined) =>
  seconds === undefined || !Number.isFinite(seconds) ? null : seconds * 1000;

/**
 * Starts a silent AudioContext and measures it. Must be called from a user gesture (tap), because
 * browsers only start audio after one.
 */
export async function runAudioProbe(): Promise<AudioProbeResult> {
  const context = new AudioContext({ latencyHint: 'interactive' });
  const resumed = context.resume();
  // A silent source keeps the graph rendering, so latency and timestamps reflect real output.
  const silence = new ConstantSourceNode(context, { offset: 0 });
  silence.connect(context.destination);
  silence.start();

  try {
    await Promise.race([resumed, delay(2_000)]);

    let worklet: AudioProbeResult['worklet'];
    const moduleUrl = URL.createObjectURL(
      new Blob([PROBE_WORKLET_SOURCE], { type: 'text/javascript' }),
    );
    try {
      await context.audioWorklet.addModule(moduleUrl);
      new AudioWorkletNode(context, PROBE_PROCESSOR).disconnect();
      worklet = { ok: true };
    } catch (error) {
      worklet = { ok: false, error: errorText(error) };
    } finally {
      URL.revokeObjectURL(moduleUrl);
    }

    let samples: OutputTimestampSample[] | null = null;
    if (typeof context.getOutputTimestamp === 'function') {
      samples = [];
      for (let i = 0; i < 12; i += 1) {
        const stamp = context.getOutputTimestamp();
        samples.push({
          contextTimeSec: stamp.contextTime ?? 0,
          performanceTimeMs: stamp.performanceTime ?? 0,
          perfNowMs: performance.now(),
        });
        await delay(50);
      }
    } else {
      await delay(600);
    }

    return {
      state: context.state,
      sampleRateHz: context.sampleRate,
      baseLatencyMs: toMs(context.baseLatency),
      outputLatencyMs: 'outputLatency' in context ? toMs(context.outputLatency) : null,
      worklet,
      outputTimestamp: assessOutputTimestamps(samples),
    };
  } finally {
    silence.stop();
    await context.close();
  }
}

export type MicProbeResult =
  | {
      readonly status: 'granted';
      /** What the browser actually applied; processing must be off for measurements. */
      readonly settings: {
        /** Newer browsers may report a mode string ("all", "remote-only") instead of a boolean. */
        readonly echoCancellation: boolean | string | null;
        readonly noiseSuppression: boolean | null;
        readonly autoGainControl: boolean | null;
        readonly channelCount: number | null;
        readonly sampleRateHz: number | null;
      };
    }
  | { readonly status: 'denied' | 'unavailable' | 'error'; readonly error: string };

/** Asks for the microphone with all processing off, records nothing, and releases it at once. */
export async function runMicProbe(): Promise<MicProbeResult> {
  if (!('mediaDevices' in navigator)) {
    return { status: 'unavailable', error: 'navigator.mediaDevices is missing' };
  }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
        channelCount: 1,
      },
    });
    const track = stream.getAudioTracks()[0];
    const settings = track?.getSettings();
    for (const t of stream.getTracks()) t.stop();
    return {
      status: 'granted',
      settings: {
        echoCancellation: settings?.echoCancellation ?? null,
        noiseSuppression: settings?.noiseSuppression ?? null,
        autoGainControl: settings?.autoGainControl ?? null,
        channelCount: settings?.channelCount ?? null,
        sampleRateHz: settings?.sampleRate ?? null,
      },
    };
  } catch (error) {
    const name = error instanceof Error ? error.name : '';
    if (name === 'NotAllowedError' || name === 'SecurityError') {
      return { status: 'denied', error: errorText(error) };
    }
    if (name === 'NotFoundError' || name === 'OverconstrainedError') {
      return { status: 'unavailable', error: errorText(error) };
    }
    return { status: 'error', error: errorText(error) };
  }
}

export type WakeLockProbeResult =
  { readonly ok: true } | { readonly ok: false; readonly error: string };

/** Takes and immediately releases a screen wake lock. */
export async function runWakeLockProbe(): Promise<WakeLockProbeResult> {
  if (!('wakeLock' in navigator)) return { ok: false, error: 'navigator.wakeLock is missing' };
  try {
    const sentinel = await navigator.wakeLock.request('screen');
    await sentinel.release();
    return { ok: true };
  } catch (error) {
    return { ok: false, error: errorText(error) };
  }
}
