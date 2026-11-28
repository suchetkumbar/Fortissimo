package dev.fortissimo.engine

/** Facts about the open output stream (zeros while stopped). */
data class StreamInfo(
    val sampleRateHz: Int,
    val framesPerBurst: Int,
    val bufferCapacityFrames: Int,
    val channelCount: Int,
    val audioApi: AudioApi,
    val exclusive: Boolean,
    val lowLatency: Boolean,
    /** AudioDeviceInfo id of the output in use (0 = unknown). */
    val deviceId: Int,
)

enum class AudioApi { Unspecified, OpenSlEs, AAudio }

/** One AAudio output timestamp on CLOCK_MONOTONIC (the clock behind System.nanoTime). */
data class OutputTimestamp(
    val framePosition: Long,
    val presentedNanos: Long,
    val nowNanos: Long,
)

/**
 * The native audio engine (C++ on Oboe). Construct off the UI's hot path; call [close] when done.
 * Thread-safe: the native side hands values to the audio thread through atomics.
 */
class AudioEngine : AutoCloseable {
    private var handle: Long = NativeBridge.create()

    /** Opens and starts the output stream; false if the device refused (see logcat). */
    fun start(): Boolean = NativeBridge.start(checkedHandle()) == 0

    fun stop() = NativeBridge.stop(checkedHandle())

    /** Test tone level, 0..1; ramps over one audio buffer. */
    fun setToneGain(gain: Float) = NativeBridge.setToneGain(checkedHandle(), gain.coerceIn(0f, 1f))

    fun setToneFrequency(hz: Double) = NativeBridge.setToneFrequency(checkedHandle(), hz)

    fun streamInfo(): StreamInfo {
        val v = NativeBridge.streamInfo(checkedHandle())
        return StreamInfo(
            sampleRateHz = v[0],
            framesPerBurst = v[1],
            bufferCapacityFrames = v[2],
            channelCount = v[3],
            audioApi = audioApiOf(v[4]),
            exclusive = v[5] == 0,
            lowLatency = v[6] == LOW_LATENCY,
            deviceId = v[7],
        )
    }

    /** The stream's latest presentation timestamp, or null while unavailable (e.g. just started). */
    fun outputTimestamp(): OutputTimestamp? {
        val v = NativeBridge.timestamp(checkedHandle())
        return if (v[0] == 1L) OutputTimestamp(v[1], v[2], v[3]) else null
    }

    /** Oboe's output latency estimate in ms, or null if it can't tell. */
    fun latencyMillis(): Double? = NativeBridge.latencyMillis(checkedHandle()).takeIf { it >= 0 }

    override fun close() {
        if (handle != 0L) {
            NativeBridge.destroy(handle)
            handle = 0L
        }
    }

    private fun checkedHandle(): Long {
        check(handle != 0L) { "AudioEngine is closed" }
        return handle
    }

    private companion object {
        /** oboe::PerformanceMode::LowLatency */
        const val LOW_LATENCY = 12
    }
}

/** What a short microphone stream reported; no audio is kept. */
data class MicProbeResult(
    /** True if the input stream opened and started. */
    val ok: Boolean,
    val oboeResult: Int,
    val preset: InputPreset,
    /** The unprocessed preset was refused and voice recognition used instead. */
    val fellBack: Boolean,
    val sampleRateHz: Int,
    val framesPerBurst: Int,
    val audioApi: AudioApi,
    val exclusive: Boolean,
    val lowLatency: Boolean,
    val deviceId: Int,
    /** Peak absolute sample over the run, 0..1. */
    val peak: Float,
    val framesRead: Long,
    val timestampOk: Boolean,
)

enum class InputPreset { Unprocessed, VoiceRecognition, Other }

object MicProbe {
    /**
     * Listens for [durationMs] with processing off, then releases the mic. Blocks: call it off the
     * main thread. Needs the RECORD_AUDIO permission.
     */
    fun run(durationMs: Int = 600): MicProbeResult {
        val v = NativeBridge.micProbe(durationMs)
        return MicProbeResult(
            ok = v[0] == 0.0,
            oboeResult = v[0].toInt(),
            preset =
                when (v[1].toInt()) {
                    UNPROCESSED -> InputPreset.Unprocessed
                    VOICE_RECOGNITION -> InputPreset.VoiceRecognition
                    else -> InputPreset.Other
                },
            fellBack = v[2] == 1.0,
            sampleRateHz = v[3].toInt(),
            framesPerBurst = v[4].toInt(),
            audioApi = audioApiOf(v[5].toInt()),
            exclusive = v[6] == 0.0,
            lowLatency = v[7].toInt() == 12,
            deviceId = v[8].toInt(),
            peak = v[9].toFloat(),
            framesRead = v[10].toLong(),
            timestampOk = v[11] == 1.0,
        )
    }

    /** oboe::InputPreset values */
    private const val UNPROCESSED = 9
    private const val VOICE_RECOGNITION = 6
}

private fun audioApiOf(value: Int) = AudioApi.entries.getOrElse(value) { AudioApi.Unspecified }

internal object NativeBridge {
    init {
        System.loadLibrary("fortissimo_engine")
    }

    external fun create(): Long

    external fun destroy(handle: Long)

    external fun start(handle: Long): Int

    external fun stop(handle: Long)

    external fun setToneGain(
        handle: Long,
        gain: Float,
    )

    external fun setToneFrequency(
        handle: Long,
        hz: Double,
    )

    external fun streamInfo(handle: Long): IntArray

    external fun timestamp(handle: Long): LongArray

    external fun latencyMillis(handle: Long): Double

    external fun micProbe(durationMs: Int): DoubleArray
}
