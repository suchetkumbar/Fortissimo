import { median } from '../stats/stats.ts';

/**
 * Reads a recording of two phones playing the sync-test click track (1 ms clicks every 500 ms)
 * and measures, beat by beat, how far apart the two clicks arrive. The recorder's own clock
 * does not matter: both clicks of a beat are timed by the same clock, milliseconds apart.
 *
 * Method: a high-pass (the clicks are broadband, room rumble is not), light smoothing, and the
 * rise over the last 0.25 ms. Each click arriving adds a rise as large as itself, whatever
 * is already sounding, and the rise peaks at the same point of every click whatever its level,
 * so timing does not depend on loudness. In each beat window the two strongest rises are the
 * two phones; a weaker one (under 0.4 of the strongest) is an echo; a beat with one rise had
 * clicks too close to separate (under ~0.5 ms).
 *
 * Limits: the second phone must be within ~6 dB of the first; echoes must stay well below the
 * direct sound (the manual test puts the recorder ~20 cm from both phones on a soft surface),
 * or an echo can pass for the second phone; and a second click that arrives while an echo of
 * the first is fading (within ~0.5 ms of the echo) is partly cancelled and can be missed, so a
 * steady gap near an echo delay reads as "merged". The listening check covers those cases.
 */
export interface ClickAnalysisOptions {
  /** Click spacing of the track (default 0.5 s). */
  readonly intervalSec?: number;
  /** Largest gap considered the same beat (default 40 ms). */
  readonly maxOffsetMs?: number;
  /** Pass threshold (BRIEF Phase 1: ≤ 5 ms after 10 minutes). */
  readonly passMs?: number;
}

export interface ClickBeat {
  /** Recorder time of the beat's first click. */
  readonly timeSec: number;
  /** 1: the clicks merged (gap under ~0.5 ms), 2: both found. */
  readonly clicks: 1 | 2;
  /** Gap between the two clicks; 0 for a merged beat. */
  readonly offsetMs: number;
  /** Second click's rise relative to the first's (1 when merged). */
  readonly levelRatio: number;
}

export interface ClickMinute {
  readonly startSec: number;
  readonly beats: number;
  readonly medianOffsetMs: number | null;
  readonly maxOffsetMs: number | null;
}

export interface ClickAnalysis {
  readonly beats: readonly ClickBeat[];
  /** Beats expected from the first to the last click found. */
  readonly expectedBeats: number;
  readonly minutes: readonly ClickMinute[];
  /** Median gap over the last 60 s of the recording (the "after 10 minutes" figure). */
  readonly finalOffsetMs: number | null;
  readonly passMs: number;
  /** Enough beats found, and every minute's median and the final figure within passMs. */
  readonly pass: boolean;
}

const HIGH_PASS_HZ = 300;
const ENVELOPE_SEC = 0.0002;
const RISE_SEC = 0.00025;
/** A click's rise must be this many times the recording's noise level. */
const ABOVE_NOISE = 12;
/** Rises closer than this are the same click. */
const SAME_CLICK_SEC = 0.0005;
/** The second phone's rise must be at least this fraction of the first's; weaker is a reflection. */
const SECOND_CLICK_MIN = 0.4;

export function analyzeClickRecording(
  samples: Float32Array,
  sampleRateHz: number,
  options: ClickAnalysisOptions = {},
): ClickAnalysis {
  const intervalSec = options.intervalSec ?? 0.5;
  const maxOffsetSec = (options.maxOffsetMs ?? 40) / 1000;
  const passMs = options.passMs ?? 5;
  const envelope = energyEnvelope(samples, sampleRateHz);
  const rise = riseCurve(envelope, sampleRateHz);
  const threshold = ABOVE_NOISE * noiseFloor(envelope);

  const beats: ClickBeat[] = [];
  const interval = Math.round(intervalSec * sampleRateHz);
  const before = Math.round(0.1 * intervalSec * sampleRateHz);
  const after = Math.round((maxOffsetSec + 0.002) * sampleRateHz);
  const same = Math.round(SAME_CLICK_SEC * sampleRateHz);

  // the first click anywhere, then a window around each expected beat, following the clicks
  let center = firstAbove(rise, threshold);
  let firstFound: number | null = null;
  let lastFound = 0;
  while (center !== null && center < rise.length) {
    const from = Math.max(0, center - before);
    const to = Math.min(rise.length, center + after);
    const peaks = risePeaks(rise, from, to, threshold, same).sort((a, b) => b.rise - a.rise);
    const first = peaks[0];
    if (first === undefined) {
      center += interval;
      continue;
    }
    const second = peaks[1];
    const both = second !== undefined && second.rise >= SECOND_CLICK_MIN * first.rise;
    const early = both ? Math.min(first.index, second.index) : first.index;
    const late = both ? Math.max(first.index, second.index) : first.index;
    beats.push({
      timeSec: early / sampleRateHz,
      clicks: both ? 2 : 1,
      offsetMs: ((late - early) / sampleRateHz) * 1000,
      levelRatio: both ? second.rise / first.rise : 1,
    });
    firstFound ??= early;
    lastFound = early;
    center = early + interval;
  }

  const durationSec = rise.length / sampleRateHz;
  const expectedBeats =
    firstFound === null ? 0 : Math.round((lastFound - firstFound) / interval) + 1;
  const minutes = byMinute(beats, durationSec);
  const last = beats.filter((b) => b.timeSec >= durationSec - 60).map((b) => b.offsetMs);
  const finalOffsetMs = last.length === 0 ? null : median(last);
  const pass =
    finalOffsetMs !== null &&
    beats.length >= 0.5 * expectedBeats &&
    finalOffsetMs <= passMs &&
    minutes.every((m) => m.medianOffsetMs === null || m.medianOffsetMs <= passMs);
  return { beats, expectedBeats, minutes, finalOffsetMs, passMs, pass };
}

