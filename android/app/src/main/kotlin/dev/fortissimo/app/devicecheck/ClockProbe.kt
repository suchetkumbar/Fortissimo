package dev.fortissimo.app.devicecheck

import android.os.SystemClock
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.snapshots.SnapshotStateList

/**
 * One trip to the background: how far CLOCK_MONOTONIC (System.nanoTime, the clock sync's P) moved
 * compared with CLOCK_BOOTTIME (elapsedRealtime, which keeps counting in deep sleep).
 */
data class ClockGap(
    val monotonicMs: Double,
    val boottimeMs: Double,
) {
    /** Time the monotonic clock stood still while the phone slept. */
    val pausedMs: Double get() = boottimeMs - monotonicMs
}

sealed interface ClockAssessment {
    data object NoData : ClockAssessment

    /** Away long enough to sleep, and the monotonic clock still kept up. */
    data class KeepsRunning(
        val maxAwayMs: Double,
    ) : ClockAssessment

    /** The monotonic clock stopped during sleep: clock sync must expect jumps (ARCHITECTURE §4.9). */
    data class PausesInSleep(
        val maxPausedMs: Double,
        val awayMs: Double,
    ) : ClockAssessment

    /** Only short absences so far; the phone may not have entered deep sleep. */
    data class Inconclusive(
        val maxAwayMs: Double,
    ) : ClockAssessment
}

/** A pause longer than this can't be scheduling noise. */
private const val PAUSE_THRESHOLD_MS = 100.0

/** Phones usually need about a minute of screen-off (and no charger) before deep sleep. */
private const val LONG_ENOUGH_TO_SLEEP_MS = 60_000.0

fun assessClock(gaps: List<ClockGap>): ClockAssessment {
    if (gaps.isEmpty()) return ClockAssessment.NoData
    val worst = gaps.maxBy { it.pausedMs }
    if (worst.pausedMs > PAUSE_THRESHOLD_MS) return ClockAssessment.PausesInSleep(worst.pausedMs, worst.boottimeMs)
    val longest = gaps.maxOf { it.boottimeMs }
    return if (longest >= LONG_ENOUGH_TO_SLEEP_MS) {
        ClockAssessment.KeepsRunning(longest)
    } else {
        ClockAssessment.Inconclusive(longest)
    }
}

/** Records a [ClockGap] for every stop → start of the activity. */
class ClockProbe(
    val clock: Clocks = SystemClocks,
) {
    interface Clocks {
        fun monotonicMs(): Double

        fun boottimeMs(): Double
    }

    private object SystemClocks : Clocks {
        override fun monotonicMs() = System.nanoTime() / 1e6

        override fun boottimeMs() = SystemClock.elapsedRealtimeNanos() / 1e6
    }

    private var stoppedAt: Pair<Double, Double>? = null
    val gaps: SnapshotStateList<ClockGap> = mutableStateListOf()

    fun onStop() {
        stoppedAt = clock.monotonicMs() to clock.boottimeMs()
    }

    fun onStart() {
        val (mono, boot) = stoppedAt ?: return
        stoppedAt = null
        gaps += ClockGap(monotonicMs = clock.monotonicMs() - mono, boottimeMs = clock.boottimeMs() - boot)
    }

    companion object {
        /** The app-wide probe, fed by MainActivity's lifecycle. */
        val shared = ClockProbe()
    }
}
