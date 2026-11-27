import { describe, expect, it } from 'vitest';
import { audioClockModel, ClockModel } from './clock.ts';

describe('ClockModel', () => {
  it('runs fast or slow by the configured ppm', () => {
    const clock = new ClockModel({ offsetMs: 1_000, driftPpm: 80, resolutionMs: 0 });
    const elapsed = clock.read(1_000_000) - clock.read(0);
    expect(elapsed / 1_000_000).toBeCloseTo(1 + 80e-6, 12);
    expect(clock.read(0)).toBe(1_000);
  });

  it('quantizes readings down to its resolution', () => {
    const clock = new ClockModel({ offsetMs: 0, driftPpm: 0, resolutionMs: 0.1 });
    expect(clock.read(12.34)).toBeCloseTo(12.3, 12);
    expect(clock.read(12.39999)).toBeCloseTo(12.3, 12);
    expect(clock.exact(12.34)).toBeCloseTo(12.34, 12);
  });

  it('maps a local time back to true time', () => {
    const clock = new ClockModel({ offsetMs: -5_000, driftPpm: -40, resolutionMs: 0.005 });
    for (const trueMs of [0, 1, 123_456.789]) {
      expect(clock.trueTimeAt(clock.exact(trueMs))).toBeCloseTo(trueMs, 6);
    }
  });

  it('rejects a negative resolution', () => {
    expect(() => new ClockModel({ offsetMs: 0, driftPpm: 0, resolutionMs: -1 })).toThrow(
      RangeError,
    );
  });
});

describe('audioClockModel', () => {
  it('starts at 0 when the context starts and advances in render quanta, in milliseconds', () => {
    const clock = audioClockModel({ startTrueMs: 500, sampleRateHz: 48_000, driftPpm: 0 });
    const quantumMs = (128 / 48_000) * 1000;
    expect(clock.read(500)).toBe(0);
    expect(clock.read(500 + quantumMs * 0.99)).toBe(0);
    expect(clock.read(500 + quantumMs * 1.01)).toBeCloseTo(quantumMs, 9);
  });

  it('drifts relative to true time like a sound card crystal', () => {
    const clock = audioClockModel({ startTrueMs: 0, sampleRateHz: 44_100, driftPpm: -80 });
    expect(clock.exact(600_000)).toBeCloseTo(600_000 * (1 - 80e-6), 6);
  });
});
