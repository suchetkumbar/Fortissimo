import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { perfMs, serverMs } from '../time/time.ts';
import { ntpSample } from './ntp.ts';

/** Builds the four timestamps for a known offset (server − client) and path delays. */
function exchange(opts: {
  t1: number;
  offsetMs: number;
  upMs: number;
  downMs: number;
  processingMs: number;
}) {
  const t2 = opts.t1 + opts.offsetMs + opts.upMs;
  const t3 = t2 + opts.processingMs;
  const t4 = t3 - opts.offsetMs + opts.downMs;
  return ntpSample(perfMs(opts.t1), serverMs(t2), serverMs(t3), perfMs(t4));
}

describe('ntpSample', () => {
  it('recovers the offset exactly on a symmetric path', () => {
    const s = exchange({ t1: 10_000, offsetMs: 1.8e12, upMs: 3, downMs: 3, processingMs: 0.5 });
    expect(s.offsetMs).toBe(1.8e12);
    expect(s.rttMs).toBe(6);
    expect(s.localMs).toBe(10_000 + 6.5 / 2);
  });

  it('keeps the one-way values that carry the drift', () => {
    const s = exchange({ t1: 0, offsetMs: 100, upMs: 3, downMs: 2, processingMs: 1 });
    expect(s.forwardMs).toBe(103); // offset + uplink
    expect(s.reverseMs).toBe(-98); // downlink − offset
  });

  it('excludes server processing time from the round trip', () => {
    const s = exchange({ t1: 0, offsetMs: 500, upMs: 2, downMs: 2, processingMs: 40 });
    expect(s.rttMs).toBe(4);
    expect(s.offsetMs).toBe(500);
  });

  it('is biased by half the path asymmetry, and the bias never exceeds rtt/2', () => {
    const s = exchange({ t1: 0, offsetMs: 0, upMs: 5, downMs: 1, processingMs: 0 });
    expect(s.offsetMs).toBe(2); // (up − down) / 2
    expect(s.rttMs).toBe(6);

    fc.assert(
      fc.property(
        fc.double({ min: -1e12, max: 1e12, noNaN: true }),
        fc.double({ min: 0, max: 500, noNaN: true }),
        fc.double({ min: 0, max: 500, noNaN: true }),
        fc.double({ min: 0, max: 50, noNaN: true }),
        (offsetMs, upMs, downMs, processingMs) => {
          const sample = exchange({ t1: 1e6, offsetMs, upMs, downMs, processingMs });
          const tolerance = 1e-3; // float rounding at ~1e12
          expect(Math.abs(sample.offsetMs - offsetMs)).toBeLessThanOrEqual(
            sample.rttMs / 2 + tolerance,
          );
          expect(sample.offsetMs - offsetMs).toBeCloseTo((upMs - downMs) / 2, 2);
        },
      ),
    );
  });

  it('tolerates a slightly negative round trip from float rounding or a coarse client timer', () => {
    // regression: fast-check found rtt = −1.2e-10 ms for zero delays at a large offset
    const rounding = exchange({
      t1: 1e6,
      offsetMs: 347357.59850436694,
      upMs: 0,
      downMs: 0,
      processingMs: 0,
    });
    expect(rounding.rttMs).toBe(0);
    // loopback with a 1 ms timer: t1 = t4 although the server took 0.3 ms
    const coarse = ntpSample(perfMs(5_000), serverMs(9_000.1), serverMs(9_000.4), perfMs(5_000));
    expect(coarse.rttMs).toBe(0);
    expect(coarse.offsetMs).toBeCloseTo(4_000.25, 9);
  });

  it('rejects impossible samples (negative round trip)', () => {
    expect(() => ntpSample(perfMs(10), serverMs(100), serverMs(150), perfMs(20))).toThrow(
      RangeError,
    );
    expect(() => ntpSample(perfMs(10), serverMs(100), serverMs(99), perfMs(20))).toThrow(
      RangeError,
    );
  });
});
