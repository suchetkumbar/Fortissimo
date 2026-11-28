package dev.fortissimo.core.session

import dev.fortissimo.core.audio.decodeWav
import dev.fortissimo.core.dsp.checkDecodeAlignment
import dev.fortissimo.core.protocol.ServerMessage
import dev.fortissimo.core.protocol.TrackFormat
import java.security.MessageDigest

/*
 * Port of packages/web/src/audio/prepare.ts. Blocking: run it off the sync thread. The variant
 * decoder is the platform's (MediaCodec for FLAC on Android); the excerpt is always WAV.
 */

/** Decoded audio as far as the alignment check needs it; platforms may carry more (e.g. a PCM file). */
open class DecodedAudio(
    val sampleRateHz: Int,
    /** Channel 0, at least up to the excerpt's end plus the search radius. */
    val firstChannel: FloatArray,
)

interface TrackSource {
    /** Fetches a same-origin API path (from the prepare message). */
    fun fetchBytes(path: String): ByteArray

    fun decode(
        bytes: ByteArray,
        format: TrackFormat,
    ): DecodedAudio
}

sealed interface PreparedTrack {
    val trackId: String

    data class Ready(
        override val trackId: String,
        val format: TrackFormat,
        val audio: DecodedAudio,
        val decodeOffsetSec: Double,
        val confidence: Double,
    ) : PreparedTrack

    data class Failed(
        override val trackId: String,
        val reason: String,
    ) : PreparedTrack
}

fun sha256Hex(bytes: ByteArray): String =
    MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") {
        "%02x".format(it)
    }

private fun describe(error: Throwable) = error.message ?: error.javaClass.simpleName

fun prepareTrack(
    message: ServerMessage.Prepare,
    source: TrackSource,
): PreparedTrack {
    val trackId = message.trackId
    val excerpt =
        try {
            decodeWav(source.fetchBytes(message.excerpt.url))
        } catch (error: Exception) {
            return PreparedTrack.Failed(trackId, "excerpt: ${describe(error)}")
        }
    val reference = excerpt.channels.firstOrNull() ?: return PreparedTrack.Failed(trackId, "excerpt: no audio")

    val failures = mutableListOf<String>()
    for (variant in message.variants) {
        val name = variant.format.name.lowercase()
        try {
            val bytes = source.fetchBytes(variant.url)
            if (bytes.size.toLong() != variant.bytes || sha256Hex(bytes) != variant.sha256) {
                failures += "$name: hash mismatch"
                continue
            }
            val audio = source.decode(bytes, variant.format)
            if (audio.sampleRateHz != excerpt.sampleRateHz) {
                failures += "$name: unexpected decode"
                continue
            }
            val alignment =
                checkDecodeAlignment(
                    audio.firstChannel,
                    reference,
                    audio.sampleRateHz.toDouble(),
                    message.excerpt.offsetSec,
                )
            if (!alignment.ok) {
                failures += "$name: alignment confidence ${"%.2f".format(java.util.Locale.ROOT, alignment.confidence)}"
                continue
            }
            return PreparedTrack.Ready(trackId, variant.format, audio, alignment.decodeOffsetSec, alignment.confidence)
        } catch (error: Exception) {
            failures += "$name: ${describe(error)}"
        }
    }
    return PreparedTrack.Failed(trackId, failures.joinToString("; ").take(200).ifEmpty { "no variants" })
}
