import { describe, expect, it } from 'vitest';
import { createRng, createRngFromState } from './rng.ts';

const draw = <T>(n: number, f: () => T): T[] => Array.from({ length: n }, f);
const mean = (xs: readonly number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
const variance = (xs: readonly number[]) => {
  const m = mean(xs);
  return xs.reduce((a, x) => a + (x - m) ** 2, 0) / (xs.length - 1);
};

describe('createRng', () => {
  it('matches the xoshiro128** reference output for state [1, 2, 3, 4]', () => {
    const rng = createRngFromState([1, 2, 3, 4]);
    expect(draw(4, () => rng.nextUint32())).toEqual([11520, 0, 5927040, 70819200]);
  });

  it('is deterministic for a seed', () => {
    const a = createRng(42);
    const b = createRng(42);
    expect(draw(100, () => a.nextUint32())).toEqual(draw(100, () => b.nextUint32()));
  });

  it('gives different sequences for different seeds', () => {
    const rngA = createRng(1);
    const rngB = createRng(2);
    const a = draw(10, () => rngA.next());
    const b = draw(10, () => rngB.next());
    expect(a).not.toEqual(b);
  });

  it('pins the sequence so simulator reports stay reproducible across versions', () => {
    const rng = createRng(12345);
    expect(draw(4, () => rng.nextUint32())).toMatchInlineSnapshot(`
      [
        3847328540,
        1010460505,
        2475767973,
        1735133375,
      ]
    `);
  });

  it('accepts any number as a seed, including 0, negatives and fractions', () => {
    for (const seed of [0, -1, 0.5, 2 ** 40]) {
      const rng = createRng(seed);
      const xs = draw(50, () => rng.next());
      expect(new Set(xs).size).toBe(50);
    }
  });

  it('draws uniform values in [0, 1) with the right moments', () => {
    const rng = createRng(7);
    const xs = draw(100_000, () => rng.next());
    expect(Math.min(...xs)).toBeGreaterThanOrEqual(0);
    expect(Math.max(...xs)).toBeLessThan(1);
    expect(mean(xs)).toBeCloseTo(0.5, 2);
    expect(variance(xs)).toBeCloseTo(1 / 12, 2);
  });

  it('draws normal values with the requested mean and standard deviation', () => {
    const rng = createRng(8);
    const xs = draw(100_000, () => rng.normal(3, 2));
    expect(mean(xs)).toBeCloseTo(3, 1);
    expect(Math.sqrt(variance(xs))).toBeCloseTo(2, 1);
  });

  it('draws exponential values with the requested mean', () => {
    const rng = createRng(9);
    const xs = draw(100_000, () => rng.exponential(4));
    expect(Math.min(...xs)).toBeGreaterThanOrEqual(0);
    expect(mean(xs)).toBeCloseTo(4, 1);
  });

  it('draws integers in [min, max) covering every value', () => {
    const rng = createRng(10);
    const xs = draw(10_000, () => rng.int(-2, 3));
    expect(new Set(xs)).toEqual(new Set([-2, -1, 0, 1, 2]));
  });

  it('draws Bernoulli outcomes at the requested rate', () => {
    const rng = createRng(11);
    const hits = draw(100_000, () => rng.bernoulli(0.05)).filter(Boolean).length;
    expect(hits / 100_000).toBeCloseTo(0.05, 2);
  });

  it('forks independent, reproducible streams by label regardless of draw order', () => {
    const root1 = createRng(99);
    const root2 = createRng(99);
    root2.next(); // drawing from the parent must not change its forks
    const a = root1.fork('device-1');
    const b = root2.fork('device-1');
    const c = root1.fork('device-2');
    const aDraws = draw(20, () => a.next());
    expect(draw(20, () => b.next())).toEqual(aDraws);
    expect(draw(20, () => c.next())).not.toEqual(aDraws);
  });
});
