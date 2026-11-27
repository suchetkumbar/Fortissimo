import { tukeyWindow } from './windows.ts';

/** Test and calibration signals. All generation is deterministic. */

export interface ClickTrackParams {
  readonly sampleRateHz: number;
  readonly durationSec: number;
  /** Click spacing (default 0.5 s). */
  readonly intervalSec?: number;
  /** Click length (default 1 ms). */
  readonly clickDurationSec?: number;
  /** Peak level (default 0.9). */
  readonly amplitude?: number;
  /** Start of the first click (default 0). */
  readonly firstClickSec?: number;
}

const sampleCount = (sampleRateHz: number, durationSec: number) =>
  Math.round(sampleRateHz * durationSec);

/** First sample of every click that fits entirely in the track. */
export function clickStartIndices(params: ClickTrackParams): number[] {
  const total = sampleCount(params.sampleRateHz, params.durationSec);
  const clickLength = sampleCount(params.sampleRateHz, params.clickDurationSec ?? 0.001);
  const interval = params.intervalSec ?? 0.5;
  const first = params.firstClickSec ?? 0;
  const starts: number[] = [];
  for (let k = 0; ; k += 1) {
    const start = Math.round((first + k * interval) * params.sampleRateHz);
    if (start + clickLength > total) return starts;
    starts.push(start);
  }
}

/**
 * Short raised-sine clicks (every sample inside a click is non-zero, so the onset is exact) on
 * silence. Used for sync tests: two devices in step sound like one click.
 */
export function clickTrack(params: ClickTrackParams): Float32Array {
  const signal = new Float32Array(sampleCount(params.sampleRateHz, params.durationSec));
  const clickLength = sampleCount(params.sampleRateHz, params.clickDurationSec ?? 0.001);
  const amplitude = params.amplitude ?? 0.9;
  const shape = Array.from(
    { length: clickLength },
    (_, k) => Math.sin((Math.PI * (k + 0.5)) / clickLength) ** 2,
  );
  const peak = Math.max(...shape);
  for (const start of clickStartIndices(params)) {
    for (let k = 0; k < clickLength; k += 1)
      signal[start + k] = (amplitude * (shape[k] ?? 0)) / peak;
  }
  return signal;
}

export interface LogSweepParams {
  readonly sampleRateHz: number;
  readonly durationSec: number;
  readonly startHz: number;
  readonly endHz: number;
  /** Peak level (default 0.9). */
  readonly amplitude?: number;
  /** Half-cosine fade at each end (default 0). */
  readonly fadeSec?: number;
}

/** Instantaneous frequency of the exponential sweep at time t. */
export function logSweepFrequencyHz(params: LogSweepParams, tSec: number): number {
  return params.startHz * (params.endHz / params.startHz) ** (tSec / params.durationSec);
}

/** Exponential (log) sine sweep, as used for Farina deconvolution. */
export function logSweep(params: LogSweepParams): Float32Array {
  const n = sampleCount(params.sampleRateHz, params.durationSec);
  const amplitude = params.amplitude ?? 0.9;
  const rate = Math.log(params.endHz / params.startHz);
  const k = (2 * Math.PI * params.startHz * params.durationSec) / rate;
  const fade = sampleCount(params.sampleRateHz, params.fadeSec ?? 0);
  const signal = new Float32Array(n);
  for (let i = 0; i < n; i += 1) {
    const t = i / params.sampleRateHz;
    const phase = k * (Math.exp((t / params.durationSec) * rate) - 1);
    let gain = amplitude;
    if (fade > 0 && i < fade) gain *= 0.5 * (1 - Math.cos((Math.PI * i) / fade));
    if (fade > 0 && i > n - 1 - fade) gain *= 0.5 * (1 - Math.cos((Math.PI * (n - 1 - i)) / fade));
    signal[i] = gain * Math.sin(phase);
  }
  return signal;
}

export interface ChirpParams {
  readonly sampleRateHz: number;
  /** Default calibration chirp: 60 ms. */
  readonly durationSec: number;
  readonly startHz: number;
  readonly endHz: number;
  readonly amplitude?: number;
  /** Tukey taper fraction (default 0.5). */
  readonly tukeyAlpha?: number;
}

/** Tukey-windowed log sweep: the short calibration chirp each device plays (BRIEF Phase 2). */
export function chirp(params: ChirpParams): Float32Array {
  const sweep = logSweep({ ...params, amplitude: params.amplitude ?? 0.9, fadeSec: 0 });
  const window = tukeyWindow(sweep.length, params.tukeyAlpha ?? 0.5);
  return sweep.map((v, i) => v * (window[i] ?? 0));
}
