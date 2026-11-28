package dev.fortissimo.core.session

import dev.fortissimo.core.audio.decodeWav
import dev.fortissimo.core.protocol.Excerpt
import dev.fortissimo.core.protocol.ServerMessage
import dev.fortissimo.core.protocol.TrackFormat
import dev.fortissimo.core.protocol.TrackVariant
import java.io.IOException
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.Random
import kotlin.math.abs
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertTrue

/** Mirrors packages/web/src/audio/prepare.test.ts. */
class TrackPreparerTest {
    private val rate = 48_000
    private val track = "a".repeat(64)
    private val canonical =
        Random(11).let { rng ->
            var a = 0.0
            FloatArray(2 * rate) {
                a = 0.95 * a + rng.nextGaussian() * 0.1
                a.toFloat()
            }
        }
    private val excerpt = canonical.copyOfRange(rate / 2, rate * 3 / 4)

    /** Minimal 16-bit mono WAV writer (the encoder is TS-only; decodeWav is checked by vectors). */
    private fun wav(samples: FloatArray): ByteArray {
        val buffer = ByteBuffer.allocate(44 + samples.size * 2).order(ByteOrder.LITTLE_ENDIAN)
        buffer.put("RIFF".toByteArray()).putInt(36 + samples.size * 2).put("WAVE".toByteArray())
        buffer
            .put("fmt ".toByteArray())
            .putInt(16)
            .putShort(1)
            .putShort(1)
            .putInt(rate)
            .putInt(rate * 2)
        buffer.putShort(2).putShort(16)
        buffer.put("data".toByteArray()).putInt(samples.size * 2)
        for (s in samples) buffer.putShort((s.coerceIn(-1f, 1f) * 32_767).toInt().toShort())
        return buffer.array()
    }

    private fun padded(padding: Int) = FloatArray(canonical.size + padding).also { canonical.copyInto(it, padding) }

    private val flacBytes = "flac".toByteArray()
    private val wavBytes = wav(padded(0))

    private fun message(
        flacHash: String = sha256Hex(flacBytes),
        wavHash: String = sha256Hex(wavBytes),
        wavSize: Int = wavBytes.size,
    ) = ServerMessage.Prepare(
        trackId = track,
        durationSec = 2.0,
        variants =
            listOf(
                TrackVariant(TrackFormat.Flac, "/api/t/track.flac", flacHash, flacBytes.size.toLong()),
                TrackVariant(TrackFormat.Wav, "/api/t/track.wav", wavHash, wavSize.toLong()),
            ),
        excerpt = Excerpt("/api/t/excerpt.wav", 0.5, 0.25),
    )

    private class Source(
        val files: Map<String, ByteArray>,
        val flac: () -> FloatArray,
    ) : TrackSource {
        val fetched = mutableListOf<String>()

        override fun fetchBytes(path: String): ByteArray {
            fetched += path
            return files[path] ?: throw IOException("HTTP 404")
        }

        override fun decode(
            bytes: ByteArray,
            format: TrackFormat,
        ): DecodedAudio =
            when (format) {
                TrackFormat.Flac -> DecodedAudio(48_000, flac())
                TrackFormat.Wav -> decodeWav(bytes).let { DecodedAudio(it.sampleRateHz, it.channels[0]) }
            }
    }

    private fun source(
        wavFile: ByteArray = wavBytes,
        flac: () -> FloatArray,
    ) = Source(
        mapOf("/api/t/track.flac" to flacBytes, "/api/t/track.wav" to wavFile, "/api/t/excerpt.wav" to wav(excerpt)),
        flac,
    )

    @Test
    fun `prefers FLAC and reports the decoder offset`() {
        val src = source { padded(1105) }
        val result = prepareTrack(message(), src)
        assertIs<PreparedTrack.Ready>(result)
        assertEquals(TrackFormat.Flac, result.format)
        assertTrue(abs(result.decodeOffsetSec * rate - 1105) < 0.05, "offset ${result.decodeOffsetSec * rate}")
        assertEquals(listOf("/api/t/excerpt.wav", "/api/t/track.flac"), src.fetched)
    }

    @Test
    fun `falls back to WAV when FLAC does not decode`() {
        val result = prepareTrack(message(), source { throw IllegalStateException("MediaCodec error") })
        assertIs<PreparedTrack.Ready>(result)
        assertEquals(TrackFormat.Wav, result.format)
    }

    @Test
    fun `refuses files whose hash does not match`() {
        val result = prepareTrack(message("0".repeat(64), "1".repeat(64)), source { padded(0) })
        assertEquals(PreparedTrack.Failed(track, "flac: hash mismatch; wav: hash mismatch"), result)
    }

    @Test
    fun `fails when the excerpt is not in the decoded audio`() {
        val other = canonical.reversedArray()
        val otherWav = wav(other)
        val result =
            prepareTrack(message(wavHash = sha256Hex(otherWav), wavSize = otherWav.size), source(otherWav) { other })
        assertIs<PreparedTrack.Failed>(result)
        assertTrue(result.reason.startsWith("flac: alignment confidence 0."), result.reason)
        assertTrue(result.reason.contains("; wav: alignment confidence 0."), result.reason)
    }

    @Test
    fun `fails when the excerpt cannot be fetched`() {
        val result =
            prepareTrack(message().copy(excerpt = Excerpt("/api/t/missing.wav", 0.5, 0.25)), source { padded(0) })
        assertEquals(PreparedTrack.Failed(track, "excerpt: HTTP 404"), result)
    }
}
