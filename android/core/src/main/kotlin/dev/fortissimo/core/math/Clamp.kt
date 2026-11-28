package dev.fortissimo.core.math

/**
 * Port of packages/core/src/math/clamp.ts. Limits [value] to [min, max]. NaN values pass through so
 * upstream bugs stay visible; an inverted or NaN range is a programming error and throws.
 */
fun clamp(
    value: Double,
    min: Double,
    max: Double,
): Double {
    if (!(min <= max)) throw IllegalArgumentException("clamp: invalid range [$min, $max]")
    if (value < min) return min
    if (value > max) return max
    return value
}
