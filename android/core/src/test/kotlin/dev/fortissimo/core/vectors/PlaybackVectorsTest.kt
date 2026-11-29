package dev.fortissimo.core.vectors

import dev.fortissimo.core.playback.CorrectionDecision
import dev.fortissimo.core.playback.CorrectionState
import dev.fortissimo.core.playback.QueueTrack
import dev.fortissimo.core.playback.TransportAction
import dev.fortissimo.core.playback.TransportResult
import dev.fortissimo.core.playback.advanceAtTrackEnd
import dev.fortissimo.core.playback.applyTransport
import dev.fortissimo.core.playback.correctionStep
import dev.fortissimo.core.playback.leadPolicyMs
import dev.fortissimo.core.playback.positionAt
import dev.fortissimo.core.protocol.TimelineEpoch
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.double
import kotlinx.serialization.json.jsonPrimitive
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs

class PlaybackVectorsTest {
    private fun JsonElement.isNull() = this is JsonNull

    private fun JsonElement.optNum(key: String): Double? = obj[key]?.takeUnless { it.isNull() }?.jsonPrimitive?.double

    private fun epoch(e: JsonElement): TimelineEpoch =
        when (e.str("state")) {
            "playing" -> {
                TimelineEpoch.Playing(
                    e.num("epochId").toLong(),
                    e.str("trackId"),
                    e.num("anchorServerMs"),
                    e.num("anchorPositionSec"),
                )
            }

            else -> {
                TimelineEpoch.Paused(
                    e.num("epochId").toLong(),
                    e.str("trackId"),
                    e.num("atServerMs"),
                    e.num("positionSec"),
                )
            }
        }

    private fun action(a: JsonElement): TransportAction =
        when (a.str("kind")) {
            "play" -> TransportAction.Play(a.obj["trackId"]?.jsonPrimitive?.content, a.optNum("positionSec"))
            "pause" -> TransportAction.Pause
            "seek" -> TransportAction.Seek(a.num("positionSec"))
            else -> TransportAction.Skip
        }

    private fun assertEpoch(
        expected: JsonElement,
        actual: TimelineEpoch,
        label: String,
    ) {
        assertEquals(epoch(expected).javaClass, actual.javaClass, label)
        val e = epoch(expected)
        assertEquals(e.epochId, actual.epochId, label)
        assertEquals(e.trackId, actual.trackId, label)
        when (e) {
            is TimelineEpoch.Playing -> {
                val a = actual as TimelineEpoch.Playing
                assertClose(e.anchorServerMs, a.anchorServerMs, 1e-3, "$label anchor")
                assertClose(e.anchorPositionSec, a.anchorPositionSec, 1e-9, "$label position")
            }

            is TimelineEpoch.Paused -> {
                val a = actual as TimelineEpoch.Paused
                assertClose(e.atServerMs, a.atServerMs, 1e-3, "$label at")
                assertClose(e.positionSec, a.positionSec, 1e-9, "$label position")
            }
        }
    }

    @Test
    fun `timeline transport matches TS`() {
        val v = Vectors.load("timeline.json")
        val queue = v.getValue("queue").arr.map { QueueTrack(it.str("trackId"), it.num("durationSec")) }
        v.getValue("sequences").arr.forEachIndexed { si, sequence ->
            var current: TimelineEpoch? = null
            sequence.obj.getValue("steps").arr.forEachIndexed { i, step ->
                val label = "sequence $si step $i"
                val now = step.num("nowServerMs")
                val actionJson = step.obj.getValue("action")
                val result = step.obj.getValue("result")
                if (actionJson.isNull()) {
                    val next = advanceAtTrackEnd(current, queue, now)
                    if (result.isNull()) {
                        assertEquals(null, next, label)
                    } else {
                        assertEpoch(result, checkNotNull(next) { label }, label)
                        current = next
                    }
                } else {
                    val got = applyTransport(current, action(actionJson), now, step.num("leadMs"), queue)
                    if (result.obj
                            .getValue("ok")
                            .jsonPrimitive.boolean
                    ) {
                        assertIs<TransportResult.Ok>(got, label)
                        assertEpoch(result.obj.getValue("epoch"), got.epoch, label)
                        current = got.epoch
                    } else {
                        assertEquals(TransportResult.Rejected(result.str("reason")), got, label)
                    }
                }
                val position = step.optNum("positionNow")
                if (position !=
                    null
                ) {
                    assertClose(position, positionAt(checkNotNull(current), now), 1e-6, "$label positionAt")
                }
            }
        }
        for (c in v.getValue("leads").arr) {
            val rtts =
                c.obj
                    .getValue("rttsMs")
                    .arr
                    .map { it.jsonPrimitive.double }
            val corrections =
                c.obj
                    .getValue("correctionsMs")
                    .arr
                    .map { it.jsonPrimitive.double }
            assertEquals(c.num("leadMs"), leadPolicyMs(rtts, corrections))
        }
    }

    @Test
    fun `correction controller matches TS`() {
        val v = Vectors.load("correction.json")
        v.getValue("runs").arr.forEachIndexed { ri, run ->
            var state = CorrectionState()
            run.obj.getValue("steps").arr.forEachIndexed { i, step ->
                val label = "run $ri step $i"
                val out = correctionStep(state, step.optNum("measuredSec") ?: Double.NaN, step.num("nowSec"))
                val d = step.obj.getValue("decision")
                assertClose(d.num("rate"), out.decision.rate, 1e-12, "$label rate")
                if (d.str("kind") == "reseek") {
                    assertIs<CorrectionDecision.Reseek>(out.decision, label)
                    assertClose(d.num("byPositionSec"), out.decision.byPositionSec, 1e-12, label)
                } else {
                    assertIs<CorrectionDecision.Rate>(out.decision, label)
                }
                val s = step.obj.getValue("state")
                assertClose(s.num("integralSec2"), out.state.integralSec2, 1e-12, "$label integral")
                assertEquals(s.optNum("lastReseekSec"), out.state.lastReseekSec, label)
                state = out.state
            }
        }
    }
}
