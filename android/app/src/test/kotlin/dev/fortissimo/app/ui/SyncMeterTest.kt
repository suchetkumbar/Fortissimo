package dev.fortissimo.app.ui

import org.junit.Assert.assertEquals
import org.junit.Test

class SyncMeterTest {
    @Test
    fun lightsMoreSegmentsForLargerErrorsOnALogScale() {
        assertEquals(0, meterLevel(null))
        assertEquals(0, meterLevel(Double.NaN))
        assertEquals(1, meterLevel(0.0))
        assertEquals(1, meterLevel(0.1))
        assertEquals(METER_SEGMENTS, meterLevel(20.0))
        assertEquals(METER_SEGMENTS, meterLevel(-500.0))
        val levels = listOf(0.2, 0.5, 1.0, 2.0, 5.0, 10.0).map { meterLevel(it) }
        assertEquals(levels.sorted(), levels)
        assertEquals(levels.size, levels.toSet().size)
    }

    @Test
    fun segmentsTurnAmberThenRedWhereSyncBecomesAudible() {
        assertEquals(FortissimoColors.ok, meterColor(0))
        assertEquals(FortissimoColors.fail, meterColor(METER_SEGMENTS - 1))
        val colours = (0 until METER_SEGMENTS).map { meterColor(it) }
        assertEquals(listOf(FortissimoColors.ok, FortissimoColors.warn, FortissimoColors.fail), colours.distinct())
    }
}
