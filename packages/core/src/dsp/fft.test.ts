import { describe, expect, it } from 'vitest';
import { createRng } from '../rng/rng.ts';
import { alignByCorrelation, crossCorrelate, fft, nextPow2, parabolicPeakOffset } from './fft.ts';

function naiveDft(re: readonly number[], im: readonly number[]) {
  const n = re.length;
  const outRe = new Float64Array(n);
  const outIm = new Float64Array(n);
  for (let k = 0; k < n; k += 1) {
    for (let t = 0; t < n; t += 1) {
      const angle = (-2 * Math.PI * k * t) / n;
      outRe[k] = (outRe[k] ?? 0) + (re[t] ?? 0) * Math.cos(angle) - (im[t] ?? 0) * Math.sin(angle);
      outIm[k] = (outIm[k] ?? 0) + (re[t] ?? 0) * Math.sin(angle) + (im[t] ?? 0) * Math.cos(angle);
    }
  }
  return { outRe, outIm };
}

const randomArray = (n: number, seed: number) => {
  const rng = createRng(seed);
  return Float32Array.from({ length: n }, () => rng.uniform(-1, 1));
};

describe('fft', () => {
  it('matches a naive DFT', () => {
    const rng = createRng(1);
    for (const n of [1, 2, 4, 8, 64, 256]) {
      const re = Float64Array.from({ length: n }, () => rng.uniform(-1, 1));
      const im = Float64Array.from({ length: n }, () => rng.uniform(-1, 1));
      const { outRe, outIm } = naiveDft([...re], [...im]);
      fft(re, im);
      for (let k = 0; k < n; k += 1) {
        expect(re[k]).toBeCloseTo(outRe[k] ?? NaN, 9);
        expect(im[k]).toBeCloseTo(outIm[k] ?? NaN, 9);
      }
    }
  });

  it('inverts itself', () => {
    const rng = createRng(2);
    const re = Float64Array.from({ length: 1024 }, () => rng.uniform(-1, 1));
    const im = new Float64Array(1024);
    const original = Float64Array.from(re);
    fft(re, im);
    fft(re, im, true);
    re.forEach((v, i) => {
      expect(v).toBeCloseTo(original[i] ?? NaN, 12);
    });
  });

  it('rejects lengths that are not powers of two', () => {
    expect(() => {
      fft(new Float64Array(6), new Float64Array(6));
    }).toThrow(RangeError);
  });

  it('rounds up to powers of two', () => {
    expect([1, 2, 3, 1000, 1024, 1025].map(nextPow2)).toEqual([1, 2, 4, 1024, 1024, 2048]);
  });
});

describe('crossCorrelate', () => {
  it('equals direct correlation over every valid lag', () => {
    const signal = randomArray(300, 3);
    const template = randomArray(37, 4);
    const r = crossCorrelate(signal, template);
    expect(r.length).toBe(300 - 37 + 1);
    for (const lag of [0, 1, 50, 263]) {
      let direct = 0;
      for (let k = 0; k < template.length; k += 1)
        direct += (template[k] ?? 0) * (signal[lag + k] ?? 0);
      expect(r[lag]).toBeCloseTo(direct, 9);
    }
  });

  it('rejects a template longer than the signal', () => {
    expect(() => crossCorrelate(new Float32Array(4), new Float32Array(5))).toThrow(RangeError);
  });
});

describe('parabolicPeakOffset', () => {
  it('finds the vertex of a parabola through three points', () => {
    // y = −(x − 0.3)² sampled at −1, 0, 1
    const f = (x: number) => -((x - 0.3) ** 2);
    expect(parabolicPeakOffset(f(-1), f(0), f(1))).toBeCloseTo(0.3, 12);
    expect(parabolicPeakOffset(1, 1, 1)).toBe(0);
  });
});

describe('alignByCorrelation', () => {
  /** A band-limited signal that can be evaluated at fractional times. */
  const tone = (t: number) =>
    0.5 * Math.sin(2 * Math.PI * 0.031 * t) +
    0.3 * Math.sin(2 * Math.PI * 0.077 * t + 1) +
    0.2 * Math.sin(2 * Math.PI * 0.113 * t + 2);

  it('finds an integer offset exactly', () => {
    const signal = randomArray(20_000, 5);
    const excerpt = signal.slice(5_123, 5_123 + 2_000);
    const result = alignByCorrelation(signal, excerpt, 5_000, 1_000);
    // parabolic refinement may nudge an integer peak by ~1e-4 samples when the neighbours differ
    expect(Math.abs(result.offsetSamples - 5_123)).toBeLessThan(0.01);
    expect(result.confidence).toBeGreaterThan(0.99);
  });

  it('finds a fractional offset to within 0.05 samples', () => {
    const delay = 4_096.37;
    const signal = Float32Array.from({ length: 16_384 }, (_, i) => tone(i));
    const excerpt = Float32Array.from({ length: 2_048 }, (_, k) => tone(k + delay));
    const result = alignByCorrelation(signal, excerpt, 4_000, 512);
    expect(Math.abs(result.offsetSamples - delay)).toBeLessThan(0.05);
  });

  it('still finds it in noise, with lower confidence', () => {
    const rng = createRng(6);
    const signal = randomArray(20_000, 7);
    const excerpt = signal.slice(9_000, 11_000).map((v) => v + rng.normal(0, 0.5));
    const result = alignByCorrelation(signal, excerpt, 9_100, 400);
    expect(Math.round(result.offsetSamples)).toBe(9_000);
    expect(result.confidence).toBeLessThan(0.99);
    expect(result.confidence).toBeGreaterThan(0.7);
  });

  it('reports low confidence when the excerpt is not in the signal', () => {
    const result = alignByCorrelation(randomArray(20_000, 8), randomArray(2_000, 9), 9_000, 1_000);
    expect(result.confidence).toBeLessThan(0.2);
  });

  it('clips the search window to the valid range', () => {
    const signal = randomArray(5_000, 10);
    const excerpt = signal.slice(0, 1_000);
    expect(Math.abs(alignByCorrelation(signal, excerpt, 0, 10_000).offsetSamples)).toBeLessThan(
      0.01,
    );
  });
});
