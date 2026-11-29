package dev.fortissimo.core.playback

import dev.fortissimo.core.protocol.TimelineEpoch
import dev.fortissimo.core.time.LinearMap
import kotlin.math.abs
import kotlin.math.max
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** Mirrors packages/web/src/audio/player.test.ts, over a fake native engine. */
class PlaybackControllerTest {
    private val latencyMs = 15.0
    private val serverBase = 1.8e12

    private data class Track(
        override val trackId: String,
        override val durationSec: Double,
        override val decodeOffsetSec: Double,
    ) : PlayableTrack

    /** Audio time runs (1 + drift) faster than true time = performance time; heard after latency. */
    private inner class FakeEngine(
        val driftPpm: Double,
    ) : PlaybackEngine {
        var trueMs = 0.0
        override var generation = 0
        val starts = mutableListOf<Triple<Double, Double, Boolean>>()
        val rates = mutableListOf<Pair<Double, Double>>()
        val stops = mutableListOf<Double>()
        var accept = true

        override fun nowAudioSec() = trueMs / 1000 * (1 + driftPpm * 1e-6)

        fun perfAtAudio(audioSec: Double) = audioSec / (1 + driftPpm * 1e-6) * 1000

        override fun presentationSample(): PresentationSample? {
            val a = max(0.0, nowAudioSec() - 0.02)
            return if (a <= 0) null else PresentationSample(a, perfAtAudio(a) + latencyMs)
        }

        override fun start(
            track: PlayableTrack,
            atAudioSec: Double,
            positionSec: Double,
            rate: Double,
            crossfade: Boolean,
        ): Boolean {
            if (accept) starts += Triple(atAudioSec, positionSec + track.decodeOffsetSec, crossfade)
            return accept
        }

        override fun setRate(
            atAudioSec: Double,
            rate: Double,
        ): Boolean {
            rates += atAudioSec to rate
            return true
        }

        override fun stop(
            atAudioSec: Double,
            fadeSec: Double,
        ): Boolean {
            stops += atAudioSec
            return true
        }
    }

    private inner class Setup(
        driftPpm: Double = 0.0,
        var ready: Boolean = true,
    ) {
        val engine = FakeEngine(driftPpm)
        val controller =
            PlaybackController(
                engine,
                PlaybackDeps(
                    perfNowMs = { engine.trueMs },
                    syncMap = { LinearMap(0.0, serverBase, 1.0) },
                    correctionMs = { 0.0 },
                    track = { if (ready) Track(it, 600.0, 0.025) else null },
                ),
            )

        fun run(untilMs: Double) {
            while (engine.trueMs < untilMs) {
                engine.trueMs += 250
                controller.tick()
            }
        }

        fun heardAt(audioSec: Double) = serverBase + engine.perfAtAudio(audioSec) + latencyMs
    }

    private fun playing(
        anchorServerMs: Double,
        position: Double = 0.0,
        epochId: Long = 1,
    ) = TimelineEpoch.Playing(epochId, "a".repeat(64), anchorServerMs, position)

    @Test
    fun `starts so that the anchor frame is heard exactly at the anchor time`() {
        val s = Setup()
        s.run(10_000.0)
        s.controller.setEpoch(playing(serverBase + 12_000, 5.0))
        val (at, offset, crossfade) = s.engine.starts.single()
        assertTrue(abs(s.heardAt(at) - (serverBase + 12_000)) < 0.01, "heard at ${s.heardAt(at) - serverBase}")
        assertEquals(5.025, offset, 1e-9)
        assertEquals(false, crossfade)
    }

    @Test
    fun `joins late part-way into the track`() {
        val s = Setup()
        s.run(20_000.0)
        s.controller.setEpoch(playing(serverBase + 10_000))
        val (at, offset) = s.engine.starts.single()
        assertEquals((s.heardAt(at) - (serverBase + 10_000)) / 1000, offset - 0.025, 1e-3)
        s.run(21_000.0)
        assertTrue(abs(checkNotNull(s.controller.positionErrorMs)) < 0.1)
    }

    @Test
    fun `stops where a pause takes effect`() {
        val s = Setup()
        s.run(5_000.0)
        s.controller.setEpoch(playing(serverBase + 6_000))
        s.run(8_000.0)
        s.controller.setEpoch(TimelineEpoch.Paused(2, "a".repeat(64), serverBase + 9_000, 3.0))
        assertEquals(serverBase + 9_000, s.heardAt(s.engine.stops.single()), 0.01)
        assertEquals(false, s.controller.playing)
    }

    @Test
    fun `trims the rate to follow an audio clock that drifts 80 ppm, staying within 2 ms`() {
        val s = Setup(driftPpm = 80.0)
        s.run(10_000.0)
        s.controller.setEpoch(playing(serverBase + 11_000))
        var worst = 0.0
        while (s.engine.trueMs < 300_000) {
            s.run(s.engine.trueMs + 250)
            if (s.engine.trueMs > 12_000) worst = max(worst, abs(s.controller.positionErrorMs ?: 0.0))
        }
        assertTrue(worst < 2, "worst $worst ms")
        assertTrue((s.controller.rate - 1) * 1e6 < -40, "rate ${s.controller.rate}")
        assertTrue(s.engine.rates.size > 3)
        assertEquals(1, s.engine.starts.size) // no re-seek
    }

    @Test
    fun `waits for a track still being prepared, then joins it`() {
        val s = Setup(ready = false)
        s.run(5_000.0)
        s.controller.setEpoch(playing(serverBase + 6_000))
        s.run(8_000.0)
        assertTrue(s.engine.starts.isEmpty())
        s.ready = true
        s.run(8_250.0)
        assertTrue(
            s.engine.starts
                .single()
                .second > 2,
        )
    }

    @Test
    fun `starts over after the output stream was reopened`() {
        val s = Setup()
        s.run(5_000.0)
        s.controller.setEpoch(playing(serverBase + 6_000))
        s.run(10_000.0)
        assertNotNull(s.controller.positionErrorMs)
        s.engine.generation++
        s.run(10_250.0)
        assertNull(s.controller.positionErrorMs)
        // once the presentation map has samples again, it joins part-way
        s.run(20_000.0)
        assertEquals(2, s.engine.starts.size)
        assertTrue(abs(checkNotNull(s.controller.positionErrorMs)) < 0.1)
    }

    @Test
    fun `crossfades from the old voice when a new epoch replaces it`() {
        val s = Setup()
        s.run(5_000.0)
        s.controller.setEpoch(playing(serverBase + 6_000))
        s.run(8_000.0)
        s.controller.setEpoch(playing(serverBase + 9_000, 100.0, epochId = 2)) // seek
        assertEquals(
            true,
            s.engine.starts
                .last()
                .third,
        )
        assertEquals(
            100.025,
            s.engine.starts
                .last()
                .second,
            1e-6,
        )
        s.controller.setEpoch(playing(serverBase + 9_000, 50.0, epochId = 1)) // stale
        assertEquals(2, s.engine.starts.size)
    }
}
