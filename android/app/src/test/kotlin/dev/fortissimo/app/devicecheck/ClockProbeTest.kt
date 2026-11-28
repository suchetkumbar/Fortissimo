package dev.fortissimo.app.devicecheck

import org.junit.Assert.assertEquals
import org.junit.Test

class ClockProbeTest {
    private fun gap(
        awayMs: Double,
        pausedMs: Double,
    ) = ClockGap(monotonicMs = awayMs - pausedMs, boottimeMs = awayMs)

    @Test
    fun noGapsMeansNoData() {
        assertEquals(ClockAssessment.NoData, assessClock(emptyList()))
    }

    @Test
    fun aMonotonicClockThatFellBehindPausesInSleep() {
        assertEquals(
            ClockAssessment.PausesInSleep(maxPausedMs = 95_000.0, awayMs = 120_000.0),
            assessClock(listOf(gap(5_000.0, 0.0), gap(120_000.0, 95_000.0))),
        )
    }

    @Test
    fun aLongAbsenceWithoutAPauseMeansItKeepsRunning() {
        assertEquals(
            ClockAssessment.KeepsRunning(maxAwayMs = 180_000.0),
            assessClock(listOf(gap(180_000.0, 3.0))),
        )
    }

    @Test
    fun shortAbsencesAreInconclusiveBecauseThePhoneMayNotHaveSlept() {
        assertEquals(
            ClockAssessment.Inconclusive(maxAwayMs = 20_000.0),
            assessClock(listOf(gap(20_000.0, 0.0), gap(4_000.0, 0.0))),
        )
    }

    @Test
    fun recordsOneGapPerStopAndStart() {
        val probe = ClockProbe(clock = FakeClocks())
        probe.onStop()
        (probe.clock as FakeClocks).advance(monoMs = 1_000.0, bootMs = 61_000.0)
        probe.onStart()
        probe.onStart() // a start without a stop is ignored
        assertEquals(listOf(ClockGap(monotonicMs = 1_000.0, boottimeMs = 61_000.0)), probe.gaps.toList())
    }

    private class FakeClocks : ClockProbe.Clocks {
        private var mono = 10_000.0
        private var boot = 50_000.0

        fun advance(
            monoMs: Double,
            bootMs: Double,
        ) {
            mono += monoMs
            boot += bootMs
        }

        override fun monotonicMs() = mono

        override fun boottimeMs() = boot
    }
}
