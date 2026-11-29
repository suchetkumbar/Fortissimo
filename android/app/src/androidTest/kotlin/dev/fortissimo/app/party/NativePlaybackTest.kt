package dev.fortissimo.app.party

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import dev.fortissimo.core.playback.PlaybackController
import dev.fortissimo.core.playback.PlaybackDeps
import dev.fortissimo.core.protocol.TimelineEpoch
import dev.fortissimo.core.time.LinearMap
import dev.fortissimo.engine.AudioEngine
import org.junit.After
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import kotlin.math.abs
import kotlin.math.sin

/** The real engine path on a device/emulator: Oboe stream, AAudio timestamps, mapped PCM, controller. */
@RunWith(AndroidJUnit4::class)
class NativePlaybackTest {
    private val dir =
        File(InstrumentationRegistry.getInstrumentation().targetContext.cacheDir, "playback-test").apply { mkdirs() }
    private val engine = AudioEngine()

    @After
    fun cleanUp() {
        engine.stop()
        engine.close()
        dir.deleteRecursively()
    }

    @Test
    fun playsAMappedTrackOnTheSharedTimelineWithSaneTimestamps() {
        assumeTrue("no audio output on this device", engine.start())
        val rate = 48_000
        val sink = PcmSink(File(dir, "track.pcm"), 8 * rate)
        val tone = FloatArray(10 * rate) { (0.2 * sin(2 * Math.PI * 440 * it / rate)).toFloat() }
        sink.writeChannels(listOf(tone, tone))
        val decoded = sink.finish(rate)

        val output = OboePlaybackEngine(engine)
        val perfNow = { System.nanoTime() / 1e6 }
        // the device is its own server clock: S = P + 1.8e12
        val sync = LinearMap(0.0, 1.8e12, 1.0)
        val controller =
            PlaybackController(
                output,
                PlaybackDeps(perfNow, { sync }, { 0.0 }, { id -> output.register(id, decoded, 0.0) }),
            )

        val start = System.nanoTime()
        val frames0 = engine.framesWritten()
        while (System.nanoTime() - start < 1_000_000_000L) {
            controller.tick()
            Thread.sleep(50)
        }
        assertTrue("the stream renders", engine.framesWritten() - frames0 > rate / 2)
        assertNotNull("AAudio timestamps arrive", output.presentationSample())

        controller.setEpoch(TimelineEpoch.Playing(1, "t", sync.apply(perfNow()) + 600, 0.0))
        val until = System.nanoTime() + 3_000_000_000L
        while (System.nanoTime() < until) {
            controller.tick()
            Thread.sleep(250)
        }
        val error = controller.positionErrorMs
        assertNotNull("playing and measuring", error)
        assertTrue("position error $error ms is within what timestamps allow", abs(checkNotNull(error)) < 5)
        controller.stop()
        Thread.sleep(200)
        output.releaseAll()
    }
}
