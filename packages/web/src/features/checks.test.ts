import { describe, expect, it } from 'vitest';
import {
  assessOutputTimestamps,
  estimateTimerResolutionMs,
  staticChecks,
  type FeatureEnv,
  type OutputTimestampSample,
} from './checks.ts';

const fullEnv: FeatureEnv = {
  isSecureContext: true,
  crossOriginIsolated: true,
  hasSharedArrayBuffer: true,
  hasAudioContext: true,
  hasAudioWorklet: true,
  hasOutputLatency: true,
  hasGetOutputTimestamp: true,
  hasWakeLock: true,
  hasGetUserMedia: true,
  hasBatteryApi: false,
  userAgent: 'test',
};

const statusOf = (env: FeatureEnv, id: string) =>
  staticChecks(env).find((c) => c.id === id)?.status;

describe('staticChecks', () => {
  it('passes everything on a fully capable browser', () => {
    const checks = staticChecks(fullEnv);
    expect(checks.filter((c) => c.status === 'fail' || c.status === 'warn')).toEqual([]);
  });

  it('fails hard requirements', () => {
    expect(statusOf({ ...fullEnv, isSecureContext: false }, 'secureContext')).toBe('fail');
    expect(statusOf({ ...fullEnv, crossOriginIsolated: false }, 'crossOriginIsolated')).toBe(
      'fail',
    );
    expect(statusOf({ ...fullEnv, hasAudioWorklet: false }, 'audioWorklet')).toBe('fail');
    expect(statusOf({ ...fullEnv, hasGetUserMedia: false }, 'getUserMedia')).toBe('fail');
  });

  it('only warns for features acoustic measurement can stand in for', () => {
    expect(statusOf({ ...fullEnv, hasOutputLatency: false }, 'outputLatency')).toBe('warn');
    expect(statusOf({ ...fullEnv, hasGetOutputTimestamp: false }, 'getOutputTimestamp')).toBe(
      'warn',
    );
    expect(statusOf({ ...fullEnv, hasWakeLock: false }, 'wakeLock')).toBe('warn');
  });

  it('treats the Battery Status API as information only', () => {
    expect(statusOf(fullEnv, 'battery')).toBe('info');
  });
});

describe('estimateTimerResolutionMs', () => {
  /** A clock that advances `stepMs` per read and reports values rounded down to `resolutionMs`. */
  const quantizedClock = (resolutionMs: number, stepMs: number) => {
    let t = 1_000;
    return () => {
      t += stepMs;
      return Math.floor(t / resolutionMs) * resolutionMs;
    };
  };

  it('finds the 5 µs resolution of a cross-origin isolated page', () => {
    expect(estimateTimerResolutionMs(quantizedClock(0.005, 0.0007))).toBeCloseTo(0.005, 9);
  });

  it('finds a coarse 1 ms resolution', () => {
    expect(estimateTimerResolutionMs(quantizedClock(1, 0.013))).toBeCloseTo(1, 9);
  });

  it('returns null when the clock never moves', () => {
    expect(estimateTimerResolutionMs(() => 42, 1_000)).toBeNull();
  });
});

describe('assessOutputTimestamps', () => {
  /** Samples every 50 ms of a healthy clock whose frames reach the speaker `lagMs` after reading. */
  const healthy = (count: number, lagMs: number, ratio = 1): OutputTimestampSample[] =>
    Array.from({ length: count }, (_, i) => {
      const perfNowMs = 10_000 + i * 50;
      const performanceTimeMs = perfNowMs - lagMs;
      return { contextTimeSec: 2 + i * 0.05 * ratio, performanceTimeMs, perfNowMs };
    });

  it('reports a missing API', () => {
    expect(assessOutputTimestamps(null)).toEqual({ status: 'missing' });
  });

  it('accepts a healthy clock and reports the lag', () => {
    const result = assessOutputTimestamps(healthy(12, 20));
    expect(result.status).toBe('ok');
    if (result.status !== 'ok') return;
    expect(result.clockRatio).toBeCloseTo(1, 9);
    expect(result.lagMs).toBeCloseTo(20, 9);
  });

  it('flags all-zero values, which some browsers return before audio flows', () => {
    const zeros = healthy(10, 20).map((s) => ({ ...s, contextTimeSec: 0, performanceTimeMs: 0 }));
    expect(assessOutputTimestamps(zeros)).toEqual({ status: 'zeros' });
  });

  it('flags a clock that does not advance', () => {
    const stalled = healthy(10, 20).map((s) => ({
      ...s,
      contextTimeSec: 3,
      performanceTimeMs: 9_000,
    }));
    expect(assessOutputTimestamps(stalled)).toEqual({ status: 'stalled' });
    expect(assessOutputTimestamps(healthy(1, 20))).toEqual({ status: 'stalled' });
  });

  it('flags a context clock that disagrees with performance time by more than 1%', () => {
    expect(assessOutputTimestamps(healthy(12, 20, 1.02)).status).toBe('implausible');
  });

  it('flags presentation times far in the future or the past', () => {
    expect(assessOutputTimestamps(healthy(12, -200)).status).toBe('implausible');
    expect(assessOutputTimestamps(healthy(12, 5_000)).status).toBe('implausible');
  });
});
