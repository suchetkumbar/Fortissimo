package dev.fortissimo.core.clock

import dev.fortissimo.core.time.LinearMap
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sqrt

/** Port of packages/core/src/clock/estimator.ts (D-022). Keep in step with it; golden vectors check. */
data class ClockSyncOptions(
    val windowMs: Double = 120_000.0,
    val maxSamples: Int = 600,
    val keepFraction: Double = 0.3,
    val minKeep: Int = 6,
    val priorDriftPpm: Double = 100.0,
    val envelopeMinSpanMs: Double = 20_000.0,
    val huberK: Double = 1.5,
    val irlsIterations: Int = 4,
    val noiseFloorMs: Double = 0.02,
    val jumpThresholdMs: Double = 3.0,
    val jumpConfirmations: Int = 3,
)

enum class DriftSource { Regression, Envelope }

data class ClockEstimate(
    val offsetMs: Double,
    val driftPpm: Double,
    val driftSource: DriftSource,
    val offsetUncertaintyMs: Double,
    val rttFloorMs: Double,
    val sampleCount: Int,
    val usedCount: Int,
    /** syncMap: client monotonic ms → server ms. */
    val map: LinearMap,
)

class ClockSyncEstimator(
    private val options: ClockSyncOptions = ClockSyncOptions(),
) {
    private class Fit(
        val tcMs: Double,
        val yRefMs: Double,
        val a: Double,
        val b: Double,
        val driftSource: DriftSource,
        val sigmaMs: Double,
        val v00: Double,
        val v01: Double,
        val v11: Double,
        val usedCount: Int,
        val rttFloorMs: Double,
    )

    private class Line(
        val a: Double,
        val b: Double,
        val sigmaMs: Double,
        val v00: Double,
        val v01: Double,
        val v11: Double,
    )

    private var samples: List<NtpSample> = emptyList()
    private var pendingJump = mutableListOf<NtpSample>()
    private var fit: Fit? = null
    private var fitDirty = false

    var resets: Int = 0
        private set

    fun reset() {
        samples = emptyList()
        pendingJump = mutableListOf()
        fit = null
        fitDirty = false
    }

    fun addSample(sample: NtpSample) {
        if (isJumpCandidate(sample)) {
            pendingJump.add(sample)
            if (pendingJump.size >= options.jumpConfirmations) {
                samples = pendingJump.toList()
                pendingJump = mutableListOf()
                resets += 1
                fitDirty = true
            }
            return
        }
        pendingJump = mutableListOf()
        samples = samples + sample
        prune(sample.localMs)
        fitDirty = true
    }

    fun estimate(atLocalMs: Double): ClockEstimate? {
        val f = currentFit() ?: return null
        val u = atLocalMs - f.tcMs
        val offsetMs = f.yRefMs + f.a + f.b * u
        val variance = f.sigmaMs * f.sigmaMs * (f.v00 + 2 * u * f.v01 + u * u * f.v11)
        return ClockEstimate(
            offsetMs = offsetMs,
            driftPpm = f.b * 1e6,
            driftSource = f.driftSource,
            offsetUncertaintyMs = sqrt(max(variance, 0.0)),
            rttFloorMs = f.rttFloorMs,
            sampleCount = samples.size,
            usedCount = f.usedCount,
            map = LinearMap(inRef = atLocalMs, outRef = atLocalMs + offsetMs, rate = 1 + f.b),
        )
    }

    private fun isJumpCandidate(sample: NtpSample): Boolean {
        val f = currentFit() ?: return false
        if (f.usedCount < options.minKeep) return false
        val predicted = f.yRefMs + f.a + f.b * (sample.localMs - f.tcMs)
        val unexplained = abs(sample.offsetMs - predicted) - sample.rttMs / 2
        return unexplained > options.jumpThresholdMs
    }

    private fun prune(latestLocalMs: Double) {
        val oldest = latestLocalMs - options.windowMs
        samples = samples.filter { it.localMs >= oldest }
        if (samples.size > options.maxSamples) samples = samples.takeLast(options.maxSamples)
    }

    private fun currentFit(): Fit? {
        if (fitDirty) {
            fit = computeFit()
            fitDirty = false
        }
        return fit
    }

    private fun computeFit(): Fit? {
        val all = samples
        if (all.isEmpty()) return null
        val keepCount = min(all.size, max(ceil(options.keepFraction * all.size).toInt(), options.minKeep))
        val kept = all.sortedBy { it.rttMs }.take(keepCount)
        val rttFloorMs = kept.first().rttMs

        val tcMs = kept.fold(0.0) { sum, s -> sum + s.localMs } / kept.size
        val yRefMs = median(kept.map { it.offsetMs })
        val u = DoubleArray(kept.size) { kept[it].localMs - tcMs }
        val y = DoubleArray(kept.size) { kept[it].offsetMs - yRefMs }

        val regression = robustLine(u, y)
        val slope = envelopeSlope(all, yRefMs)
        if (slope == null) {
            return Fit(
                tcMs,
                yRefMs,
                regression.a,
                regression.b,
                DriftSource.Regression,
                regression.sigmaMs,
                regression.v00,
                regression.v01,
                regression.v11,
                kept.size,
                rttFloorMs,
            )
        }
        val z = DoubleArray(y.size) { y[it] - slope * u[it] }
        val (a, sigmaMs, v00) = robustLevel(z)
        return Fit(
            tcMs,
            yRefMs,
            a,
            slope,
            DriftSource.Envelope,
            sigmaMs,
            v00,
            0.0,
            regression.v11,
            kept.size,
            rttFloorMs,
        )
    }

    private fun envelopeSlope(
        all: List<NtpSample>,
        refMs: Double,
    ): Double? {
        var minT = Double.POSITIVE_INFINITY
        var maxT = Double.NEGATIVE_INFINITY
        for (s in all) {
            minT = min(minT, s.localMs)
            maxT = max(maxT, s.localMs)
        }
        if (maxT - minT < options.envelopeMinSpanMs) return null
        val forward = lowerEnvelopeSlope(all.map { EnvelopePoint(it.localMs, it.forwardMs - refMs) }) ?: return null
        val reverse = lowerEnvelopeSlope(all.map { EnvelopePoint(it.localMs, it.reverseMs + refMs) }) ?: return null
        return (forward - reverse) / 2
    }

    private fun robustLine(
        u: DoubleArray,
        y: DoubleArray,
    ): Line {
        val priorSlope = options.priorDriftPpm * 1e-6
        var weights = DoubleArray(y.size) { 1.0 }
        var sigmaMs = max(options.noiseFloorMs, robustSigma(y.toList()))
        var a = 0.0
        var b = 0.0
        var v00 = 1.0
        var v01 = 0.0
        var v11 = 0.0
        repeat(options.irlsIterations) {
            var s0 = 0.0
            var s1 = 0.0
            var s2 = 0.0
            var sy = 0.0
            var suy = 0.0
            for (i in y.indices) {
                val w = weights[i]
                s0 += w
                s1 += w * u[i]
                s2 += w * u[i] * u[i]
                sy += w * y[i]
                suy += w * u[i] * y[i]
            }
            val ratio = sigmaMs / priorSlope
            val m11 = s2 + ratio * ratio
            val det = s0 * m11 - s1 * s1
            a = (m11 * sy - s1 * suy) / det
            b = (s0 * suy - s1 * sy) / det
            v00 = m11 / det
            v01 = -s1 / det
            v11 = s0 / det
            val residuals = List(y.size) { y[it] - a - b * u[it] }
            sigmaMs = max(options.noiseFloorMs, robustSigma(residuals))
            weights = huberWeights(residuals, sigmaMs)
        }
        return Line(a, b, sigmaMs, v00, v01, v11)
    }

    /** Huber IRLS location of z: (a, sigma, 1 / Σw). */
    private fun robustLevel(z: DoubleArray): Triple<Double, Double, Double> {
        var a = median(z.toList())
        var sigmaMs = max(options.noiseFloorMs, robustSigma(z.map { it - a }))
        var sumWeights = z.size.toDouble()
        repeat(options.irlsIterations) {
            val weights = huberWeights(z.map { it - a }, sigmaMs)
            sumWeights = weights.fold(0.0) { s, w -> s + w }
            var weighted = 0.0
            for (i in z.indices) weighted += weights[i] * z[i]
            a = weighted / sumWeights
            sigmaMs = max(options.noiseFloorMs, robustSigma(z.map { it - a }))
        }
        return Triple(a, sigmaMs, 1 / sumWeights)
    }

    private fun huberWeights(
        residuals: List<Double>,
        sigmaMs: Double,
    ): DoubleArray {
        val limit = options.huberK * sigmaMs
        return DoubleArray(residuals.size) { if (abs(residuals[it]) <= limit) 1.0 else limit / abs(residuals[it]) }
    }

    private companion object {
        fun median(values: List<Double>): Double {
            val s = values.sorted()
            val mid = s.size shr 1
            return if (s.size % 2 == 1) s[mid] else (s[mid - 1] + s[mid]) / 2
        }

        /** Median absolute deviation scaled to a normal standard deviation. */
        fun robustSigma(residuals: List<Double>): Double = 1.4826 * median(residuals.map { abs(it) })
    }
}
