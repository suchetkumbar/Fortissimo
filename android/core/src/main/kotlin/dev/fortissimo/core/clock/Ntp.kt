package dev.fortissimo.core.clock

/**
 * Port of packages/core/src/clock/ntp.ts. One ping/pong exchange: t1 client send and t4 client
 * receive (monotonic ms), t2 server receive and t3 server send (server ms).
 */
data class NtpSample(
    /** Estimated server − client offset at the exchange midpoint, ms. */
    val offsetMs: Double,
    /** Network round trip, excluding server processing time, ms. */
    val rttMs: Double,
    /** Client time at the midpoint of the exchange. */
    val localMs: Double,
    /** t2 − t1 = offset + uplink delay. */
    val forwardMs: Double,
    /** t4 − t3 = downlink delay − offset. */
    val reverseMs: Double,
)

/** How far below zero a measured RTT may be before the sample is treated as impossible. */
const val NEGATIVE_RTT_TOLERANCE_MS = 1.0

fun ntpSample(
    t1: Double,
    t2: Double,
    t3: Double,
    t4: Double,
): NtpSample {
    val forwardMs = t2 - t1
    val reverseMs = t4 - t3
    val processingMs = t3 - t2
    val rttMs = forwardMs + reverseMs
    require(processingMs >= 0 && rttMs >= -NEGATIVE_RTT_TOLERANCE_MS) {
        "impossible NTP sample: rtt $rttMs ms, server processing $processingMs ms"
    }
    return NtpSample(
        offsetMs = (forwardMs - reverseMs) / 2,
        // A coarse client timer or float rounding can make a very short round trip look slightly negative.
        rttMs = maxOf(0.0, rttMs),
        localMs = (t1 + t4) / 2,
        forwardMs = forwardMs,
        reverseMs = reverseMs,
    )
}

fun symmetricSample(
    localMs: Double,
    offsetMs: Double,
    rttMs: Double,
) = NtpSample(offsetMs, rttMs, localMs, forwardMs = offsetMs + rttMs / 2, reverseMs = rttMs / 2 - offsetMs)
