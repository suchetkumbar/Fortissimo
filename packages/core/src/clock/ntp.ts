import type { PerfMs, ServerMs } from '../time/time.ts';

/**
 * One ping/pong exchange (ARCHITECTURE §4.2):
 * t1 client send and t4 client receive (performance time); t2 server receive and t3 server send.
 */
export interface NtpSample {
  /** Estimated server − client offset at the exchange midpoint, ms. */
  readonly offsetMs: number;
  /** Network round trip, excluding server processing time, ms. */
  readonly rttMs: number;
  /** Client performance time at the midpoint of the exchange. */
  readonly localMs: PerfMs;
  /** t2 − t1 = offset + uplink delay. Its lower envelope over time slopes with the drift. */
  readonly forwardMs: number;
  /** t4 − t3 = downlink delay − offset. Its lower envelope slopes with minus the drift. */
  readonly reverseMs: number;
}

/** How far below zero a measured RTT may be before the sample is treated as impossible. */
export const NEGATIVE_RTT_TOLERANCE_MS = 1;

/**
 * NTP four-timestamp math. If the two directions differ by `a` ms, the offset is off by a/2;
 * that bias can't be seen from the timestamps and is bounded by rttMs / 2.
 */
export function ntpSample(t1: PerfMs, t2: ServerMs, t3: ServerMs, t4: PerfMs): NtpSample {
  const forwardMs = t2 - t1;
  const reverseMs = t4 - t3;
  const processingMs = t3 - t2;
  const rttMs = forwardMs + reverseMs;
  if (processingMs < 0 || rttMs < -NEGATIVE_RTT_TOLERANCE_MS) {
    throw new RangeError(
      `impossible NTP sample: rtt ${String(rttMs)} ms, server processing ${String(processingMs)} ms`,
    );
  }
  return {
    offsetMs: (forwardMs - reverseMs) / 2,
    // A coarse client timer (up to 1 ms in some browsers) or float rounding can make a very short
    // round trip look slightly negative; it is really ~0.
    rttMs: Math.max(0, rttMs),
    localMs: ((t1 + t4) / 2) as PerfMs,
    forwardMs,
    reverseMs,
  };
}

/** A sample with a symmetric path, for tests and synthetic data. */
export function symmetricSample(localMs: PerfMs, offsetMs: number, rttMs: number): NtpSample {
  return {
    offsetMs,
    rttMs,
    localMs,
    forwardMs: offsetMs + rttMs / 2,
    reverseMs: rttMs / 2 - offsetMs,
  };
}
