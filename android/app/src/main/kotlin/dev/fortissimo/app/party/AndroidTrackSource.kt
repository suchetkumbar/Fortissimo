package dev.fortissimo.app.party

import android.media.AudioFormat
import android.media.MediaCodec
import android.media.MediaExtractor
import android.media.MediaFormat
import dev.fortissimo.core.audio.decodeWav
import dev.fortissimo.core.protocol.TrackFormat
import dev.fortissimo.core.session.DecodedAudio
import dev.fortissimo.core.session.JoinTarget
import dev.fortissimo.core.session.TrackSource
import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.File
import java.io.IOException

/** Channel 0 kept in memory: enough for an excerpt at ≤ 5 s + 0.5 s + the ±0.1 s search. */
private const val HEAD_SEC = 8

/** Largest track file accepted (the server's default upload limit is 300 MB). */
private const val MAX_DOWNLOAD_BYTES = 400L * 1024 * 1024

private const val CODEC_TIMEOUT_US = 10_000L
private const val DECODE_DEADLINE_MS = 120_000L

/**
 * Downloads one track's files from the party server and decodes them into a PCM file under [dir].
 * FLAC goes through the platform decoder (MediaCodec), WAV through the core reader. Blocking.
 */
class AndroidTrackSource(
    private val http: OkHttpClient,
    private val target: JoinTarget,
    private val dir: File,
) : TrackSource {
    override fun fetchBytes(path: String): ByteArray {
        require(path.startsWith("/api/")) { "unexpected path" }
        val request = Request.Builder().url(target.origin + path).build()
        http.newCall(request).execute().use { response ->
            if (!response.isSuccessful) throw IOException("HTTP ${response.code}")
            val length = response.body.contentLength()
            if (length > MAX_DOWNLOAD_BYTES) throw IOException("file too large")
            return response.body.bytes()
        }
    }

    override fun decode(
        bytes: ByteArray,
        format: TrackFormat,
    ): DecodedAudio {
        dir.mkdirs()
        val pcm = File(dir, "${format.name.lowercase()}.pcm")
        return when (format) {
            TrackFormat.Wav -> {
                val wav = decodeWav(bytes)
                PcmSink(pcm, HEAD_SEC * wav.sampleRateHz).use { sink ->
                    sink.writeChannels(wav.channels)
                    sink.finish(wav.sampleRateHz)
                }
            }

            TrackFormat.Flac -> {
                val encoded = File(dir, "download.flac")
                encoded.writeBytes(bytes)
                try {
                    decodeWithMediaCodec(encoded, pcm)
                } finally {
                    encoded.delete()
                }
            }
        }
    }
}

/** Decodes the first audio stream of [input] with MediaCodec into [output] (see [PcmSink]). */
fun decodeWithMediaCodec(
    input: File,
    output: File,
): DecodedTrackFile {
    val extractor = MediaExtractor()
    try {
        extractor.setDataSource(input.path)
        val trackIndex =
            (0 until extractor.trackCount).firstOrNull {
                extractor.getTrackFormat(it).getString(MediaFormat.KEY_MIME)?.startsWith("audio/") == true
            } ?: throw IOException("no audio stream")
        extractor.selectTrack(trackIndex)
        val inputFormat = extractor.getTrackFormat(trackIndex)
        val mime = checkNotNull(inputFormat.getString(MediaFormat.KEY_MIME))
        var sampleRateHz = inputFormat.getInteger(MediaFormat.KEY_SAMPLE_RATE)
        var channelCount = inputFormat.getInteger(MediaFormat.KEY_CHANNEL_COUNT)
        var encoding = AudioFormat.ENCODING_PCM_16BIT

        val codec = MediaCodec.createDecoderByType(mime)
        val sink = PcmSink(output, HEAD_SEC * sampleRateHz)
        try {
            codec.configure(inputFormat, null, null, 0)
            codec.start()
            val info = MediaCodec.BufferInfo()
            val deadline = System.nanoTime() + DECODE_DEADLINE_MS * 1_000_000
            var inputDone = false
            var outputDone = false
            while (!outputDone) {
                if (System.nanoTime() > deadline) throw IOException("decoding took too long")
                if (!inputDone) {
                    val index = codec.dequeueInputBuffer(CODEC_TIMEOUT_US)
                    if (index >= 0) {
                        val buffer = checkNotNull(codec.getInputBuffer(index))
                        val size = extractor.readSampleData(buffer, 0)
                        if (size < 0) {
                            codec.queueInputBuffer(index, 0, 0, 0, MediaCodec.BUFFER_FLAG_END_OF_STREAM)
                            inputDone = true
                        } else {
                            codec.queueInputBuffer(index, 0, size, extractor.sampleTime, 0)
                            extractor.advance()
                        }
                    }
                }
                val index = codec.dequeueOutputBuffer(info, CODEC_TIMEOUT_US)
                if (index == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
                    val format = codec.outputFormat
                    sampleRateHz = format.getInteger(MediaFormat.KEY_SAMPLE_RATE)
                    channelCount = format.getInteger(MediaFormat.KEY_CHANNEL_COUNT)
                    if (format.containsKey(MediaFormat.KEY_PCM_ENCODING)) {
                        encoding =
                            format.getInteger(MediaFormat.KEY_PCM_ENCODING)
                    }
                } else if (index >= 0) {
                    val buffer = checkNotNull(codec.getOutputBuffer(index))
                    buffer.position(info.offset)
                    buffer.limit(info.offset + info.size)
                    when (encoding) {
                        AudioFormat.ENCODING_PCM_16BIT -> sink.writePcm16(buffer, channelCount)
                        AudioFormat.ENCODING_PCM_FLOAT -> sink.writeFloat(buffer, channelCount)
                        else -> throw IOException("unsupported PCM encoding $encoding")
                    }
                    codec.releaseOutputBuffer(index, false)
                    if (info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0) outputDone = true
                }
            }
            return sink.finish(sampleRateHz)
        } finally {
            sink.close()
            runCatching { codec.stop() }
            codec.release()
        }
    } finally {
        extractor.release()
    }
}
