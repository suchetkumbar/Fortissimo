import { linearMap, type LinearMap, type PerfMs, type ServerMs } from '../time/time.ts';
import { lowerEnvelopeSlope } from './envelope.ts';
import type { NtpSample } from './ntp.ts';

export interface ClockSyncOptions {
  /** Sliding window length, in local ms. */
  readonly windowMs: number;
  /** Hard cap on samples kept. */
  readonly maxSamples: number;
  /** Fraction of the window (lowest RTT first) used for the offset fit (pitfall 9). */
  readonly keepFraction: number;
  /** Never fit fewer samples than this, if available. */
  readonly minKeep: number;
  /** Prior standard deviation of the drift. Keeps the slope near 0 until the data can say more. */
  readonly priorDriftPpm: number;
  /** Window span from which drift comes from the one-way delay envelopes instead of the regression. */
  readonly envelopeMinSpanMs: number;
  /** Huber threshold, in robust standard deviations. */
  readonly huberK: number;
  readonly irlsIterations: number;
  /** Lower bound on the residual noise estimate. */
  readonly noiseFloorMs: number;
  /** A sample this far from the prediction, beyond what its RTT can explain, counts towards a jump. */
  readonly jumpThresholdMs: number;
  /** Consecutive jump candidates needed to accept that the clock jumped. */
  readonly jumpConfirmations: number;
}

export const DEFAULT_CLOCK_SYNC_OPTIONS: ClockSyncOptions = {
  windowMs: 120_000,
  maxSamples: 600,
  keepFraction: 0.3,
  minKeep: 6,
  priorDriftPpm: 100,
  envelopeMinSpanMs: 20_000,
  huberK: 1.5,
  irlsIterations: 4,
  noiseFloorMs: 0.02,
  jumpThresholdMs: 3,
  jumpConfirmations: 3,
};

/** Where the drift estimate came from. */
export type DriftSource = 'regression' | 'envelope';

export interface ClockEstimate {
  /** server − client offset at the requested local time, ms. */
  readonly offsetMs: number;
  /** Server clock rate relative to this client's performance clock, ppm. */
  readonly driftPpm: number;
  readonly driftSource: DriftSource;
  /** One standard deviation of the fitted offset at that time (statistical error only), ms. */
  readonly offsetUncertaintyMs: number;
  /** Lowest RTT in the window; half of it bounds the unobservable asymmetry bias, ms. */
  readonly rttFloorMs: number;
  readonly sampleCount: number;
  readonly usedCount: number;
  /** syncMap: performance time → server time (ARCHITECTURE §4.2). */
  readonly map: LinearMap<PerfMs, ServerMs>;
}

interface Fit {
  /** Fit reference point: local time and offset. */
  readonly tcMs: number;
  readonly yRefMs: number;
  /** offset(t) = yRef + a + b · (t − tc) */
  readonly a: number;
  readonly b: number;
  readonly driftSource: DriftSource;
  readonly sigmaMs: number;
  /** Variance factors: var(offset at u) = σ² · (v00 + 2u·v01 + u²·v11). */
  readonly v00: number;
  readonly v01: number;
  readonly v11: number;
  readonly usedCount: number;
  readonly rttFloorMs: number;
}

const median = (values: readonly number[]) => {
  const s = [...values].sort((x, y) => x - y);
  const mid = s.length >> 1;
  return s.length % 2 === 1 ? (s[mid] ?? 0) : ((s[mid - 1] ?? 0) + (s[mid] ?? 0)) / 2;
};
/** Median absolute deviation scaled to a normal standard deviation. */
const robustSigma = (residuals: readonly number[]) => 1.4826 * median(residuals.map(Math.abs));

/**
 * Network clock sync from NTP samples (ARCHITECTURE §4.2).
 *
 * - Offset: the lowest-RTT samples, fitted with a robust (Huber IRLS) line against local time.
 * - Drift: while the window is short, the slope of that fit with a weak prior towards 0; once the
 *   window spans `envelopeMinSpanMs`, the slopes of the lower envelopes of the one-way series
 *   (Moon et al. 1999), which are several times more precise. The offset is then refitted with that
 *   slope fixed.
 *
 * Pure and deterministic: callers feed samples and ask for estimates at a local time.
 */
