package dev.fortissimo.core.playback

import dev.fortissimo.core.math.quantile
import dev.fortissimo.core.time.LinearMap
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min

// Port of packages/core/src/playback/presentation.ts (golden vectors: presentation.json).

data class PresentationSample(
    val audioSec: Double,
    val perfMs: Double,
)

enum class PresentationMode { Timestamps, Paired }

data class PresentationOptions(
    val mode: PresentationMode = PresentationMode.Timestamps,
    val latencyMs: Double = 0.0,
    val windowSize: Int = 256,
    val maxStepMs: Double = 0.25,
    val maxSlopeStepPpm: Double = 2.0,
    val maxDriftPpm: Double = 1_000.0,
)

private const val MIN_SAMPLES = 4
private const val SLOPE_SAMPLES = 32
private const val STEP_RUN = 8

private data class Line(
    val a0: Double,
    val p0: Double,
    val slope: Double,
) {
    fun predict(audioSec: Double) = p0 + slope * (audioSec - a0)
}

private fun fitLine(
    samples: List<PresentationSample>,
    a0: Double,
): Line {
    val n = samples.size
    var sa = 0.0
    var sp = 0.0
    for (s in samples) {
        sa += s.audioSec - a0
        sp += s.perfMs
    }
    val ma = sa / n
    val mp = sp / n
    var saa = 0.0
    var sap = 0.0
    for (s in samples) {
        val da = s.audioSec - a0 - ma
        saa += da * da
        sap += da * (s.perfMs - mp)
    }
    val slope = if (saa > 0) sap / saa else 1000.0
    return Line(a0, mp - slope * ma, slope)
}

class PresentationMapEstimator(
    private val options: PresentationOptions = PresentationOptions(),
) {
    private val samples = ArrayDeque<PresentationSample>()
    private var line: Line? = null
    private var slopeEstablished = false

    val sampleCount: Int get() = samples.size

    fun reset() {
        samples.clear()
        line = null
        slopeEstablished = false
    }

    fun add(sample: PresentationSample) {
        if (!sample.audioSec.isFinite() || !sample.perfMs.isFinite()) return
        val last = samples.lastOrNull()
        if (last != null && sample.audioSec <= last.audioSec) return
        samples.addLast(sample)
        if (samples.size > options.windowSize) samples.removeFirst()
        refit()
    }

    /** present(): A (s) → P (ms), or null until there are enough samples. */
    fun map(): LinearMap? = line?.let { LinearMap(it.a0, it.p0, it.slope) }

    private fun refit() {
        val newest = samples.lastOrNull() ?: return
        if (samples.size < MIN_SAMPLES) return
        val a0 = newest.audioSec
        val previous = line

        if (previous != null && samples.size > STEP_RUN) {
            val recent = samples.takeLast(STEP_RUN).map { it.perfMs - previous.predict(it.audioSec) }
            val older = samples.take(samples.size - STEP_RUN).map { abs(it.perfMs - previous.predict(it.audioSec)) }
            val noise = 4 * quantile(older, 0.5) + 0.2
            if (recent.all { it > noise } || recent.all { it < -noise }) {
                repeat(samples.size - STEP_RUN) { samples.removeFirst() }
            }
        }

        val all = samples.toList()
        var fitted = fitLine(all, a0)
        val residuals = all.map { it.perfMs - fitted.predict(it.audioSec) }
        val spread = quantile(residuals.map { abs(it) }, 0.5)
        val kept = all.filterIndexed { i, _ -> abs(residuals[i]) <= 3 * spread + 0.05 }
        if (kept.size >= MIN_SAMPLES && kept.size < all.size) fitted = fitLine(kept, a0)

        var slope = fitted.slope
        if (!(abs((slope / 1000 - 1) * 1e6) <= options.maxDriftPpm)) slope = previous?.slope ?: 1000.0
        if (!slopeEstablished) {
            if (all.size < SLOPE_SAMPLES) slope = 1000.0 else slopeEstablished = true
        } else if (previous != null) {
            if (all.size < SLOPE_SAMPLES) slope = previous.slope
            val maxSlopeStep = options.maxSlopeStepPpm * 1e-3
            slope = max(previous.slope - maxSlopeStep, min(previous.slope + maxSlopeStep, slope))
        }
        val used = if (kept.size >= MIN_SAMPLES) kept else all
        val offsets = used.map { it.perfMs - slope * (it.audioSec - a0) }
        var p0 =
            if (options.mode == PresentationMode.Paired) {
                quantile(offsets, 0.05) + options.latencyMs
            } else {
                quantile(offsets, 0.5)
            }
        if (previous != null) {
            val step = p0 - previous.predict(a0)
            p0 = previous.predict(a0) + max(-options.maxStepMs, min(options.maxStepMs, step))
        }
        line = Line(a0, p0, slope)
    }
}