/**
 * The high-passed signal smoothed over ENVELOPE_SEC. Kept linear (not rectified or squared) so
 * overlapping clicks add exactly: a second click on top of a first click's echo still adds its
 * full rise.
 */
function energyEnvelope(samples: Float32Array, sampleRateHz: number): Float32Array {
  const n = samples.length;
  const window = Math.max(1, Math.round(ENVELOPE_SEC * sampleRateHz));
  const pole = Math.exp((-2 * Math.PI * HIGH_PASS_HZ) / sampleRateHz);
  const sum = new Float64Array(n + 1);
  let previousIn = 0;
  let previousOut = 0;
  for (let i = 0; i < n; i += 1) {
    const x = samples[i] ?? 0;
    const y = pole * (previousOut + x - previousIn);
    previousIn = x;
    previousOut = y;
    sum[i + 1] = (sum[i] ?? 0) + y;
  }
  const out = new Float32Array(n);
  for (let i = 0; i < n; i += 1) {
    const lo = Math.max(0, i - window + 1);
    out[i] = ((sum[i + 1] ?? 0) - (sum[lo] ?? 0)) / (i + 1 - lo);
  }
  return out;
}

/** How much the envelope grew over the last RISE_SEC (falls count as 0). */
function riseCurve(envelope: Float32Array, sampleRateHz: number): Float32Array {
  const lag = Math.max(1, Math.round(RISE_SEC * sampleRateHz));
  const out = new Float32Array(envelope.length);
  for (let i = lag; i < envelope.length; i += 1) {
    out[i] = Math.max(0, (envelope[i] ?? 0) - (envelope[i - lag] ?? 0));
  }
  return out;
}

/** A robust noise level: the median magnitude of the smoothed signal (clicks fill far less than half the time). */
function noiseFloor(envelope: Float32Array): number {
  const step = Math.max(1, Math.floor(envelope.length / 200_000));
  const sample: number[] = [];
  for (let i = 0; i < envelope.length; i += step) sample.push(Math.abs(envelope[i] ?? 0));
  return Math.max(median(sample), 1e-7);
}

function firstAbove(curve: Float32Array, threshold: number): number | null {
  for (let i = 0; i < curve.length; i += 1) if ((curve[i] ?? 0) >= threshold) return i;
  return null;
}

interface RisePeak {
  readonly index: number;
  readonly rise: number;
}

/** Local maxima of the rise curve in [from, to) above the threshold, at least `same` apart. */
function risePeaks(
  rise: Float32Array,
  from: number,
  to: number,
  threshold: number,
  same: number,
): RisePeak[] {
  const peaks: RisePeak[] = [];
  for (let i = from; i < to; i += 1) {
    const v = rise[i] ?? 0;
    if (v < threshold || v < (rise[i - 1] ?? 0) || v < (rise[i + 1] ?? 0)) continue;
    const previous = peaks[peaks.length - 1];
    if (previous !== undefined && i - previous.index < same) {
      if (v > previous.rise) peaks[peaks.length - 1] = { index: i, rise: v };
      continue;
    }
    peaks.push({ index: i, rise: v });
  }
  return peaks;
}

function byMinute(beats: readonly ClickBeat[], durationSec: number): ClickMinute[] {
  const minutes: ClickMinute[] = [];
  for (let start = 0; start < durationSec; start += 60) {
    const offsets = beats
      .filter((b) => b.timeSec >= start && b.timeSec < start + 60)
      .map((b) => b.offsetMs);
    minutes.push({
      startSec: start,
      beats: offsets.length,
      medianOffsetMs: offsets.length === 0 ? null : median(offsets),
      maxOffsetMs: offsets.length === 0 ? null : Math.max(...offsets),
    });
  }
  return minutes;
}
