import { describe, expect, it } from 'vitest';
import { createRng, type Rng } from '../rng/rng.ts';
import { applyMap, perfMs, type PerfMs } from '../time/time.ts';
import { ClockSyncEstimator } from './estimator.ts';
import { symmetricSample, type NtpSample } from './ntp.ts';

interface Truth {
  /** server − client offset at local time 0, ms */
  readonly offsetMs: number;
  readonly driftPpm: number;
}
const trueOffset = (truth: Truth, localMs: number) =>
  truth.offsetMs + truth.driftPpm * 1e-6 * localMs;

/** LAN-like exchange: base 1.25 ms each way + half-normal(2 ms) queueing, 5% one-way +20 ms spikes. */
function lanSample(rng: Rng, truth: Truth, localMs: number, upExtraMs = 0): NtpSample {
  const leg = () => 1.25 + Math.abs(rng.normal(0, 2)) + (rng.bernoulli(0.05) ? 20 : 0);
  const up = leg() + upExtraMs;
  const down = leg();
  const theta = trueOffset(truth, localMs);
  return {
    localMs: perfMs(localMs),
    rttMs: up + down,
    offsetMs: theta + (up - down) / 2,
    forwardMs: theta + up,
    reverseMs: down - theta,
  };
}

/** Feeds a join burst (30 pings, 25 ms apart) then 2 Hz until `untilMs`. */
function feed(
  est: ClockSyncEstimator,
  make: (localMs: number) => NtpSample,
  fromMs: number,
  untilMs: number,
  onEach?: (localMs: number) => void,
) {
  let t = fromMs;
  for (let i = 0; i < 30; i += 1, t += 25) {
    est.addSample(make(t));
    onEach?.(t);
  }
  for (; t <= untilMs; t += 500) {
    est.addSample(make(t));
    onEach?.(t);
  }
}

