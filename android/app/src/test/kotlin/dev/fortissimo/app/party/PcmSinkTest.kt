package dev.fortissimo.app.party

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.nio.ByteBuffer
import java.nio.ByteOrder

class PcmSinkTest {
    @get:Rule
    val tmp = TemporaryFolder()

    private fun shorts(bytes: ByteArray): ShortArray {
        val b = ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN).asShortBuffer()
        return ShortArray(b.remaining()).also { b.get(it) }
    }

    @Test
    fun writesInterleavedPcm16AndKeepsTheHeadOfChannelZero() {
        val file = tmp.newFile()
        val sink = PcmSink(file, headFrames = 3)
        val chunk = ByteBuffer.allocate(16).order(ByteOrder.LITTLE_ENDIAN)
        // frames: (100, -100), (200, -200), (300, -300), (400, -400)
        for (f in 1..4) chunk.putShort((f * 100).toShort()).putShort((-f * 100).toShort())
        chunk.flip()
        sink.writePcm16(chunk, 2)
        val decoded = sink.finish(48_000)

        assertEquals(4L, decoded.frames)
        assertEquals(2, decoded.channelCount)
        assertArrayEquals(shortArrayOf(100, -100, 200, -200, 300, -300, 400, -400), shorts(file.readBytes()))
        assertArrayEquals(floatArrayOf(100 / 32_767f, 200 / 32_767f, 300 / 32_767f), decoded.firstChannel, 0f)
        assertEquals(0, chunk.position()) // the caller's buffer is untouched
    }

    @Test
    fun convertsFloatAndPlanarInputWithClipping() {
        val file = tmp.newFile()
        val sink = PcmSink(file, headFrames = 10)
        val floats =
            ByteBuffer
                .allocate(8)
                .order(ByteOrder.LITTLE_ENDIAN)
                .putFloat(0.5f)
                .putFloat(-2f)
        floats.flip()
        sink.writeFloat(floats, 2)
        sink.writeChannels(listOf(floatArrayOf(1f, 0f), floatArrayOf(-1f, 0.25f)))
        val decoded = sink.finish(44_100)

        assertEquals(3L, decoded.frames)
        assertArrayEquals(shortArrayOf(16_384, -32_767, 32_767, -32_767, 0, 8_192), shorts(file.readBytes()))
        assertArrayEquals(floatArrayOf(0.5f, 1f, 0f), decoded.firstChannel, 0f)
        assertEquals(44_100, decoded.sampleRateHz)
    }

    @Test
    fun handlesTracksLongerThanItsScratchBuffer() {
        val file = tmp.newFile()
        val sink = PcmSink(file, headFrames = 5)
        val left = FloatArray(100_000) { (it % 200 - 100) / 100f }
        sink.writeChannels(listOf(left, left))
        val decoded = sink.finish(48_000)
        assertEquals(100_000L, decoded.frames)
        assertEquals(400_000L, file.length())
        assertEquals(5, decoded.firstChannel.size)
    }

    @Test
    fun refusesAChannelCountChange() {
        val sink = PcmSink(tmp.newFile(), headFrames = 1)
        sink.writeChannels(listOf(floatArrayOf(0f), floatArrayOf(0f)))
        assertThrows(IllegalStateException::class.java) { sink.writeChannels(listOf(floatArrayOf(0f))) }
        sink.close()
    }
}
