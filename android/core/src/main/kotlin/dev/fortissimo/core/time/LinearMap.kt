package dev.fortissimo.core.time

/**
 * Port of packages/core/src/time/time.ts. out = outRef + rate · (in − inRef). Working relative to a
 * reference point keeps full precision for large values such as server time (~1.8e12 ms).
 * Clock domains (server ms, monotonic ms, audio s) are documented per use (ARCHITECTURE §4, §4.9).
 */
data class LinearMap(
    val inRef: Double,
    val outRef: Double,
    val rate: Double,
) {
    init {
        require(rate.isFinite() && rate > 0) { "LinearMap rate must be finite and > 0, got $rate" }
    }

    fun apply(value: Double): Double = outRef + rate * (value - inRef)

    fun inverse(): LinearMap = LinearMap(inRef = outRef, outRef = inRef, rate = 1 / rate)

    /** this, then [next]: A → B → C as one map. */
    fun then(next: LinearMap): LinearMap =
        LinearMap(inRef = inRef, outRef = next.apply(outRef), rate = rate * next.rate)

    companion object {
        val IDENTITY = LinearMap(0.0, 0.0, 1.0)
    }
}

fun secToMs(seconds: Double): Double = seconds * 1000

fun msToSec(milliseconds: Double): Double = milliseconds / 1000
