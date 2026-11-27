import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  mean,
  median,
  medianAbsoluteDeviation,
  quantile,
  rms,
  stddev,
  summarize,
} from './stats.ts';

describe('quantile (linear interpolation between order statistics)', () => {
  const xs = [5, 1, 4, 2, 3];

  it('matches known values', () => {
    expect(quantile(xs, 0)).toBe(1);
    expect(quantile(xs, 1)).toBe(5);
    expect(quantile(xs, 0.5)).toBe(3);
    expect(quantile(xs, 0.25)).toBe(2);
    expect(quantile([1, 2, 3, 4], 0.5)).toBe(2.5);
    expect(quantile([0, 10], 0.95)).toBeCloseTo(9.5, 12);
  });

  it('does not reorder its input', () => {
    const input = [3, 1, 2];
    quantile(input, 0.5);
    expect(input).toEqual([3, 1, 2]);
  });

  it('rejects empty input and out-of-range q', () => {
    expect(() => quantile([], 0.5)).toThrow(RangeError);
    expect(() => quantile(xs, 1.5)).toThrow(RangeError);
    expect(() => quantile(xs, Number.NaN)).toThrow(RangeError);
  });

  it('is monotonic in q and bounded by min and max', () => {
    fc.assert(
      fc.property(
        fc.array(fc.double({ noNaN: true, min: -1e6, max: 1e6 }), { minLength: 1, maxLength: 50 }),
        fc.double({ min: 0, max: 1, noNaN: true }),
        fc.double({ min: 0, max: 1, noNaN: true }),
        (values, q1, q2) => {
          const lo = Math.min(q1, q2);
          const hi = Math.max(q1, q2);
          expect(quantile(values, lo)).toBeLessThanOrEqual(quantile(values, hi));
          expect(quantile(values, lo)).toBeGreaterThanOrEqual(Math.min(...values));
          expect(quantile(values, hi)).toBeLessThanOrEqual(Math.max(...values));
        },
      ),
    );
  });
});

describe('summary statistics', () => {
  it('computes mean, median, sample stddev and rms', () => {
    const xs = [2, 4, 4, 4, 5, 5, 7, 9];
    expect(mean(xs)).toBe(5);
    expect(median(xs)).toBe(4.5);
    expect(stddev(xs)).toBeCloseTo(2.138089935, 9);
    expect(rms([3, -4])).toBeCloseTo(Math.sqrt(12.5), 12);
  });

  it('computes the median absolute deviation, robust to outliers', () => {
    expect(medianAbsoluteDeviation([1, 1, 2, 2, 4, 6, 9])).toBe(1);
    expect(medianAbsoluteDeviation([1, 1, 2, 2, 4, 6, 9_000])).toBe(1);
  });

  it('summarizes a sample', () => {
    const xs = Array.from({ length: 101 }, (_, i) => i);
    expect(summarize(xs)).toEqual({
      count: 101,
      mean: 50,
      median: 50,
      p95: 95,
      p99: 99,
      min: 0,
      max: 100,
    });
  });

  it('rejects empty input everywhere', () => {
    for (const f of [mean, median, stddev, rms, medianAbsoluteDeviation, summarize]) {
      expect(() => f([])).toThrow(RangeError);
    }
  });
});
