import { describe, expect, it } from 'vitest';
import { createRng } from '../rng/rng.ts';
import { lowerEnvelopeSlope } from './envelope.ts';

describe('lowerEnvelopeSlope (Moon et al. LP skew estimator)', () => {
  it('needs at least two distinct times', () => {
    expect(lowerEnvelopeSlope([])).toBeNull();
    expect(lowerEnvelopeSlope([{ t: 1, y: 1 }])).toBeNull();
    expect(
      lowerEnvelopeSlope([
        { t: 1, y: 1 },
        { t: 1, y: 2 },
      ]),
    ).toBeNull();
  });

  it('returns the exact slope of points on a line', () => {
    const points = Array.from({ length: 10 }, (_, i) => ({ t: i * 100, y: 5 + 0.25 * i * 100 }));
    expect(lowerEnvelopeSlope(points)).toBeCloseTo(0.25, 12);
  });

  it('ignores everything above the lower edge, however large', () => {
    const points = [
      { t: 0, y: 0 },
      { t: 10, y: 50 },
      { t: 20, y: 2 },
      { t: 30, y: 1e6 },
      { t: 40, y: 4 },
    ];
    expect(lowerEnvelopeSlope(points)).toBeCloseTo(0.1, 12);
  });

  it('uses the hull edge under the mean time, as the LP optimum does', () => {
    // hull: (0,0) → (50,−5) → (100,10); mean t = 50 lies on the vertex; points are symmetric so
    // the edge to the right of the mean (t̄ = 50.000…) is chosen consistently.
    const points = [
      { t: 0, y: 0 },
      { t: 40, y: 1 },
      { t: 60, y: 1 },
      { t: 100, y: 10 },
      { t: 30, y: -3 },
    ];
    const tMean = points.reduce((s, p) => s + p.t, 0) / points.length; // 46
    expect(tMean).toBe(46);
    // edge under t = 46 is (30, −3) → (60, 1)
    expect(lowerEnvelopeSlope(points)).toBeCloseTo(4 / 30, 12);
  });

  it('measures drift from 60 s of LAN-like 2 Hz exchanges better than a low-RTT regression', () => {
    // forward = θ(t) + uplink delay, reverse = −θ(t) + downlink delay; drift = (slope_f − slope_r) / 2.
    // Measured on these seeds: p50 ≈ 1.0 ppm, p95 ≈ 3.3 ppm (worst ≈ 8.5 ppm without a join burst;
    // the full client adds one, and the brief's ±5 ppm system target is checked in `pnpm sim clock-lan`).
    const envelopeErrors: number[] = [];
    const regressionErrors: number[] = [];
    for (let trial = 0; trial < 200; trial += 1) {
      const rng = createRng(trial);
      const drift = rng.uniform(-100e-6, 100e-6);
      const forward: { t: number; y: number }[] = [];
      const reverse: { t: number; y: number }[] = [];
      const lowRtt: { t: number; offset: number; rtt: number }[] = [];
      for (let t = 0; t <= 60_000; t += 500) {
        const up = 1.25 + Math.abs(rng.normal(0, 2)) + (rng.bernoulli(0.05) ? 20 : 0);
        const down = 1.25 + Math.abs(rng.normal(0, 2)) + (rng.bernoulli(0.05) ? 20 : 0);
        forward.push({ t, y: drift * t + up });
        reverse.push({ t, y: -drift * t + down });
        lowRtt.push({ t, offset: drift * t + (up - down) / 2, rtt: up + down });
      }
      const slope = ((lowerEnvelopeSlope(forward) ?? 0) - (lowerEnvelopeSlope(reverse) ?? 0)) / 2;
      envelopeErrors.push(Math.abs(slope - drift) * 1e6);

      const kept = lowRtt.sort((p, q) => p.rtt - q.rtt).slice(0, Math.ceil(lowRtt.length * 0.3));
      const mt = kept.reduce((s, p) => s + p.t, 0) / kept.length;
      const my = kept.reduce((s, p) => s + p.offset, 0) / kept.length;
      const ols =
        kept.reduce((s, p) => s + (p.t - mt) * (p.offset - my), 0) /
        kept.reduce((s, p) => s + (p.t - mt) ** 2, 0);
      regressionErrors.push(Math.abs(ols - drift) * 1e6);
    }
    const p95 = (xs: number[]) =>
      [...xs].sort((a, b) => a - b)[Math.floor(0.95 * xs.length)] ?? NaN;
    expect(p95(envelopeErrors)).toBeLessThan(4);
    expect(p95(envelopeErrors)).toBeLessThan(p95(regressionErrors) / 1.5);
  });
});
