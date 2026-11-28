package dev.fortissimo.core.audio

import java.nio.ByteBuffer
import java.nio.ByteOrder

/** Port of decodeWav in packages/core/src/audio/wav.ts (golden vectors: wav.json). */
enum class WavFormat { Pcm16, Pcm24, Float32 }

class DecodedWav(
    val sampleRateHz: Int,
    val channels: List<FloatArray>,
    val format: WavFormat,
)

class WavFormatException(
    message: String,
) : IllegalArgumentException(message)

private const val FORMAT_PCM = 1
private const val FORMAT_FLOAT = 3
private const val FORMAT_EXTENSIBLE = 0xfffe
private const val PCM16_SCALE = 32_767f
private const val PCM24_SCALE = 8_388_607f

fun decodeWav(bytes: ByteArray): DecodedWav {
    val view = ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN)

    fun tag(offset: Int) = if (offset + 4 <= bytes.size) String(bytes, offset, 4, Charsets.US_ASCII) else ""
    if (tag(0) != "RIFF" || tag(8) != "WAVE") throw WavFormatException("decodeWav: not a RIFF/WAVE file")

    var formatTag = -1
    var channelCount = 0
    var sampleRateHz = 0
    var bitsPerSample = 0
    var dataOffset = -1
    var dataBytes = 0L
    var offset = 12
    while (offset + 8 <= bytes.size) {
        val id = tag(offset)
        val size = view.getInt(offset + 4).toLong() and 0xffffffffL
        val body = offset + 8
        if (id == "fmt ") {
            formatTag = view.getShort(body).toInt() and 0xffff
            channelCount = view.getShort(body + 2).toInt() and 0xffff
            sampleRateHz = view.getInt(body + 4)
            bitsPerSample = view.getShort(body + 14).toInt() and 0xffff
            if (formatTag == FORMAT_EXTENSIBLE) formatTag = view.getShort(body + 24).toInt() and 0xffff
        }
        if (id == "data") {
            dataOffset = body
            dataBytes = minOf(size, (bytes.size - body).toLong())
            break
        }
        val next = body + size + (size % 2)
        if (next > Int.MAX_VALUE) break
        offset = next.toInt()
    }
    if (formatTag < 0) throw WavFormatException("decodeWav: missing fmt chunk")
    if (dataOffset < 0) throw WavFormatException("decodeWav: missing data chunk")

    val format =
        when {
            formatTag == FORMAT_PCM && bitsPerSample == 16 -> WavFormat.Pcm16
            formatTag == FORMAT_PCM && bitsPerSample == 24 -> WavFormat.Pcm24
            formatTag == FORMAT_FLOAT && bitsPerSample == 32 -> WavFormat.Float32
            else -> throw WavFormatException("decodeWav: unsupported format tag $formatTag at $bitsPerSample bits")
        }
    val bytesPerSample = bitsPerSample / 8
    val frames = (dataBytes / (bytesPerSample * channelCount)).toInt()
    val channels = List(channelCount) { FloatArray(frames) }
    var p = dataOffset
    for (i in 0 until frames) {
        for (channel in channels) {
            channel[i] =
                when (format) {
                    WavFormat.Pcm16 -> {
                        view.getShort(p) / PCM16_SCALE
                    }

                    WavFormat.Pcm24 -> {
                        val raw =
                            (bytes[p].toInt() and 0xff) or
                                ((bytes[p + 1].toInt() and 0xff) shl 8) or
                                ((bytes[p + 2].toInt() and 0xff) shl 16)
                        (if (raw >= 0x800000) raw - 0x1000000 else raw) / PCM24_SCALE
                    }

                    WavFormat.Float32 -> {
                        view.getFloat(p)
                    }
                }
            p += bytesPerSample
        }
    }
    return DecodedWav(sampleRateHz, channels, format)
}
