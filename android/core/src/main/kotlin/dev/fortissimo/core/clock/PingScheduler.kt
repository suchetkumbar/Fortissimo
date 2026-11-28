package dev.fortissimo.core.clock

/** Port of packages/core/src/clock/ping-scheduler.ts. */
data class PingSchedulerOptions(
    val burstCount: Int = 30,
    val burstIntervalMs: Double = 25.0,
    val steadyIntervalMs: Double = 500.0,
    val maxOutstanding: Int = 4,
    val outstandingTimeoutMs: Double = 5_000.0,
)

/** Decides when to send clock-sync pings; sans-IO like the TS original. */
class PingScheduler(
    private val options: PingSchedulerOptions = PingSchedulerOptions(),
) {
    private var started = false
    private var burstRemaining = 0
    private var lastSentMs = Double.NEGATIVE_INFINITY
    private var nextSeq = 0L

    // Insertion-ordered like a JS Map.
    private val outstandingSent = LinkedHashMap<Long, Double>()

    val outstanding: Int get() = outstandingSent.size

    fun start(nowMs: Double) {
        started = true
        burst(nowMs)
    }

    fun burst(nowMs: Double) {
        burstRemaining = options.burstCount
        lastSentMs = nowMs - options.burstIntervalMs
    }

    fun nextDueMs(): Double? {
        if (!started) return null
        val interval = if (burstRemaining > 0) options.burstIntervalMs else options.steadyIntervalMs
        val byCadence = lastSentMs + interval
        if (outstandingSent.size < options.maxOutstanding) return byCadence
        val oldestSentMs = outstandingSent.values.min()
        return maxOf(byCadence, oldestSentMs + options.outstandingTimeoutMs)
    }

    fun isDue(nowMs: Double): Boolean {
        expire(nowMs)
        val due = nextDueMs()
        return due != null && nowMs >= due
    }

    fun onSent(nowMs: Double): Long {
        val seq = nextSeq++
        outstandingSent[seq] = nowMs
        lastSentMs = nowMs
        if (burstRemaining > 0) burstRemaining -= 1
        return seq
    }

    fun onPong(
        seq: Long,
        nowMs: Double,
    ): Boolean {
        expire(nowMs)
        return outstandingSent.remove(seq) != null
    }

    private fun expire(nowMs: Double) {
        outstandingSent.entries.removeIf { nowMs - it.value >= options.outstandingTimeoutMs }
    }
}
