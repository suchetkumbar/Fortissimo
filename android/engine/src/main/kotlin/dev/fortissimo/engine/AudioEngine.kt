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
)

enum class AudioApi { Unspecified, OpenSlEs, AAudio }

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
            audioApi = AudioApi.entries.getOrElse(v[4]) { AudioApi.Unspecified },
            exclusive = v[5] == 0,
            lowLatency = v[6] == LOW_LATENCY,
        )
    }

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
}
