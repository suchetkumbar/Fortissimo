package dev.fortissimo.core.dsp

import kotlin.math.PI
import kotlin.math.ceil
import kotlin.math.cos
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sin
import kotlin.math.sqrt

/** Port of packages/core/src/dsp/fft.ts (golden vectors: dsp.json). */
fun nextPow2(n: Int): Int {
    var p = 1
    while (p < n) p *= 2
    return p
}

/** In-place iterative radix-2 FFT; `inverse` computes the inverse transform, scaled by 1/n. */
fun fft(
    re: DoubleArray,
    im: DoubleArray,
    inverse: Boolean = false,
) {
    val n = re.size
    require(im.size == n && (n and (n - 1)) == 0) { "fft: length must be a power of two (got $n)" }
    var j = 0
    for (i in 1 until n) {
        var bit = n shr 1
        while (j and bit != 0) {
            j = j xor bit
            bit = bit shr 1
        }
        j = j xor bit
        if (i < j) {
            val tr = re[i]
            re[i] = re[j]
            re[j] = tr
            val ti = im[i]
            im[i] = im[j]
            im[j] = ti
        }
    }
    val sign = if (inverse) 1 else -1
    var size = 2
    while (size <= n) {
        val angle = sign * 2 * PI / size
        val wRe = cos(angle)
        val wIm = sin(angle)
        val half = size / 2
        var start = 0
        while (start < n) {
            var curRe = 1.0
            var curIm = 0.0
            for (k in 0 until half) {
                val a = start + k
                val b = a + half
                val tRe = re[b] * curRe - im[b] * curIm
                val tIm = re[b] * curIm + im[b] * curRe
                val aRe = re[a]
                val aIm = im[a]
                re[a] = aRe + tRe
                im[a] = aIm + tIm
                re[b] = aRe - tRe
                im[b] = aIm - tIm
                val nextRe = curRe * wRe - curIm * wIm
                curIm = curRe * wIm + curIm * wRe
                curRe = nextRe
            }
            start += size
        }
        size *= 2
    }
    if (inverse) {
        for (i in 0 until n) {
            re[i] /= n
            im[i] /= n
        }
    }
}

/** r[lag] = Σₖ template[k] · signal[lag + k] for lag = 0 … signal.size − template.size. */
fun crossCorrelate(
    signal: FloatArray,
    template: FloatArray,
): DoubleArray {
    val n = signal.size
    val m = template.size
    require(m in 1..n) { "crossCorrelate: template must be non-empty and fit in the signal" }
    val size = nextPow2(n + m - 1)
    val sRe = DoubleArray(size)
    val sIm = DoubleArray(size)
    val tRe = DoubleArray(size)
    val tIm = DoubleArray(size)
    for (i in 0 until n) sRe[i] = signal[i].toDouble()
    for (i in 0 until m) tRe[i] = template[i].toDouble()
    fft(sRe, sIm)
    fft(tRe, tIm)
    for (i in 0 until size) {
        val a = sRe[i]
        val b = sIm[i]
        val c = tRe[i]
        val d = tIm[i]
        sRe[i] = a * c + b * d
        sIm[i] = b * c - a * d
    }
    fft(sRe, sIm, inverse = true)
    return sRe.copyOfRange(0, n - m + 1)
}

fun parabolicPeakOffset(
    before: Double,
    peak: Double,
    after: Double,
): Double {
    val denominator = before - 2 * peak + after
    return if (denominator == 0.0) 0.0 else 0.5 * (before - after) / denominator
}

data class AlignmentResult(
    val offsetSamples: Double,
    val confidence: Double,
)

/** Where `excerpt` occurs in `signal`, searching expected ± radius (decode alignment, pitfall 6). */
fun alignByCorrelation(
    signal: FloatArray,
    excerpt: FloatArray,
    expectedOffsetSamples: Double,
    searchRadiusSamples: Double,
): AlignmentResult {
    val m = excerpt.size
    val first = max(0, floor(expectedOffsetSamples - searchRadiusSamples).toInt())
    val last = min(signal.size - m, ceil(expectedOffsetSamples + searchRadiusSamples).toInt())
    require(last >= first) { "alignByCorrelation: search window is outside the signal" }
    val window = signal.copyOfRange(first, last + m)
    val r = crossCorrelate(window, excerpt)

    var best = 0
    for (i in 1 until r.size) if (r[i] > r[best]) best = i
    val fraction = if (best > 0 && best < r.size - 1) parabolicPeakOffset(r[best - 1], r[best], r[best + 1]) else 0.0

    var excerptEnergy = 0.0
    var windowEnergy = 0.0
    for (k in 0 until m) {
        excerptEnergy += excerpt[k].toDouble() * excerpt[k]
        windowEnergy += window[best + k].toDouble() * window[best + k]
    }
    val norm = sqrt(excerptEnergy * windowEnergy)
    return AlignmentResult(first + best + fraction, if (norm == 0.0) 0.0 else r[best] / norm)
}
