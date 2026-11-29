package dev.fortissimo.core.playback

import dev.fortissimo.core.protocol.PresentSource
import dev.fortissimo.core.protocol.TimelineEpoch
import dev.fortissimo.core.time.LinearMap
import kotlin.math.max

/*
 * The Android player's control side: the counterpart of packages/web/src/audio/player.ts over the
 * native engine. It plans starts with planStart, measures the position error each tick and steers
 * with the shared correction controller. Commands take effect at exact output frames, so the
 * rendered position is known exactly from the segments issued here.
 */

/** A prepared track the engine can play. */
interface PlayableTrack {
    val trackId: String
    val durationSec: Double
    val decodeOffsetSec: Double
}

/** The native engine as the controller sees it; audio time A is in seconds of output frames. */
interface PlaybackEngine {
    /** Bumps whenever the output stream was reopened: A restarted and old plans are void. */
    val generation: Int

    fun nowAudioSec(): Double

    /** Latest (A, P) presentation pair from AAudio timestamps, or null while unavailable. */
    fun presentationSample(): PresentationSample?

    fun start(
        track: PlayableTrack,
        atAudioSec: Double,
        positionSec: Double,
        rate: Double,
        crossfade: Boolean,
    ): Boolean

    fun setRate(
        atAudioSec: Double,
        rate: Double,
    ): Boolean

    fun stop(
        atAudioSec: Double,
        fadeSec: Double,
    ): Boolean
}

class PlaybackDeps(
    /** System.nanoTime() / 1e6: the same clock as the sync map's input. */
    val perfNowMs: () -> Double,
    val syncMap: () -> LinearMap?,
    val correctionMs: () -> Double,
    val track: (String) -> PlayableTrack?,
)

private const val GUARD_SEC = 0.1
private const val STOP_FADE_SEC = 0.01
private const val RATE_LEAD_SEC = 0.01

private data class Segment(
    val atAudioSec: Double,
    val positionSec: Double,
    val rate: Double,
)

private class Voice(
    val epoch: TimelineEpoch,
    val segments: MutableList<Segment>,
)

class PlaybackController(
    private val engine: PlaybackEngine,
    private val deps: PlaybackDeps,
) {
    private var presentation = PresentationMapEstimator()
    private var generation = engine.generation
    private var epoch: TimelineEpoch? = null
    private var voice: Voice? = null
    private var correction = CorrectionState()

    var positionErrorMs: Double? = null
        private set

    val rate: Double get() = correction.rate

    val playing: Boolean get() = voice != null

    val presentSource: PresentSource
        get() = if (presentation.map() != null) PresentSource.OutputTimestamp else PresentSource.None

    fun renderedPositionAt(audioSec: Double): Double? {
        val current = voice?.segments?.lastOrNull { it.atAudioSec <= audioSec } ?: return null
        return current.positionSec + (audioSec - current.atAudioSec) * current.rate
    }

    fun setEpoch(next: TimelineEpoch) {
        val current = epoch
        if (current != null && next.epochId <= current.epochId) return
        epoch = next
        apply()
    }

    /** Call every ~250 ms. */
    fun tick() {
        if (engine.generation != generation) {
            // the stream was reopened (route change): A restarted, so maps and plans start over
            generation = engine.generation
            presentation = PresentationMapEstimator()
            voice = null
            positionErrorMs = null
        }
        engine.presentationSample()?.let { presentation.add(it) }
        val v = voice
        val e = epoch
        if (v == null || v.epoch !== e) {
            apply()
            return
        }
        val maps = maps() ?: return
        if (e !is TimelineEpoch.Playing) return
        val now = engine.nowAudioSec()
        val rendered = renderedPositionAt(now) ?: return
        val errorSec = positionErrorSec(e, maps, now, rendered)
        positionErrorMs = errorSec * 1000
        val out = correctionStep(correction, errorSec, deps.perfNowMs() / 1000)
        correction = out.state
        when (val d = out.decision) {
            is CorrectionDecision.Reseek -> reseek(d.byPositionSec, d.rate)
            is CorrectionDecision.Rate -> if (d.rate != v.segments.last().rate) setRate(d.rate)
        }
    }

    fun stop() {
        epoch = null
        if (voice != null) engine.stop(engine.nowAudioSec() + GUARD_SEC / 2, STOP_FADE_SEC)
        voice = null
        positionErrorMs = null
    }

    private fun maps(): PlaybackMaps? {
        val sync = deps.syncMap() ?: return null
        val present = presentation.map() ?: return null
        return PlaybackMaps(sync, present, deps.correctionMs())
    }

    private fun apply() {
        val e = epoch ?: return
        val maps = maps() ?: return
        val old = voice
        if (old != null && old.epoch === e) return
        val now = engine.nowAudioSec()
        val effectiveMs =
            when (e) {
                is TimelineEpoch.Playing -> e.anchorServerMs
                is TimelineEpoch.Paused -> e.atServerMs
            }
        val switchAt = max(now + GUARD_SEC / 2, audioSecForServerMs(maps, effectiveMs))
        voice = null
        positionErrorMs = null
        if (e !is TimelineEpoch.Playing) {
            if (old != null) engine.stop(switchAt, STOP_FADE_SEC)
            return
        }
        val track = deps.track(e.trackId)
        if (track == null) {
            if (old != null) engine.stop(switchAt, STOP_FADE_SEC)
            return
        }
        val plan = planStart(e, maps, now, GUARD_SEC, track.durationSec)
        if (plan == null) {
            if (old != null) engine.stop(switchAt, STOP_FADE_SEC)
            return
        }
        val at = max(plan.atAudioSec, if (old == null) 0.0 else switchAt)
        val position = plan.positionSec + (at - plan.atAudioSec)
        correction = CorrectionState(integralSec2 = correction.integralSec2)
        // a start replaces the engine's current voice at `at` (crossfaded if one is playing)
        if (engine.start(track, at, position, correction.rate, crossfade = old != null)) {
            voice = Voice(e, mutableListOf(Segment(at, position, correction.rate)))
        }
    }

    private fun setRate(newRate: Double) {
        val v = voice ?: return
        val at = engine.nowAudioSec() + RATE_LEAD_SEC
        val position = renderedPositionAt(at) ?: return
        if (engine.setRate(at, newRate)) v.segments += Segment(at, position, newRate)
    }

    private fun reseek(
        byPositionSec: Double,
        newRate: Double,
    ) {
        val v = voice ?: return
        val track = deps.track(v.epoch.trackId) ?: return
        val at = engine.nowAudioSec() + GUARD_SEC / 2
        val position = (renderedPositionAt(at) ?: return) + byPositionSec
        if (engine.start(track, at, position, newRate, crossfade = true)) {
            voice = Voice(v.epoch, mutableListOf(Segment(at, position, newRate)))
        }
    }
}
