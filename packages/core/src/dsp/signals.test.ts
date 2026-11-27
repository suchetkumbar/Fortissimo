import { describe, expect, it } from 'vitest';
import { chirp, clickStartIndices, clickTrack, logSweep, logSweepFrequencyHz } from './signals.ts';
import { tukeyWindow } from './windows.ts';

describe('tukeyWindow', () => {
  it('is rectangular at alpha 0 and Hann at alpha 1', () => {
    expect(Array.from(tukeyWindow(5, 0))).toEqual([1, 1, 1, 1, 1]);
    const hann = tukeyWindow(5, 1);
    [0, 0.5, 1, 0.5, 0].forEach((v, i) => {
      expect(hann[i]).toBeCloseTo(v, 6);
    });
  });

  it('is symmetric, flat in the middle and zero at the ends', () => {
    const w = tukeyWindow(101, 0.5);
    for (let i = 0; i < 101; i += 1) expect(w[i]).toBeCloseTo(w[100 - i] ?? Number.NaN, 6);
    expect(w[0]).toBe(0);
    expect(w[50]).toBe(1);
    expect(w[30]).toBe(1);
  });

  it('handles tiny lengths and rejects bad alpha', () => {
    expect(Array.from(tukeyWindow(1, 0.5))).toEqual([1]);
    expect(tukeyWindow(0, 0.5).length).toBe(0);
    expect(() => tukeyWindow(10, 1.5)).toThrow(RangeError);
  });
});

describe('clickTrack', () => {
  const params = {
    sampleRateHz: 48_000,
    durationSec: 2,
    intervalSec: 0.5,
    clickDurationSec: 0.001,
  };

  it('places 1 ms clicks every 500 ms, to the sample', () => {
    const signal = clickTrack(params);
    const starts = clickStartIndices(params);
    expect(starts).toEqual([0, 24_000, 48_000, 72_000]);
    expect(signal.length).toBe(96_000);

    const clickLength = 48;
    const nonZero = new Set<number>();
    signal.forEach((v, i) => {
      if (v !== 0) nonZero.add(i);
    });
    const expected = new Set(
      starts.flatMap((s) => Array.from({ length: clickLength }, (_, k) => s + k)),
    );
    expect(nonZero).toEqual(expected);
  });

  it('peaks at the requested amplitude in the middle of each click', () => {
    const signal = clickTrack({ ...params, amplitude: 0.8 });
    expect(Math.max(...signal)).toBeCloseTo(0.8, 3);
    expect(signal[24]).toBeGreaterThan(signal[2] ?? 1);
  });

  it('supports a first-click offset and 44.1 kHz', () => {
    const starts = clickStartIndices({ ...params, sampleRateHz: 44_100, firstClickSec: 0.25 });
    expect(starts).toEqual([11_025, 33_075, 55_125, 77_175]);
  });
});

describe('logSweep', () => {
  const params = { sampleRateHz: 48_000, durationSec: 2, startHz: 100, endHz: 10_000 };

  /** Frequency estimated from zero crossings in a short window around t. */
  const measuredHz = (signal: Float32Array, tSec: number, windowSec = 0.02) => {
    const center = Math.round(tSec * params.sampleRateHz);
    const half = Math.round((windowSec / 2) * params.sampleRateHz);
    let crossings = 0;
    for (let i = center - half + 1; i < center + half; i += 1) {
      if ((signal[i - 1] ?? 0) < 0 !== (signal[i] ?? 0) < 0) crossings += 1;
    }
    return crossings / 2 / windowSec;
  };

  it('sweeps exponentially from start to end frequency', () => {
    expect(logSweepFrequencyHz(params, 0)).toBeCloseTo(100, 9);
    expect(logSweepFrequencyHz(params, 1)).toBeCloseTo(1_000, 9);
    expect(logSweepFrequencyHz(params, 2)).toBeCloseTo(10_000, 9);
  });

  it('has the instantaneous frequency the formula promises', () => {
    const signal = logSweep(params);
    for (const t of [0.5, 1, 1.5]) {
      const expected = logSweepFrequencyHz(params, t);
      expect(Math.abs(measuredHz(signal, t) / expected - 1)).toBeLessThan(0.05);
    }
  });

  it('stays within the amplitude and fades in and out', () => {
    const signal = logSweep({ ...params, amplitude: 0.5, fadeSec: 0.05 });
    expect(Math.max(...signal.map(Math.abs))).toBeLessThanOrEqual(0.5);
    expect(signal[0]).toBe(0);
    expect(Math.abs(signal[signal.length - 1] ?? 1)).toBeLessThan(1e-3);
  });
});

describe('chirp (calibration signal)', () => {
  it('is a Tukey-windowed log sweep of the requested length', () => {
    const signal = chirp({ sampleRateHz: 48_000, durationSec: 0.06, startHz: 1_500, endHz: 7_000 });
    expect(signal.length).toBe(2_880);
    expect(signal[0]).toBe(0);
    expect(Math.abs(signal[signal.length - 1] ?? 1)).toBeLessThan(1e-6);
    const peak = Math.max(...signal.map(Math.abs));
    expect(peak).toBeLessThanOrEqual(0.9);
    expect(peak).toBeGreaterThan(0.85);
  });

  it('is deterministic', () => {
    const p = { sampleRateHz: 44_100, durationSec: 0.06, startHz: 1_500, endHz: 7_000 };
    expect(chirp(p)).toEqual(chirp(p));
  });
});
