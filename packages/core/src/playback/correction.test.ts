import { describe, expect, it } from 'vitest';
import { createRng } from '../rng/rng.ts';
import {
  correctionStep,
  DEFAULT_CORRECTION,
  INITIAL_CORRECTION,
  type CorrectionState,
} from './correction.ts';

/**
 * Closed loop: a device whose audio clock runs `driftPpm` fast renders the track at
 * (1 + drift)·rate; the error is measured every `stepSec` with Gaussian noise.
 */
function simulate(options: {
  driftPpm: number;
  initialErrorSec?: number;
  seconds: number;
  noiseSec?: number;
  stepSec?: number;
}) {
  const step = options.stepSec ?? 0.25;
  const rng = createRng(42);
  let state: CorrectionState = INITIAL_CORRECTION;
  let errorSec = options.initialErrorSec ?? 0;
  const errors: number[] = [];
  const rates: number[] = [];
  let reseeks = 0;
  for (let t = 0; t < options.seconds; t += step) {
    const measured = errorSec + rng.normal(0, options.noiseSec ?? 0);
    const out = correctionStep(state, measured, t);
    state = out.state;
    if (out.decision.kind === 'reseek') {
      reseeks += 1;
      errorSec += out.decision.byPositionSec;
    }
    errorSec += ((1 + options.driftPpm * 1e-6) * state.rate - 1) * step;
    errors.push(errorSec);
    rates.push(state.rate);
  }
  return { errors, rates, reseeks, state };
}

const maxAbs = (values: readonly number[]) => Math.max(...values.map(Math.abs));

describe('correctionStep', () => {
  it('holds a ±80 ppm device within 2 ms and removes the steady-state error', () => {
    for (const driftPpm of [80, -80]) {
      const run = simulate({ driftPpm, seconds: 600, noiseSec: 0.0002 });
      expect(run.reseeks).toBe(0);
      expect(maxAbs(run.errors)).toBeLessThan(0.002);
      expect(maxAbs(run.errors.slice(-400))).toBeLessThan(0.0008);
      // the integral has learned the drift: the rate compensates it
      expect((run.state.rate - 1) * 1e6).toBeCloseTo(-driftPpm, -1);
    }
  });

  it('never trims more than ±0.05 % nor changes the rate faster than the slew limit', () => {
    const run = simulate({ driftPpm: 400, initialErrorSec: 0.015, seconds: 120, noiseSec: 0.001 });
    expect(maxAbs(run.rates.map((r) => r - 1))).toBeLessThanOrEqual(
      DEFAULT_CORRECTION.maxTrim + 1e-15,
    );
    for (let i = 1; i < run.rates.length; i += 1) {
      const change = Math.abs((run.rates[i] ?? 1) - (run.rates[i - 1] ?? 1));
      expect(change).toBeLessThanOrEqual(DEFAULT_CORRECTION.slewPerSec * 0.25 + 1e-15);
    }
  });

  it('re-seeks once for a large error and then trims', () => {
    const run = simulate({ driftPpm: 30, initialErrorSec: 0.08, seconds: 60 });
    expect(run.reseeks).toBe(1);
    expect(maxAbs(run.errors.slice(4))).toBeLessThan(0.002);
  });

  it('uses hysteresis: within 2 s of a re-seek only a much larger error re-seeks again', () => {
    let s = correctionStep(INITIAL_CORRECTION, 0.05, 0).state;
    expect(s.lastReseekSec).toBe(0);
    const soon = correctionStep(s, 0.03, 1);
    expect(soon.decision.kind).toBe('rate');
    s = soon.state;
    expect(correctionStep(s, 0.07, 1.5).decision.kind).toBe('reseek');
    expect(correctionStep(s, 0.03, 2.5).decision.kind).toBe('reseek');
  });

  it('does nothing inside the deadband', () => {
    let state = INITIAL_CORRECTION;
    for (let t = 0; t < 30; t += 0.25) state = correctionStep(state, 0.0004, t).state;
    expect(state.rate).toBe(1);
    expect(state.integralSec2).toBe(0);
  });

  it('ignores non-finite measurements', () => {
    const out = correctionStep({ ...INITIAL_CORRECTION, rate: 1.0001 }, Number.NaN, 3);
    expect(out.decision).toEqual({ kind: 'rate', rate: 1.0001 });
  });
});
