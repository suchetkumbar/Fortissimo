package dev.fortissimo.core.dsp

import kotlin.math.floor
import kotlin.math.max

/** Port of packages/core/src/dsp/decode-alignment.ts (golden vectors: dsp.json decodeAlignments). */
const val MIN_ALIGNMENT_CONFIDENCE = 0.9
const val DEFAULT_ALIGNMENT_SEARCH_SEC = 0.1

data class DecodeAlignment(
    val ok: Boolean,
    /** decodedPositionSec − canonicalPositionSec: > 0 means the decoder added leading padding. */
    val decodeOffsetSec: Double,
    val confidence: Double,
)

fun checkDecodeAlignment(
    decoded: FloatArray,
    excerpt: FloatArray,
    sampleRateHz: Double,
    excerptOffsetSec: Double,
    searchRadiusSec: Double = DEFAULT_ALIGNMENT_SEARCH_SEC,
): DecodeAlignment {
    val radius = searchRadiusSec * sampleRateHz
    val expected = excerptOffsetSec * sampleRateHz
    val first = max(0, floor(expected - radius).toInt())
    if (excerpt.isEmpty() || decoded.size < first + excerpt.size) return DecodeAlignment(false, 0.0, 0.0)
    val found = alignByCorrelation(decoded, excerpt, expected, radius)
    val confidence = if (found.confidence.isFinite()) found.confidence else 0.0
    return DecodeAlignment(
        confidence >= MIN_ALIGNMENT_CONFIDENCE,
        (found.offsetSamples - expected) / sampleRateHz,
        confidence,
    )
}