export class ClockSyncEstimator {
  readonly #options: ClockSyncOptions;
  #samples: NtpSample[] = [];
  #pendingJump: NtpSample[] = [];
  #fit: Fit | null = null;
  #fitDirty = false;
  #resets = 0;

  constructor(options: Partial<ClockSyncOptions> = {}) {
    this.#options = { ...DEFAULT_CLOCK_SYNC_OPTIONS, ...options };
  }

  /** How many times a clock jump made the estimator start over. */
  get resets(): number {
    return this.#resets;
  }

  reset(): void {
    this.#samples = [];
    this.#pendingJump = [];
    this.#fit = null;
    this.#fitDirty = false;
  }

  addSample(sample: NtpSample): void {
    if (this.#isJumpCandidate(sample)) {
      this.#pendingJump.push(sample);
      if (this.#pendingJump.length >= this.#options.jumpConfirmations) {
        this.#samples = this.#pendingJump;
        this.#pendingJump = [];
        this.#resets += 1;
        this.#fitDirty = true;
      }
      return;
    }
    this.#pendingJump = [];
    this.#samples.push(sample);
    this.#prune(sample.localMs);
    this.#fitDirty = true;
  }

  estimate(atLocalMs: PerfMs): ClockEstimate | null {
    const fit = this.#currentFit();
    if (fit === null) return null;
    const u = atLocalMs - fit.tcMs;
    const offsetMs = fit.yRefMs + fit.a + fit.b * u;
    const variance = fit.sigmaMs ** 2 * (fit.v00 + 2 * u * fit.v01 + u * u * fit.v11);
    return {
      offsetMs,
      driftPpm: fit.b * 1e6,
      driftSource: fit.driftSource,
      offsetUncertaintyMs: Math.sqrt(Math.max(variance, 0)),
      rttFloorMs: fit.rttFloorMs,
      sampleCount: this.#samples.length,
      usedCount: fit.usedCount,
      map: linearMap<PerfMs, ServerMs>(atLocalMs, (atLocalMs + offsetMs) as ServerMs, 1 + fit.b),
    };
  }

  #isJumpCandidate(sample: NtpSample): boolean {
    const fit = this.#currentFit();
    if (fit === null || fit.usedCount < this.#options.minKeep) return false;
    const predicted = fit.yRefMs + fit.a + fit.b * (sample.localMs - fit.tcMs);
    // Any path asymmetry moves the offset by at most rtt/2; only deviations beyond that are a jump.
    const unexplained = Math.abs(sample.offsetMs - predicted) - sample.rttMs / 2;
    return unexplained > this.#options.jumpThresholdMs;
  }

