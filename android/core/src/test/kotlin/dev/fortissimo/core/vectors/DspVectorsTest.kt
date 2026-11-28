package dev.fortissimo.core.vectors

import dev.fortissimo.core.dsp.alignByCorrelation
import dev.fortissimo.core.dsp.checkDecodeAlignment
import dev.fortissimo.core.dsp.crossCorrelate
import dev.fortissimo.core.dsp.fft
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.double
import kotlinx.serialization.json.jsonPrimitive
import kotlin.test.Test

class DspVectorsTest {
    private val v = Vectors.load("dsp.json")

    private fun JsonElement.doubles(key: String) = obj.getValue(key).arr.map { it.jsonPrimitive.double }

    private fun JsonElement.floats(key: String) = doubles(key).map { it.toFloat() }.toFloatArray()

    @Test
    fun `fft matches TS`() {
        for (c in v.getValue("ffts").arr) {
            val re = c.doubles("re").toDoubleArray()
            val im = c.doubles("im").toDoubleArray()
            fft(re, im)
            c.doubles("outRe").forEachIndexed { i, e -> assertClose(e, re[i], 1e-9, "re[$i]") }
            c.doubles("outIm").forEachIndexed { i, e -> assertClose(e, im[i], 1e-9, "im[$i]") }
        }
    }

    @Test
    fun `cross-correlation matches TS`() {
        for (c in v.getValue("correlations").arr) {
            val r = crossCorrelate(c.floats("signal"), c.floats("template"))
            c.doubles("r").forEachIndexed { i, e -> assertClose(e, r[i], 1e-9, "r[$i]") }
        }
    }

    @Test
    fun `alignment matches TS`() {
        for (c in v.getValue("alignments").arr) {
            val result = alignByCorrelation(c.floats("signal"), c.floats("excerpt"), c.num("expected"), c.num("radius"))
            val expected = c.obj.getValue("result")
            assertClose(expected.num("offsetSamples"), result.offsetSamples, 1e-6, "offset")
            assertClose(expected.num("confidence"), result.confidence, 1e-9, "confidence")
        }
    }

    @Test
    fun `decode alignment matches TS`() {
        for (c in v.getValue("decodeAlignments").arr) {
            val result =
                checkDecodeAlignment(
                    c.floats("decoded"),
                    c.floats("excerpt"),
                    c.num("sampleRateHz"),
                    c.num("excerptOffsetSec"),
                    c.num("searchRadiusSec"),
                )
            val expected = c.obj.getValue("result")
            kotlin.test.assertEquals(
                expected.obj
                    .getValue("ok")
                    .jsonPrimitive.boolean,
                result.ok,
            )
            assertClose(expected.num("decodeOffsetSec"), result.decodeOffsetSec, 1e-9, "offset")
            assertClose(expected.num("confidence"), result.confidence, 1e-9, "confidence")
        }
    }
}
