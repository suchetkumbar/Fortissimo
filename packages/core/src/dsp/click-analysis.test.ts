import { describe, expect, it } from 'vitest';
import { createRng } from '../rng/rng.ts';
import { analyzeClickRecording } from './click-analysis.ts';

const FS = 48_000;

/**
 * A room as the manual test sets it up: the recorder ~20 cm from both phones, which stand on a
 * soft surface, so the direct sound is several times louder than any echo. Three reflections
 * and a short diffuse tail.
 */
function roomResponse(seed: number): { delaySec: number; gain: number }[] {
  const rng = createRng(seed);
  const taps = [
    { delaySec: 0, gain: 1 },
    { delaySec: 0.0025, gain: 0.25 },
    { delaySec: 0.007, gain: -0.2 },
    { delaySec: 0.011, gain: 0.15 },
  ];
  for (let t = 0.012; t < 0.06; t += 0.0004) {
    taps.push({ delaySec: t, gain: rng.normal(0, 0.04) * Math.exp(-t / 0.02) });
  }
  return taps;
}

/**
 * What a third phone records: two phones playing 1 ms clicks every 500 ms, phone B late by
 * `offsetMs(t)`, both through the same room, the recorder's clock off by `skewPpm`, plus noise.
 */
function recording(options: {
  durationSec: number;
  offsetMs: (tSec: number) => number;
  skewPpm?: number;
  noise?: number;
  gainB?: number;
}) {
  const rng = createRng(7);
  const out = new Float32Array(Math.round(options.durationSec * FS));
  const room = roomResponse(11);
  const clickLength = Math.round(0.001 * FS);
  const click = Array.from(
    { length: clickLength },
    (_, k) => Math.sin((Math.PI * (k + 0.5)) / clickLength) ** 2,
  );
  const skew = 1 + (options.skewPpm ?? 0) * 1e-6;
  const addClick = (atSec: number, gain: number) => {
    for (const tap of room) {
      const start = (atSec + tap.delaySec) * skew * FS;
      const i0 = Math.floor(start);
      const frac = start - i0;
      for (let k = 0; k < clickLength; k += 1) {
        const v = gain * tap.gain * (click[k] ?? 0);
        const i = i0 + k;
        if (i >= 0 && i + 1 < out.length) {
          out[i] = (out[i] ?? 0) + v * (1 - frac);
          out[i + 1] = (out[i + 1] ?? 0) + v * frac;
        }
      }
    }
  };
  const truth: number[] = [];
  for (let t = 0.3; t < options.durationSec - 0.2; t += 0.5) {
    addClick(t, 0.5);
    const offset = options.offsetMs(t);
    addClick(t + offset / 1000, 0.5 * (options.gainB ?? 0.8));
    truth.push(offset);
  }
  const noise = options.noise ?? 0.002;
  for (let i = 0; i < out.length; i += 1) out[i] = (out[i] ?? 0) + rng.normal(0, noise);
  return { samples: out, truth };
}

describe('analyzeClickRecording', () => {
  it('measures the gap between two phones’ clicks, beat by beat, through room reflections', () => {
    const { samples, truth } = recording({
      durationSec: 90,
      offsetMs: (t) => 1.2 + (2.3 * t) / 90,
      skewPpm: 40,
    });
    const result = analyzeClickRecording(samples, FS);
    const measured = result.beats.filter((b) => b.clicks === 2);
    expect(measured.length).toBeGreaterThan(0.95 * truth.length);
    let close = 0;
    for (const beat of measured) {
      const expected = 1.2 + (2.3 * beat.timeSec) / 90;
      if (Math.abs(beat.offsetMs - expected) < 0.25) close += 1;
    }
    expect(close / measured.length).toBeGreaterThan(0.95);
    expect(result.minutes).toHaveLength(2);
    expect(result.minutes[1]?.medianOffsetMs).toBeGreaterThan(
      result.minutes[0]?.medianOffsetMs ?? 0,
    );
    expect(result.pass).toBe(true);
    expect(result.finalOffsetMs).toBeCloseTo(1.2 + (2.3 * (60 + 90)) / 2 / 90, 0);
  });

  it('fails the run when the phones drift apart beyond 5 ms', () => {
    const { samples } = recording({ durationSec: 130, offsetMs: (t) => 1 + (9 * t) / 130 });
    const result = analyzeClickRecording(samples, FS);
    expect(result.pass).toBe(false);
    expect(result.minutes[0]?.medianOffsetMs).toBeLessThan(5);
    expect(result.finalOffsetMs).toBeGreaterThan(5);
  });

  it('reads clicks too close to separate as one click (in step to well under a millisecond)', () => {
    const { samples, truth } = recording({ durationSec: 30, offsetMs: () => 0.1 });
    const result = analyzeClickRecording(samples, FS);
    const singles = result.beats.filter((b) => b.clicks === 1).length;
    expect(singles).toBeGreaterThan(0.9 * truth.length);
    expect(result.finalOffsetMs).toBeLessThan(0.5);
    expect(result.pass).toBe(true);
  });

  it('copes with a quieter second phone and more noise', () => {
    const { samples } = recording({
      durationSec: 30,
      // not 3 ms: a click rising while the first click's 2.5 ms echo fades is partly cancelled
      offsetMs: () => 4,
      gainB: 0.6, // 4.4 dB quieter; the analysis needs the second phone within 6 dB
      noise: 0.006,
    });
    const result = analyzeClickRecording(samples, FS);
    expect(result.finalOffsetMs).toBeGreaterThan(3.75);
    expect(result.finalOffsetMs).toBeLessThan(4.25);
  });

  it('reports a recording without clicks instead of inventing numbers', () => {
    const rng = createRng(3);
    const silence = Float32Array.from({ length: 5 * FS }, () => rng.normal(0, 0.002));
    const result = analyzeClickRecording(silence, FS);
    expect(result.beats).toEqual([]);
    expect(result.finalOffsetMs).toBeNull();
    expect(result.pass).toBe(false);
  });
});
