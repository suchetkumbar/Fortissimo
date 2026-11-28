package dev.fortissimo.core.audio

import java.util.Locale

/**
 * Port of `assessOutputTimestamps` (packages/web/src/features/checks.ts). Decides whether output
 * timestamps are usable for the presentation map (ARCHITECTURE §4.3, §4.9).
 *
 * On Android, a sample comes from `AAudioStream_getTimestamp(CLOCK_MONOTONIC)`: a frame position and
 * the monotonic time it was presented, plus `System.nanoTime()` read right after.
 */
data class OutputTimestampSample(
    /** Position of the presented frame, in seconds of audio. */
    val contextTimeSec: Double,
    /** When that frame was presented, monotonic ms. */
    val performanceTimeMs: Double,
    /** Monotonic ms just after reading the timestamp. */
    val perfNowMs: Double,
) {
    companion object {
        fun fromFrames(
            framePosition: Long,
            sampleRateHz: Int,
            presentedNanos: Long,
            nowNanos: Long,
        ) = OutputTimestampSample(
            contextTimeSec = framePosition.toDouble() / sampleRateHz,
            performanceTimeMs = presentedNanos / 1e6,
            perfNowMs = nowNanos / 1e6,
        )
    }
}

sealed interface OutputTimestampAssessment {
    data object Missing : OutputTimestampAssessment

    data object Zeros : OutputTimestampAssessment

    data object Stalled : OutputTimestampAssessment

    data class Implausible(
        val reason: String,
    ) : OutputTimestampAssessment

    data class Ok(
        /** Audio clock rate relative to the monotonic clock (1 = same rate). */
        val clockRatio: Double,
        /** How long ago the reported frame was presented, at the time of reading (median). */
        val lagMs: Double,
    ) : OutputTimestampAssessment
}

private const val MAX_CLOCK_RATIO_ERROR = 0.01
private const val MIN_LAG_MS = -50.0
private const val MAX_LAG_MS = 1_000.0

fun assessOutputTimestamps(samples: List<OutputTimestampSample>?): OutputTimestampAssessment {
    if (samples == null) return OutputTimestampAssessment.Missing
    if (samples.isNotEmpty() && samples.all { it.contextTimeSec == 0.0 && it.performanceTimeMs == 0.0 }) {
        return OutputTimestampAssessment.Zeros
    }
    val first = samples.firstOrNull()
    val last = samples.lastOrNull()
    if (first == null ||
        last == null ||
        last.contextTimeSec <= first.contextTimeSec ||
        last.performanceTimeMs <= first.performanceTimeMs
    ) {
        return OutputTimestampAssessment.Stalled
    }

    val clockRatio =
        (last.contextTimeSec - first.contextTimeSec) * 1000 / (last.performanceTimeMs - first.performanceTimeMs)
    if (kotlin.math.abs(clockRatio - 1) > MAX_CLOCK_RATIO_ERROR) {
        val ratioText = "%.4f".format(Locale.ROOT, clockRatio)
        return OutputTimestampAssessment.Implausible("audio/monotonic clock ratio $ratioText")
    }

    val lagMs = median(samples.map { it.perfNowMs - it.performanceTimeMs })
    if (lagMs < MIN_LAG_MS || lagMs > MAX_LAG_MS) {
        val lagText = "%.1f".format(Locale.ROOT, lagMs)
        return OutputTimestampAssessment.Implausible("presentation time $lagText ms from now")
    }
    return OutputTimestampAssessment.Ok(clockRatio, lagMs)
}

private fun median(values: List<Double>): Double {
    val sorted = values.sorted()
    val mid = sorted.size / 2
    return if (sorted.size % 2 == 0) (sorted[mid - 1] + sorted[mid]) / 2 else sorted[mid]
}
