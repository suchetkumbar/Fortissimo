package dev.fortissimo.app.party

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import dev.fortissimo.core.dsp.checkDecodeAlignment
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.Random
import kotlin.math.abs

/** The platform FLAC decoder (MediaCodec), on a real device or emulator. */
@RunWith(AndroidJUnit4::class)
class MediaCodecDecodeTest {
    private val dir =
        File(InstrumentationRegistry.getInstrumentation().targetContext.cacheDir, "decode-test").apply { mkdirs() }

    @After
    fun cleanUp() {
        dir.deleteRecursively()
    }

    private val rate = 48_000
    private val frames = 2 * rate + 1234 // not a whole number of blocks
    private val left: ShortArray
    private val right: ShortArray

    init {
        val rng = Random(5)
        var a = 0.0
        left =
            ShortArray(frames) {
                a = 0.95 * a + rng.nextGaussian() * 1_500
                a.toInt().coerceIn(-32_767, 32_767).toShort()
            }
        right = ShortArray(frames) { (-left[it]).toShort() }
    }

    @Test
    fun decodesFlacLosslesslyIntoTheTrackFile() {
        val flac = File(dir, "in.flac").apply { writeBytes(VerbatimFlac.encode(left, right)) }
        val decoded = decodeWithMediaCodec(flac, File(dir, "out.pcm"))

        assertEquals(rate, decoded.sampleRateHz)
        assertEquals(2, decoded.channelCount)
        assertEquals(frames.toLong(), decoded.frames)
        val pcm = ByteBuffer.wrap(decoded.pcmFile.readBytes()).order(ByteOrder.LITTLE_ENDIAN).asShortBuffer()
        val interleaved = ShortArray(pcm.remaining()).also { pcm.get(it) }
        val expected = ShortArray(frames * 2) { if (it % 2 == 0) left[it / 2] else right[it / 2] }
        assertArrayEquals(expected, interleaved)
        // shorter than the 8 s head, so all of channel 0 is kept in memory
        assertEquals(frames, decoded.firstChannel.size)
        assertEquals(left[1000] / 32_767f, decoded.firstChannel[1000], 0f)
    }

    @Test
    fun findsNoDecoderOffsetForFlac() {
        val flac = File(dir, "in.flac").apply { writeBytes(VerbatimFlac.encode(left, right)) }
        val decoded = decodeWithMediaCodec(flac, File(dir, "out.pcm"))
        val excerptStart = rate / 2
        val excerpt = FloatArray(rate / 4) { left[excerptStart + it] / 32_767f }
        val alignment = checkDecodeAlignment(decoded.firstChannel, excerpt, rate.toDouble(), 0.5)
        assertTrue("confidence ${alignment.confidence}", alignment.ok)
        assertTrue("offset ${alignment.decodeOffsetSec * rate} samples", abs(alignment.decodeOffsetSec * rate) < 0.05)
    }
}
