package dev.fortissimo.core.vectors

import dev.fortissimo.core.clock.ClockSyncEstimator
import dev.fortissimo.core.clock.DriftSource
import dev.fortissimo.core.clock.EnvelopePoint
import dev.fortissimo.core.clock.NtpSample
import dev.fortissimo.core.clock.PingScheduler
import dev.fortissimo.core.clock.PingSchedulerOptions
import dev.fortissimo.core.clock.lowerEnvelopeSlope
import dev.fortissimo.core.clock.ntpSample
import dev.fortissimo.core.time.LinearMap
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.double
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonPrimitive
import kotlin.math.abs
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertNotNull
import kotlin.test.assertNull

class ClockVectorsTest {
    private fun map(o: JsonObject) = LinearMap(o.num("inRef"), o.num("outRef"), o.num("rate"))

    @Test
    fun `linear maps apply, invert and compose like TS`() {
        val v = Vectors.load("time.json")
        for (c in v.getValue("apply").arr) {
            val m = map(c.obj)
            assertUlps(c.num("y"), m.apply(c.num("x")), 2, "apply")
            assertUlps(c.num("back"), m.inverse().apply(c.num("y")), 2, "inverse")
        }
        for (c in v.getValue("compose").arr) {
            val composed = map(c.obj.getValue("a").obj).then(map(c.obj.getValue("b").obj))
            val expected = c.obj.getValue("composed").obj
            assertEquals(expected.num("inRef"), composed.inRef)
            assertUlps(expected.num("outRef"), composed.outRef, 2, "composed.outRef")
            assertUlps(expected.num("rate"), composed.rate, 2, "composed.rate")
            assertUlps(c.num("y"), composed.apply(c.num("x")), 4, "composed apply")
        }
    }

    @Test
    fun `NTP samples match TS, including the clamped and impossible cases`() {
        for (c in Vectors.load("ntp.json").getValue("cases").arr) {
            val (t1, t2, t3, t4) = listOf("t1", "t2", "t3", "t4").map { c.num(it) }
            if (c.obj["throws"]?.jsonPrimitive?.boolean == true) {
                assertFailsWith<IllegalArgumentException> { ntpSample(t1, t2, t3, t4) }
                continue
            }
            val s = ntpSample(t1, t2, t3, t4)
            val e = c.obj.getValue("expected").obj
            assertUlps(e.num("offsetMs"), s.offsetMs, 2, "offsetMs")
            assertUlps(e.num("rttMs"), s.rttMs, 2, "rttMs")
            assertUlps(e.num("localMs"), s.localMs, 2, "localMs")
            assertEquals(e.num("forwardMs"), s.forwardMs)
            assertEquals(e.num("reverseMs"), s.reverseMs)
        }
    }

    @Test
    fun `ping scheduler traces match TS exactly`() {
        for (trace in Vectors.load("ping-scheduler.json").getValue("cases").arr) {
            val o = trace.obj.getValue("options").obj
            val defaults = PingSchedulerOptions()
            val options =
                PingSchedulerOptions(
                    burstCount = o["burstCount"]?.jsonPrimitive?.int ?: defaults.burstCount,
                    burstIntervalMs = o["burstIntervalMs"]?.jsonPrimitive?.double ?: defaults.burstIntervalMs,
                    steadyIntervalMs = o["steadyIntervalMs"]?.jsonPrimitive?.double ?: defaults.steadyIntervalMs,
                    maxOutstanding = o["maxOutstanding"]?.jsonPrimitive?.int ?: defaults.maxOutstanding,
                    outstandingTimeoutMs =
                        o["outstandingTimeoutMs"]?.jsonPrimitive?.double ?: defaults.outstandingTimeoutMs,
                )
            val rtt = trace.numOrNull("rttMs")
            val until = trace.num("untilMs").toInt()
            val burstAt = trace.numOrNull("burstAtMs")?.toInt()

            val scheduler = PingScheduler(options)
            scheduler.start(0.0)
            val sentAt = mutableListOf<Int>()
            val inFlight = mutableListOf<Pair<Long, Int>>()
            for (t in 0..until) {
                if (t == burstAt) scheduler.burst(t.toDouble())
                for ((seq, arrives) in inFlight.filter { it.second == t }) scheduler.onPong(seq, t.toDouble())
                if (scheduler.isDue(t.toDouble())) {
                    val seq = scheduler.onSent(t.toDouble())
                    sentAt += t
                    if (rtt != null) inFlight += seq to (t + rtt.toInt())
                }
            }
            assertEquals(
                trace.obj
                    .getValue("sentAt")
                    .arr
                    .map { it.jsonPrimitive.int },
                sentAt,
            )
            assertEquals(trace.num("outstandingAtEnd").toInt(), scheduler.outstanding)
            assertEquals(trace.numOrNull("nextDueAtEnd"), scheduler.nextDueMs())
        }
    }

    @Test
    fun `lower envelope slopes match TS`() {
        for (c in Vectors.load("envelope.json").getValue("cases").arr) {
            val points =
                c.obj
                    .getValue("points")
                    .arr
                    .map { EnvelopePoint(it.num("t"), it.num("y")) }
            val expected = c.obj.getValue("slope")
            val actual = lowerEnvelopeSlope(points)
            if (expected is JsonNull) {
                assertNull(actual)
            } else {
                assertNotNull(actual)
                assertClose(expected.jsonPrimitive.double, actual, 1e-12 + 1e-9 * abs(actual), "slope")
            }
        }
    }

    @Test
    fun `clock-sync estimator streams match TS at every checkpoint`() {
        for (stream in Vectors.load("estimator.json").getValue("cases").arr) {
            val name =
                stream.obj
                    .getValue("name")
                    .jsonPrimitive.content
            val samples =
                stream.obj.getValue("samples").arr.map {
                    NtpSample(
                        it.num("offsetMs"),
                        it.num("rttMs"),
                        it.num("localMs"),
                        it.num("forwardMs"),
                        it.num("reverseMs"),
                    )
                }
            val checkpoints =
                stream.obj
                    .getValue("checkpoints")
                    .arr
                    .associateBy { it.num("afterSample").toInt() }
            val estimator = ClockSyncEstimator()
            samples.forEachIndexed { i, sample ->
                estimator.addSample(sample)
                val cp = checkpoints[i] ?: return@forEachIndexed
                val where = "$name after sample $i"
                assertEquals(cp.num("resets").toInt(), estimator.resets, "$where: resets")
                val expected = cp.obj.getValue("estimate")
                val e = estimator.estimate(cp.num("atLocalMs"))
                if (expected is JsonNull) {
                    assertNull(e, where)
                    return@forEachIndexed
                }
                assertNotNull(e, where)
                val x = expected.obj
                assertEquals(x.num("sampleCount").toInt(), e.sampleCount, "$where: sampleCount")
                assertEquals(x.num("usedCount").toInt(), e.usedCount, "$where: usedCount")
                assertEquals(
                    x.getValue("driftSource").jsonPrimitive.content,
                    e.driftSource.wire(),
                    "$where: driftSource",
                )
                assertEquals(x.num("rttFloorMs"), e.rttFloorMs, "$where: rttFloorMs")
                assertClose(x.num("offsetMs"), e.offsetMs, 1e-3, "$where: offsetMs") // 1 µs
                assertClose(x.num("driftPpm"), e.driftPpm, 0.01, "$where: driftPpm")
                assertClose(x.num("offsetUncertaintyMs"), e.offsetUncertaintyMs, 1e-6, "$where: uncertainty")
            }
        }
    }

    private fun DriftSource.wire() = name.replaceFirstChar { it.lowercase() }
}
