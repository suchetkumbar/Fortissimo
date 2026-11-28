package dev.fortissimo.core.audio

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs

/** Mirrors packages/web/src/features/checks.test.ts (assessOutputTimestamps); vectors join in M8. */
class OutputTimestampsTest {
    /** Samples every 50 ms of a healthy clock whose frames were presented `lagMs` before reading. */
    private fun healthy(
        count: Int,
        lagMs: Double,
        ratio: Double = 1.0,
    ): List<OutputTimestampSample> =
        List(count) { i ->
            val perfNowMs = 10_000.0 + i * 50
            OutputTimestampSample(
                contextTimeSec = 2 + i * 0.05 * ratio,
                performanceTimeMs = perfNowMs - lagMs,
                perfNowMs = perfNowMs,
            )
        }

    @Test
    fun `reports a missing API`() {
        assertEquals(OutputTimestampAssessment.Missing, assessOutputTimestamps(null))
    }

    @Test
    fun `accepts a healthy clock and reports the lag`() {
        val result = assertIs<OutputTimestampAssessment.Ok>(assessOutputTimestamps(healthy(12, 20.0)))
        assertEquals(1.0, result.clockRatio, 1e-9)
        assertEquals(20.0, result.lagMs, 1e-9)
    }

    @Test
    fun `flags all-zero values`() {
        val zeros = healthy(10, 20.0).map { it.copy(contextTimeSec = 0.0, performanceTimeMs = 0.0) }
        assertEquals(OutputTimestampAssessment.Zeros, assessOutputTimestamps(zeros))
    }

    @Test
    fun `flags a clock that does not advance`() {
        val stalled = healthy(10, 20.0).map { it.copy(contextTimeSec = 3.0, performanceTimeMs = 9_000.0) }
        assertEquals(OutputTimestampAssessment.Stalled, assessOutputTimestamps(stalled))
        assertEquals(OutputTimestampAssessment.Stalled, assessOutputTimestamps(healthy(1, 20.0)))
        assertEquals(OutputTimestampAssessment.Stalled, assessOutputTimestamps(emptyList()))
    }

    @Test
    fun `flags an audio clock that disagrees with the monotonic clock by more than 1 percent`() {
        assertIs<OutputTimestampAssessment.Implausible>(assessOutputTimestamps(healthy(12, 20.0, ratio = 1.02)))
    }

    @Test
    fun `flags presentation times far in the future or the past`() {
        assertIs<OutputTimestampAssessment.Implausible>(assessOutputTimestamps(healthy(12, -200.0)))
        assertIs<OutputTimestampAssessment.Implausible>(assessOutputTimestamps(healthy(12, 5_000.0)))
    }

    @Test
    fun `builds samples from AAudio frame timestamps`() {
        val sample = OutputTimestampSample.fromFrames(96_000, 48_000, 1_500_000_000L, 1_520_000_000L)
        assertEquals(2.0, sample.contextTimeSec, 1e-12)
        assertEquals(1_500.0, sample.performanceTimeMs, 1e-12)
        assertEquals(1_520.0, sample.perfNowMs, 1e-12)
    }
}