describe('ClockSyncEstimator', () => {
  it('has no estimate before the first sample', () => {
    expect(new ClockSyncEstimator().estimate(perfMs(0))).toBeNull();
  });

  it('recovers a constant offset from clean samples', () => {
    const est = new ClockSyncEstimator();
    const truth = { offsetMs: 1.8e12, driftPpm: 0 };
    for (let t = 0; t < 5_000; t += 500) {
      est.addSample(symmetricSample(perfMs(t), trueOffset(truth, t), 4));
    }
    const e = est.estimate(perfMs(5_000));
    expect(e?.offsetMs).toBeCloseTo(1.8e12, 3);
    expect(Math.abs(e?.driftPpm ?? 99)).toBeLessThan(1e-6);
  });

  it('recovers offset and drift from clean samples', () => {
    const est = new ClockSyncEstimator();
    const truth = { offsetMs: -3_000, driftPpm: 50 };
    for (let t = 0; t <= 60_000; t += 500) {
      est.addSample(symmetricSample(perfMs(t), trueOffset(truth, t), 4));
    }
    const e = est.estimate(perfMs(60_000));
    expect(e?.driftPpm).toBeCloseTo(50, 1);
    expect(e?.offsetMs).toBeCloseTo(trueOffset(truth, 60_000), 3);
  });

  it('keeps the drift near zero while there is too little time span to measure it', () => {
    const est = new ClockSyncEstimator();
    const rng = createRng(1);
    const truth = { offsetMs: 10, driftPpm: 0 };
    for (let i = 0; i < 5; i += 1) est.addSample(lanSample(rng, truth, i * 25));
    expect(Math.abs(est.estimate(perfMs(125))?.driftPpm ?? 999)).toBeLessThan(50);
  });

  it('meets LAN accuracy on noisy samples with spikes, and the drift settles', () => {
    const rng = createRng(2);
    const truth = { offsetMs: 1.8e12, driftPpm: -42 };
    const est = new ClockSyncEstimator();
    const errors: number[] = [];
    feed(
      est,
      (t) => lanSample(rng, truth, t),
      0,
      120_000,
      (t) => {
        if (t >= 10_000)
          errors.push(Math.abs((est.estimate(perfMs(t))?.offsetMs ?? 0) - trueOffset(truth, t)));
      },
    );
    errors.sort((a, b) => a - b);
    expect(errors[Math.floor(errors.length / 2)]).toBeLessThan(0.5);
    expect(errors[Math.floor(errors.length * 0.95)]).toBeLessThan(2);
    expect(Math.abs((est.estimate(perfMs(120_000))?.driftPpm ?? 0) + 42)).toBeLessThan(5);
  });

  it('measures drift within ±5 ppm after 60 s on LAN-like data, across seeds (BRIEF Phase 1)', () => {
    for (let seed = 100; seed < 140; seed += 1) {
      const rng = createRng(seed);
      const truth = { offsetMs: rng.uniform(-1e9, 1e9), driftPpm: rng.uniform(-100, 100) };
      const est = new ClockSyncEstimator();
      feed(est, (t) => lanSample(rng, truth, t), 0, 60_000);
      const drift = est.estimate(perfMs(60_000))?.driftPpm ?? Number.NaN;
      expect(Math.abs(drift - truth.driftPpm), `seed ${String(seed)}`).toBeLessThan(5);
    }
  });

  it('reports an uncertainty that shrinks as samples accumulate', () => {
    const rng = createRng(3);
    const truth = { offsetMs: 0, driftPpm: 10 };
    const est = new ClockSyncEstimator();
    for (let i = 0; i < 10; i += 1) est.addSample(lanSample(rng, truth, i * 25));
    const early = est.estimate(perfMs(250))?.offsetUncertaintyMs ?? 0;
    feed(est, (t) => lanSample(rng, truth, t), 300, 60_000);
    const late = est.estimate(perfMs(60_000))?.offsetUncertaintyMs ?? 0;
    expect(early).toBeGreaterThan(0);
    expect(late).toBeGreaterThan(0);
    expect(late).toBeLessThan(early);
  });

  it('reports the RTT floor, which bounds the unobservable asymmetry bias', () => {
    const est = new ClockSyncEstimator();
    for (const rtt of [9, 4.5, 7]) est.addSample(symmetricSample(perfMs(rtt), 0, rtt));
    expect(est.estimate(perfMs(10))?.rttFloorMs).toBe(4.5);
  });

  it('forgets samples older than its window', () => {
    const est = new ClockSyncEstimator({ windowMs: 10_000 });
    for (let t = 0; t <= 30_000; t += 500) est.addSample(symmetricSample(perfMs(t), 0, 4));
    expect(est.estimate(perfMs(30_000))?.sampleCount).toBe(21);
  });

  it('follows a clock jump (e.g. performance time paused during sleep) after a few samples', () => {
    const rng = createRng(4);
    const before = { offsetMs: 5_000, driftPpm: 0 };
    const after = { offsetMs: 5_030, driftPpm: 0 };
    const est = new ClockSyncEstimator();
    feed(est, (t) => lanSample(rng, before, t), 0, 30_000);
    let t = 30_500;
    for (let i = 0; i < 8; i += 1, t += 500) est.addSample(lanSample(rng, after, t));
    expect(Math.abs((est.estimate(perfMs(t))?.offsetMs ?? 0) - 5_030)).toBeLessThan(2);
  });

  it('does not mistake latency spikes for a clock jump', () => {
    const rng = createRng(5);
    const truth = { offsetMs: 0, driftPpm: 0 };
    const est = new ClockSyncEstimator();
    feed(est, (t) => lanSample(rng, truth, t), 0, 20_000);
    // a burst of one-way +40 ms spikes: offsets look 20 ms off, but the RTT explains it
    for (let i = 0; i < 6; i += 1) est.addSample(lanSample(rng, truth, 20_500 + i * 500, 40));
    expect(est.resets).toBe(0);
    expect(Math.abs(est.estimate(perfMs(23_500))?.offsetMs ?? 99)).toBeLessThan(1);
  });

  it('can be reset explicitly', () => {
    const est = new ClockSyncEstimator();
    est.addSample(symmetricSample(perfMs(0), 0, 4));
    est.reset();
    expect(est.estimate(perfMs(0))).toBeNull();
  });

  it('exposes the sync map from performance time to server time', () => {
    const est = new ClockSyncEstimator();
    for (let t = 0; t <= 60_000; t += 500) {
      est.addSample(symmetricSample(perfMs(t), 1e12 + 20e-6 * t, 4));
    }
    const e = est.estimate(perfMs(60_000));
    if (e === null) throw new Error('no estimate');
    const at: PerfMs = perfMs(70_000);
    expect(applyMap(e.map, at) - (70_000 + 1e12 + 20e-6 * 70_000)).toBeCloseTo(0, 2);
  });
});
