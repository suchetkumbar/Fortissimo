package dev.fortissimo.core.math

import kotlin.math.floor
import kotlin.math.min

/** Port of quantile in packages/core/src/stats/stats.ts: linear interpolation (R type 7). */
fun quantile(
    values: List<Double>,
    q: Double,
): Double {
    require(values.isNotEmpty()) { "quantile: empty input" }
    require(q in 0.0..1.0) { "quantile: q must be in [0, 1], got $q" }
    val sorted = values.sorted()
    val position = (sorted.size - 1) * q
    val lowerIndex = floor(position).toInt()
    val lower = sorted[lowerIndex]
    val upper = sorted[min(lowerIndex + 1, sorted.size - 1)]
    return lower + (upper - lower) * (position - lowerIndex)
}
