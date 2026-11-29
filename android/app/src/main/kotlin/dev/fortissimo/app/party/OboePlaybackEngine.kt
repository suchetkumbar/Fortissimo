package dev.fortissimo.app.party

import dev.fortissimo.core.playback.PlayableTrack
import dev.fortissimo.core.playback.PlaybackEngine
import dev.fortissimo.core.playback.PresentationSample
import dev.fortissimo.engine.AudioEngine
import dev.fortissimo.engine.PlayerCommand
import java.io.RandomAccessFile
import java.nio.ByteOrder
import java.nio.MappedByteBuffer
import java.nio.channels.FileChannel
import kotlin.math.roundToLong

/** A decoded track mapped into memory and registered with the native player. */
class MappedTrack(
    override val trackId: String,
    override val durationSec: Double,
    override val decodeOffsetSec: Double,
    val sampleRateHz: Double,
    internal val buffer: MappedByteBuffer,
    internal val source: Long,
) : PlayableTrack

/**
 * [PlaybackEngine] over the native [AudioEngine]: audio time A is the stream's frame counter in
 * seconds (ARCHITECTURE §4.9), presentation pairs come from AAudio timestamps on CLOCK_MONOTONIC
 * (System.nanoTime's clock). Not thread-safe: the party session calls it from its sync thread.
 */
class OboePlaybackEngine(
    private val engine: AudioEngine,
) : PlaybackEngine {
    private val tracks = HashMap<String, MappedTrack>()
    private var outputRateHz = 0.0
    private var rateGeneration = -1

    override val generation: Int get() = engine.generation()

    private fun outputRate(): Double {
        val g = engine.generation()
        if (g != rateGeneration || outputRateHz <= 0) {
            outputRateHz = engine.streamInfo().sampleRateHz.toDouble()
            rateGeneration = g
        }
        return outputRateHz
    }

    override fun nowAudioSec(): Double {
        val rate = outputRate()
        return if (rate > 0) engine.framesWritten() / rate else 0.0
    }

    override fun presentationSample(): PresentationSample? {
        val rate = outputRate()
        val ts = engine.outputTimestamp() ?: return null
        if (rate <= 0 || ts.presentedNanos <= 0) return null
        return PresentationSample(ts.framePosition / rate, ts.presentedNanos / 1e6)
    }

    /** Maps a decoded track file once; later calls return the same registration. */
    fun register(
        trackId: String,
        decoded: DecodedTrackFile,
        decodeOffsetSec: Double,
    ): MappedTrack =
        tracks.getOrPut(trackId) {
            val buffer =
                RandomAccessFile(decoded.pcmFile, "r").use { file ->
                    file.channel.map(FileChannel.MapMode.READ_ONLY, 0, file.length())
                }
            buffer.order(ByteOrder.LITTLE_ENDIAN)
            val source =
                engine.createSource(
                    buffer,
                    decoded.frames,
                    decoded.channelCount,
                    decoded.sampleRateHz.toDouble(),
                )
            MappedTrack(
                trackId,
                decoded.frames / decoded.sampleRateHz.toDouble(),
                decodeOffsetSec,
                decoded.sampleRateHz.toDouble(),
                buffer,
                source,
            )
        }

    override fun start(
        track: PlayableTrack,
        atAudioSec: Double,
        positionSec: Double,
        rate: Double,
        crossfade: Boolean,
    ): Boolean {
        val mapped = track as? MappedTrack ?: return false
        return engine.post(
            PlayerCommand(
                kind = PlayerCommand.Kind.Start,
                atFrame = (atAudioSec * outputRate()).roundToLong(),
                source = mapped.source,
                positionFrames = (positionSec + mapped.decodeOffsetSec) * mapped.sampleRateHz,
                rate = rate,
                crossfade = crossfade,
                generation = engine.generation(),
            ),
        )
    }

    override fun setRate(
        atAudioSec: Double,
        rate: Double,
    ): Boolean =
        engine.post(
            PlayerCommand(
                kind = PlayerCommand.Kind.SetRate,
                atFrame = (atAudioSec * outputRate()).roundToLong(),
                rate = rate,
                generation = engine.generation(),
            ),
        )

    override fun stop(
        atAudioSec: Double,
        fadeSec: Double,
    ): Boolean =
        engine.post(
            PlayerCommand(
                kind = PlayerCommand.Kind.Stop,
                atFrame = (atAudioSec * outputRate()).roundToLong(),
                fadeFrames = (fadeSec * outputRate()).toInt(),
                generation = engine.generation(),
            ),
        )

    /**
     * Unregisters every track. Call only once the player has stopped and its fade has played out:
     * the audio thread may still read a source until then.
     */
    fun releaseAll() {
        for (t in tracks.values) engine.releaseSource(t.source)
        tracks.clear()
    }
}