  #prune(latestLocalMs: number): void {
    const oldest = latestLocalMs - this.#options.windowMs;
    this.#samples = this.#samples.filter((s) => s.localMs >= oldest);
    if (this.#samples.length > this.#options.maxSamples) {
      this.#samples = this.#samples.slice(-this.#options.maxSamples);
    }
  }

  #currentFit(): Fit | null {
    if (this.#fitDirty) {
      this.#fit = this.#computeFit();
      this.#fitDirty = false;
    }
    return this.#fit;
  }

  #computeFit(): Fit | null {
    const o = this.#options;
    const all = this.#samples;
    if (all.length === 0) return null;

    const keepCount = Math.min(
      all.length,
      Math.max(Math.ceil(o.keepFraction * all.length), o.minKeep),
    );
    const kept = [...all].sort((x, y) => x.rttMs - y.rttMs).slice(0, keepCount);
    const rttFloorMs = kept[0]?.rttMs ?? Number.NaN;

    const tcMs = kept.reduce((sum, s) => sum + s.localMs, 0) / kept.length;
    const yRefMs = median(kept.map((s) => s.offsetMs));
    const u = kept.map((s) => s.localMs - tcMs);
    const y = kept.map((s) => s.offsetMs - yRefMs);

    const regression = this.#robustLine(u, y);
    const envelopeSlope = this.#envelopeSlope(all, yRefMs);
    if (envelopeSlope === null) {
      return {
        tcMs,
        yRefMs,
        ...regression,
        driftSource: 'regression',
        usedCount: kept.length,
        rttFloorMs,
      };
    }

    // Drift from the envelopes; refit only the offset with that slope fixed. The regression's slope
    // variance is kept as a conservative stand-in for the envelope slope's (which is smaller).
    const level = this.#robustLevel(y.map((yi, i) => yi - envelopeSlope * (u[i] ?? 0)));
    return {
      tcMs,
      yRefMs,
      a: level.a,
      b: envelopeSlope,
      driftSource: 'envelope',
      sigmaMs: level.sigmaMs,
      v00: level.v00,
      v01: 0,
      v11: regression.v11,
      usedCount: kept.length,
      rttFloorMs,
    };
  }

  /** (slope_forward − slope_reverse) / 2 over the whole window, if it spans long enough. */
  #envelopeSlope(samples: readonly NtpSample[], refMs: number): number | null {
    let minT = Number.POSITIVE_INFINITY;
    let maxT = Number.NEGATIVE_INFINITY;
    for (const s of samples) {
      minT = Math.min(minT, s.localMs);
      maxT = Math.max(maxT, s.localMs);
    }
    if (maxT - minT < this.#options.envelopeMinSpanMs) return null;
    // Subtract the reference offset first so the values are small (precision at ~1e12 ms).
    const forward = lowerEnvelopeSlope(
      samples.map((s) => ({ t: s.localMs, y: s.forwardMs - refMs })),
    );
    const reverse = lowerEnvelopeSlope(
      samples.map((s) => ({ t: s.localMs, y: s.reverseMs + refMs })),
    );
    if (forward === null || reverse === null) return null;
    return (forward - reverse) / 2;
  }

  /** Huber IRLS line y = a + b·u with a Gaussian prior (mean 0) on b. */
  #robustLine(u: readonly number[], y: readonly number[]) {
    const o = this.#options;
    const priorSlope = o.priorDriftPpm * 1e-6;
    let weights = y.map(() => 1);
    let sigmaMs = Math.max(o.noiseFloorMs, robustSigma(y));
    let a = 0;
    let b = 0;
    let v = { v00: 1, v01: 0, v11: 0 };
    for (let iteration = 0; iteration < o.irlsIterations; iteration += 1) {
      let s0 = 0;
      let s1 = 0;
      let s2 = 0;
      let sy = 0;
      let suy = 0;
      for (let i = 0; i < y.length; i += 1) {
        const w = weights[i] ?? 0;
        const ui = u[i] ?? 0;
        const yi = y[i] ?? 0;
        s0 += w;
        s1 += w * ui;
        s2 += w * ui * ui;
        sy += w * yi;
        suy += w * ui * yi;
      }
      const m11 = s2 + (sigmaMs / priorSlope) ** 2;
      const det = s0 * m11 - s1 * s1;
      a = (m11 * sy - s1 * suy) / det;
      b = (s0 * suy - s1 * sy) / det;
      v = { v00: m11 / det, v01: -s1 / det, v11: s0 / det };
      const residuals = y.map((yi, i) => yi - a - b * (u[i] ?? 0));
      sigmaMs = Math.max(o.noiseFloorMs, robustSigma(residuals));
      weights = this.#huberWeights(residuals, sigmaMs);
    }
    return { a, b, sigmaMs, ...v };
  }

  /** Huber IRLS location of z. */
  #robustLevel(z: readonly number[]) {
    const o = this.#options;
    let a = median(z);
    let sigmaMs = Math.max(o.noiseFloorMs, robustSigma(z.map((zi) => zi - a)));
    let sumWeights = z.length;
    for (let iteration = 0; iteration < o.irlsIterations; iteration += 1) {
      const weights = this.#huberWeights(
        z.map((zi) => zi - a),
        sigmaMs,
      );
      sumWeights = weights.reduce((s, w) => s + w, 0);
      a = z.reduce((s, zi, i) => s + (weights[i] ?? 0) * zi, 0) / sumWeights;
      sigmaMs = Math.max(o.noiseFloorMs, robustSigma(z.map((zi) => zi - a)));
    }
    return { a, sigmaMs, v00: 1 / sumWeights };
  }

  #huberWeights(residuals: readonly number[], sigmaMs: number): number[] {
    const limit = this.#options.huberK * sigmaMs;
    return residuals.map((r) => (Math.abs(r) <= limit ? 1 : limit / Math.abs(r)));
  }
}
