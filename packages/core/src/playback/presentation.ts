import { quantile } from '../stats/stats.ts';
import { applyMap, linearMap, type AudioSec, type LinearMap, type PerfMs } from '../time/time.ts';

/**
 * Presentation map present(A) → P (ARCHITECTURE §4.3, §4.9): when the frame scheduled at audio
 * time A leaves the device, on the performance clock. Fed with timestamp pairs from
 * getOutputTimestamp() / AAudio (mode 'timestamps'), or with (currentTime, performance.now())
 * pairs read together (mode 'paired', which then adds the reported output latency).
 *
 * A least-squares line over a sliding window, refitted without outliers. A refit may move the
 * prediction by at most `maxStepMs` per update, so the correction controller never sees a jump.
 */

export interface PresentationSample {
  readonly audioSec: number;
  readonly perfMs: number;
}

export interface PresentationOptions {
  readonly mode: 'timestamps' | 'paired';
  /** Paired mode only: baseLatency + outputLatency, ms. */
  readonly latencyMs: number;
  readonly windowSize: number;
  /** Largest change of the predicted P at the newest sample between two fits. */
  readonly maxStepMs: number;
  /** Largest change of the fitted drift between two fits. */
  readonly maxSlopeStepPpm: number;
  /** A drift beyond this (audio vs performance clock) means bad samples: rate is held at 1. */
  readonly maxDriftPpm: number;
}

export const DEFAULT_PRESENTATION: PresentationOptions = {
  mode: 'timestamps',
  latencyMs: 0,
  windowSize: 256,
  maxStepMs: 0.25,
  maxSlopeStepPpm: 2,
  maxDriftPpm: 1_000,
};

const MIN_SAMPLES = 4;
/** The slope is refitted only from this many samples; until then the previous one is kept. */
const SLOPE_SAMPLES = 32;
/** This many consecutive samples off the line in one direction mean the latency itself changed. */
const STEP_RUN = 8;

interface Line {
  readonly a0: number;
  readonly p0: number;
  /** ms of P per s of A. */
  readonly slope: number;
}

function fitLine(samples: readonly PresentationSample[], a0: number): Line {
  const n = samples.length;
  let sa = 0;
  let sp = 0;
  for (const s of samples) {
    sa += s.audioSec - a0;
    sp += s.perfMs;
  }
  const ma = sa / n;
  const mp = sp / n;
  let saa = 0;
  let sap = 0;
  for (const s of samples) {
    const da = s.audioSec - a0 - ma;
    saa += da * da;
    sap += da * (s.perfMs - mp);
  }
  const slope = saa > 0 ? sap / saa : 1000;
  return { a0, p0: mp - slope * ma, slope };
}

const predict = (line: Line, audioSec: number) => line.p0 + line.slope * (audioSec - line.a0);

export class PresentationMapEstimator {
  readonly #options: PresentationOptions;
  readonly #samples: PresentationSample[] = [];
  #line: Line | null = null;
  /** Whether a slope has been fitted from enough samples (until then: nominal rate). */
  #slopeEstablished = false;

  constructor(options: Partial<PresentationOptions> = {}) {
    this.#options = { ...DEFAULT_PRESENTATION, ...options };
  }

  get sampleCount(): number {
    return this.#samples.length;
  }

  /** Drops everything (e.g. the stream restarted or the output device changed). */
  reset(): void {
    this.#samples.length = 0;
    this.#line = null;
    this.#slopeEstablished = false;
  }

  add(sample: PresentationSample): void {
    if (!Number.isFinite(sample.audioSec) || !Number.isFinite(sample.perfMs)) return;
    const last = this.#samples[this.#samples.length - 1];
    // timestamps must advance; a repeated pair carries no information
    if (last !== undefined && sample.audioSec <= last.audioSec) return;
    this.#samples.push(sample);
    if (this.#samples.length > this.#options.windowSize) this.#samples.shift();
    this.#refit();
  }

  /** present(): A → P, or null until there are enough samples. */
  map(): LinearMap<AudioSec, PerfMs> | null {
    const line = this.#line;
    if (line === null) return null;
    return linearMap(line.a0 as AudioSec, line.p0 as PerfMs, line.slope);
  }

  #refit(): void {
    const samples = this.#samples;
    const newest = samples[samples.length - 1];
    if (newest === undefined || samples.length < MIN_SAMPLES) return;
    const a0 = newest.audioSec;
    const previous = this.#line;

    // A route or buffer change shifts every new sample: restart the window from the recent ones.
    if (previous !== null && samples.length > STEP_RUN) {
      const recent = samples.slice(-STEP_RUN).map((x) => x.perfMs - predict(previous, x.audioSec));
      const older = samples
        .slice(0, -STEP_RUN)
        .map((x) => Math.abs(x.perfMs - predict(previous, x.audioSec)));
      const noise = 4 * quantile(older, 0.5) + 0.2;
      if (recent.every((r) => r > noise) || recent.every((r) => r < -noise))
        samples.splice(0, samples.length - STEP_RUN);
    }

    let line = fitLine(samples, a0);
    const residuals = samples.map((x) => x.perfMs - predict(line, x.audioSec));
    const spread = quantile(residuals.map(Math.abs), 0.5);
    const kept = samples.filter((_, i) => Math.abs(residuals[i] ?? 0) <= 3 * spread + 0.05);
    if (kept.length >= MIN_SAMPLES && kept.length < samples.length) line = fitLine(kept, a0);

    // slope: from enough samples, plausible, and changing slowly
    let slope = line.slope;
    if (!(Math.abs((slope / 1000 - 1) * 1e6) <= this.#options.maxDriftPpm))
      slope = previous?.slope ?? 1000;
    if (!this.#slopeEstablished) {
      if (samples.length < SLOPE_SAMPLES) slope = 1000;
      else this.#slopeEstablished = true;
    } else if (previous !== null) {
      if (samples.length < SLOPE_SAMPLES) slope = previous.slope;
      const maxSlopeStep = this.#options.maxSlopeStepPpm * 1e-3;
      slope = Math.max(
        previous.slope - maxSlopeStep,
        Math.min(previous.slope + maxSlopeStep, slope),
      );
    }
    // offset at that slope: median residual of the kept samples
    const used = kept.length >= MIN_SAMPLES ? kept : samples;
    const offsets = used.map((x) => x.perfMs - slope * (x.audioSec - a0));
    let p0 =
      this.#options.mode === 'paired'
        ? quantile(offsets, 0.05) + this.#options.latencyMs
        : quantile(offsets, 0.5);

    if (previous !== null) {
      const step = p0 - predict(previous, a0);
      p0 =
        predict(previous, a0) +
        Math.max(-this.#options.maxStepMs, Math.min(this.#options.maxStepMs, step));
    }
    this.#line = { a0, p0, slope };
  }
}

/** Convenience: P at which audio time A is presented, through a map. */
export const presentAt = (map: LinearMap<AudioSec, PerfMs>, audioSec: number): number =>
  applyMap(map, audioSec as AudioSec);
