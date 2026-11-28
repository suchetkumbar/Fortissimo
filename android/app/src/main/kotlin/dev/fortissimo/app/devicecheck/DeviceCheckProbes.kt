package dev.fortissimo.app.devicecheck

import android.content.Context
import android.content.pm.PackageManager
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.media.audiofx.AcousticEchoCanceler
import android.media.audiofx.AutomaticGainControl
import android.media.audiofx.NoiseSuppressor
import android.os.Build
import dev.fortissimo.core.audio.OutputTimestampAssessment
import dev.fortissimo.core.audio.OutputTimestampSample
import dev.fortissimo.core.audio.assessOutputTimestamps
import dev.fortissimo.engine.AudioEngine
import dev.fortissimo.engine.MicProbe
import dev.fortissimo.engine.MicProbeResult
import dev.fortissimo.engine.StreamInfo

/** The phone and what Android says about its audio, without opening any stream. */
data class EnvironmentFacts(
    val manufacturer: String,
    val model: String,
    val androidRelease: String,
    val sdkInt: Int,
    /** FEATURE_AUDIO_LOW_LATENCY: the maker claims ≤ 45 ms round trip. */
    val lowLatencyFeature: Boolean,
    /** FEATURE_AUDIO_PRO: ≤ 20 ms round trip. */
    val proAudioFeature: Boolean,
    val nativeSampleRateHz: Int?,
    val nativeFramesPerBuffer: Int?,
    val unprocessedSourceSupported: Boolean?,
)

data class OutputCheck(
    val stream: StreamInfo,
    val route: String,
    val latencyMs: Double?,
    val timestamps: OutputTimestampAssessment,
    val timestampSamples: Int,
)

data class MicCheck(
    val probe: MicProbeResult,
    val route: String,
    val echoCancelerAvailable: Boolean,
    val noiseSuppressorAvailable: Boolean,
    val gainControlAvailable: Boolean,
)

/** Everything the device check measures, behind an interface so the screen can be tested with fakes. */
interface DeviceCheckProbes {
    fun environment(): EnvironmentFacts

    /** Opens a silent output stream for about a second. Blocking: call off the main thread. */
    fun output(): OutputCheck

    /** Listens briefly with processing off. Blocking; needs RECORD_AUDIO. */
    fun mic(): MicCheck
}

class AndroidDeviceCheckProbes(
    private val context: Context,
) : DeviceCheckProbes {
    private val audio = context.getSystemService(AudioManager::class.java)

    override fun environment(): EnvironmentFacts =
        EnvironmentFacts(
            manufacturer = Build.MANUFACTURER,
            model = Build.MODEL,
            androidRelease = Build.VERSION.RELEASE,
            sdkInt = Build.VERSION.SDK_INT,
            lowLatencyFeature = context.packageManager.hasSystemFeature(PackageManager.FEATURE_AUDIO_LOW_LATENCY),
            proAudioFeature = context.packageManager.hasSystemFeature(PackageManager.FEATURE_AUDIO_PRO),
            nativeSampleRateHz = audio.getProperty(AudioManager.PROPERTY_OUTPUT_SAMPLE_RATE)?.toIntOrNull(),
            nativeFramesPerBuffer = audio.getProperty(AudioManager.PROPERTY_OUTPUT_FRAMES_PER_BUFFER)?.toIntOrNull(),
            unprocessedSourceSupported =
                audio.getProperty(AudioManager.PROPERTY_SUPPORT_AUDIO_SOURCE_UNPROCESSED)?.toBooleanStrictOrNull(),
        )

    override fun output(): OutputCheck =
        AudioEngine().use { engine ->
            engine.setToneGain(0f) // silence: only the clock is measured
            check(engine.start()) { "the output stream couldn't start" }
            Thread.sleep(SETTLE_MS)
            val info = engine.streamInfo()
            val raw =
                List(TIMESTAMP_SAMPLES) {
                    Thread.sleep(SAMPLE_INTERVAL_MS)
                    engine.outputTimestamp()
                }.filterNotNull()
            val samples =
                raw.map {
                    OutputTimestampSample.fromFrames(
                        it.framePosition,
                        info.sampleRateHz,
                        it.presentedNanos,
                        it.nowNanos,
                    )
                }
            val latency = engine.latencyMillis()
            engine.stop()
            OutputCheck(
                stream = info,
                route = describeDevice(info.deviceId, AudioManager.GET_DEVICES_OUTPUTS),
                latencyMs = latency,
                timestamps = assessOutputTimestamps(samples.ifEmpty { null }),
                timestampSamples = samples.size,
            )
        }

    override fun mic(): MicCheck {
        val probe = MicProbe.run()
        return MicCheck(
            probe = probe,
            route = describeDevice(probe.deviceId, AudioManager.GET_DEVICES_INPUTS),
            echoCancelerAvailable = AcousticEchoCanceler.isAvailable(),
            noiseSuppressorAvailable = NoiseSuppressor.isAvailable(),
            gainControlAvailable = AutomaticGainControl.isAvailable(),
        )
    }

    private fun describeDevice(
        deviceId: Int,
        flags: Int,
    ): String {
        val device = audio.getDevices(flags).firstOrNull { it.id == deviceId } ?: return "unknown"
        return "${deviceTypeName(device.type)} (${device.productName})"
    }

    private companion object {
        const val SETTLE_MS = 300L
        const val SAMPLE_INTERVAL_MS = 50L
        const val TIMESTAMP_SAMPLES = 16
    }
}

fun deviceTypeName(type: Int): String =
    when (type) {
        AudioDeviceInfo.TYPE_BUILTIN_SPEAKER -> "Phone speaker"
        AudioDeviceInfo.TYPE_BUILTIN_EARPIECE -> "Earpiece"
        AudioDeviceInfo.TYPE_BUILTIN_MIC -> "Built-in microphone"
        AudioDeviceInfo.TYPE_WIRED_HEADPHONES, AudioDeviceInfo.TYPE_WIRED_HEADSET -> "Wired headphones"
        AudioDeviceInfo.TYPE_BLUETOOTH_A2DP -> "Bluetooth (A2DP)"
        AudioDeviceInfo.TYPE_BLUETOOTH_SCO -> "Bluetooth (call audio)"
        AudioDeviceInfo.TYPE_BLE_HEADSET, AudioDeviceInfo.TYPE_BLE_SPEAKER -> "Bluetooth LE"
        AudioDeviceInfo.TYPE_USB_DEVICE, AudioDeviceInfo.TYPE_USB_HEADSET -> "USB audio"
        AudioDeviceInfo.TYPE_HDMI -> "HDMI"
        else -> "Other (type $type)"
    }
