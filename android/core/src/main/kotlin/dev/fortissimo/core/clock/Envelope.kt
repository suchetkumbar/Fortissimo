package dev.fortissimo.core.clock

/** Port of packages/core/src/clock/envelope.ts. */
data class EnvelopePoint(
    val t: Double,
    val y: Double,
)

/**
 * Slope of the lower envelope of (t, y) (Moon, Skelly & Towsley 1999): the lower-convex-hull edge under
 * the mean time. Null with fewer than two distinct times.
 */
fun lowerEnvelopeSlope(points: List<EnvelopePoint>): Double? {
    if (points.size < 2) return null
    // Same order as the TS sort: by t, then y (both sorts are stable).
    val sorted = points.sortedWith(compareBy<EnvelopePoint> { it.t }.thenBy { it.y })
    val spanT = sorted.last().t - sorted.first().t
    if (spanT == 0.0) return null

    val hull = ArrayList<EnvelopePoint>()
    for (p in sorted) {
        if (hull.lastOrNull()?.t == p.t) continue
        while (hull.size >= 2) {
            val a = hull[hull.size - 2]
            val b = hull[hull.size - 1]
            val cross = (b.t - a.t) * (p.y - a.y) - (b.y - a.y) * (p.t - a.t)
            if (cross > 0) break
            hull.removeAt(hull.size - 1)
        }
        hull.add(p)
    }

    val tMean = points.fold(0.0) { sum, p -> sum + p.t } / points.size
    for (i in 0 until hull.size - 1) {
        val a = hull[i]
        val b = hull[i + 1]
        if (tMean >= a.t && tMean <= b.t) return (b.y - a.y) / (b.t - a.t)
    }
    return null
}
