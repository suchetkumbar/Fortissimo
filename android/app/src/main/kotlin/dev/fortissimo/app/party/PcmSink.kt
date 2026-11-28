package dev.fortissimo.app.party

import dev.fortissimo.core.session.DecodedAudio
import java.io.BufferedOutputStream
import java.io.Closeable
import java.io.File
import java.io.FileOutputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder

/** A decoded track on disk (interleaved 16-bit PCM) plus channel 0's opening seconds in memory. */
class DecodedTrackFile(
    sampleRateHz: Int,
    head: FloatArray,
    val pcmFile: File,
    val channelCount: Int,
    val frames: Long,
) : DecodedAudio(sampleRateHz, head)

/**
 * Collects decoder output: writes interleaved little-endian 16-bit PCM to [file] (a whole track as
 * floats would be ~100 MB) and keeps the first [headFrames] of channel 0 as floats for the
 * decode-alignment check. Not thread-safe; one decoder feeds it.
 */
class PcmSink(
    private val file: File,
    private val headFrames: Int,
) : Closeable {
    private val out = BufferedOutputStream(FileOutputStream(file), 1 shl 16)
    private val head = FloatArray(headFrames)
    private val scratch = ByteBuffer.allocate(1 shl 16).order(ByteOrder.LITTLE_ENDIAN)
    private var channels = 0
    var frames = 0L
        private set

    /** Interleaved 16-bit PCM in native (little-endian) order, as MediaCodec delivers it. */
    fun writePcm16(
        buffer: ByteBuffer,
        channelCount: Int,
    ) {
        checkChannels(channelCount)
        val samples = buffer.duplicate().order(ByteOrder.LITTLE_ENDIAN)
        while (samples.remaining() >= 2 * channelCount) {
            for (c in 0 until channelCount) {
                val s = samples.getShort()
                if (c == 0) keepHead(s / 32_767f)
                put(s)
            }
            frames++
        }
    }

    /** Interleaved 32-bit float PCM (MediaCodec with KEY_PCM_ENCODING = ENCODING_PCM_FLOAT). */
    fun writeFloat(
        buffer: ByteBuffer,
        channelCount: Int,
    ) {
        checkChannels(channelCount)
        val samples = buffer.duplicate().order(ByteOrder.LITTLE_ENDIAN)
        while (samples.remaining() >= 4 * channelCount) {
            for (c in 0 until channelCount) {
                val v = samples.getFloat()
                if (c == 0) keepHead(v)
                put(toPcm16(v))
            }
            frames++
        }
    }

    /** Planar float channels (e.g. from decodeWav). */
    fun writeChannels(channelData: List<FloatArray>) {
        checkChannels(channelData.size)
        val length = channelData.minOf { it.size }
        for (i in 0 until length) {
            keepHead(channelData[0][i])
            for (channel in channelData) put(toPcm16(channel[i]))
            frames++
        }
    }

    fun finish(sampleRateHz: Int): DecodedTrackFile {
        close()
        val kept = minOf(frames, headFrames.toLong()).toInt()
        return DecodedTrackFile(sampleRateHz, head.copyOf(kept), file, channels, frames)
    }

    override fun close() {
        flushScratch()
        out.close()
    }

    private fun checkChannels(count: Int) {
        require(count > 0) { "no channels" }
        if (channels == 0) channels = count
        check(channels == count) { "channel count changed mid-stream ($channels → $count)" }
    }

    private fun keepHead(value: Float) {
        if (frames < headFrames) head[frames.toInt()] = value
    }

    private fun put(sample: Short) {
        if (scratch.remaining() < 2) flushScratch()
        scratch.putShort(sample)
    }

    private fun flushScratch() {
        if (scratch.position() > 0) out.write(scratch.array(), 0, scratch.position())
        scratch.clear()
    }

    private fun toPcm16(v: Float): Short = (v.coerceIn(-1f, 1f) * 32_767f).let { Math.round(it) }.toShort()
}
