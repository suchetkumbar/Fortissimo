package dev.fortissimo.core.vectors

import dev.fortissimo.core.playback.PlaybackMaps
import dev.fortissimo.core.playback.PresentationMapEstimator
import dev.fortissimo.core.playback.PresentationMode
import dev.fortissimo.core.playback.PresentationOptions
import dev.fortissimo.core.playback.PresentationSample
import dev.fortissimo.core.playback.audioSecForServerMs
import dev.fortissimo.core.playback.heardAtServerMs
import dev.fortissimo.core.playback.planStart
import dev.fortissimo.core.playback.positionErrorSec
import dev.fortissimo.core.protocol.TimelineEpoch
import dev.fortissimo.core.time.LinearMap
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.jsonPrimitive
import kotlin.math.abs
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull

class SchedulingVectorsTest {
    private fun map(e: JsonElement) = LinearMap(e.num("inRef"), e.num("outRef"), e.num("rate"))

    @Test
    fun `presentation map estimator matches TS`() {
        val v = Vectors.load("presentation.json")
        v.getValue("runs").arr.forEachIndexed { ri, run ->
            val config = run.obj.getValue("config")
            val mode = if (config.str("mode") == "paired") PresentationMode.Paired else PresentationMode.Timestamps
            val estimator =
                PresentationMapEstimator(PresentationOptions(mode = mode, latencyMs = config.num("latencyMs")))
            run.obj.getValue("steps").arr.forEachIndexed { i, step ->
                val label = "run $ri step $i"
                val audioSec = step.num("audioSec")
                val perfMs = step.num("perfMs")
                estimator.add(PresentationSample(audioSec, perfMs))
                if (i % 9 == 0) estimator.add(PresentationSample(audioSec, perfMs + 1))
                val expected = step.obj.getValue("map")
                val actual = estimator.map()
                if (expected is JsonNull) {
                    assertNull(actual, label)
                } else {
                    assertNotNull(actual, label)
                    val e = map(expected)
                    // compare predictions near "now", where the controller uses them
                    assertClose(e.apply(audioSec), actual.apply(audioSec), 1e-6, "$label prediction")
                    assertClose(e.rate, actual.rate, 1e-9, "$label rate")
                }
            }
        }
    }

    @Test
    fun `scheduling rule matches TS`() {
        val v = Vectors.load("schedule.json")
        v.getValue("cases").arr.forEachIndexed { i, c ->
            val label = "case $i"
            val m = c.obj.getValue("maps")
            val maps = PlaybackMaps(map(m.obj.getValue("sync")), map(m.obj.getValue("present")), m.num("correctionMs"))
            val e = c.obj.getValue("epoch")
            val epoch =
                TimelineEpoch.Playing(
                    e.num("epochId").toLong(),
                    e.str("trackId"),
                    e.num("anchorServerMs"),
                    e.num("anchorPositionSec"),
                )
            val now = c.num("nowAudioSec")
            assertClose(c.num("heardAtServerMs"), heardAtServerMs(maps, now), 1e-3, "$label heard")
            assertClose(
                c.num("audioSecForAnchor"),
                audioSecForServerMs(maps, epoch.anchorServerMs),
                1e-6,
                "$label audio",
            )
            val plan = planStart(epoch, maps, now, c.num("guardSec"), c.num("durationSec"))
            val expected = c.obj.getValue("plan")
            if (expected is JsonNull) {
                assertNull(plan, label)
            } else {
                assertNotNull(plan, label)
                assertEquals(
                    expected.obj
                        .getValue("late")
                        .jsonPrimitive.boolean,
                    plan.late,
                    label,
                )
                assertClose(expected.num("atAudioSec"), plan.atAudioSec, 1e-6, "$label at")
                assertClose(expected.num("positionSec"), plan.positionSec, 1e-6, "$label position")
            }
            val err = positionErrorSec(epoch, maps, now, c.num("renderedPositionSec"))
            check(abs(err - c.num("positionErrorSec")) < 1e-6) { "$label error $err vs ${c.num("positionErrorSec")}" }
        }
    }
}
