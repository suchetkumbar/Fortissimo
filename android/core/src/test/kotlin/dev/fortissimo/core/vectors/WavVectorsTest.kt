package dev.fortissimo.core.vectors

import dev.fortissimo.core.audio.WavFormat
import dev.fortissimo.core.audio.WavFormatException
import dev.fortissimo.core.audio.decodeWav
import kotlinx.serialization.json.double
import kotlinx.serialization.json.jsonPrimitive
import java.util.Base64
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith

class WavVectorsTest {
    private val v = Vectors.load("wav.json")

    @Test
    fun `decodes every layout like TS`() {
        for (c in v.getValue("cases").arr) {
            val label = c.str("label")
            val wav = decodeWav(Base64.getDecoder().decode(c.str("base64")))
            assertEquals(c.num("sampleRateHz").toInt(), wav.sampleRateHz, label)
            val expectedFormat =
                when (c.str("format")) {
                    "pcm16" -> WavFormat.Pcm16
                    "pcm24" -> WavFormat.Pcm24
                    else -> WavFormat.Float32
                }
            assertEquals(expectedFormat, wav.format, label)
            val channels = c.obj.getValue("channels").arr
            assertEquals(channels.size, wav.channels.size, label)
            channels.forEachIndexed { ch, samples ->
                val expected = samples.arr.map { it.jsonPrimitive.double }
                assertEquals(expected.size, wav.channels[ch].size, label)
                // Float32 in both; TS widens to double for JSON, so compare as floats.
                expected.forEachIndexed { i, e -> assertEquals(e.toFloat(), wav.channels[ch][i], "$label[$ch][$i]") }
            }
        }
    }

    @Test
    fun `rejects what TS rejects`() {
        for (c in v.getValue("invalid").arr) {
            assertFailsWith<WavFormatException>(
                c.str("label"),
            ) { decodeWav(Base64.getDecoder().decode(c.str("base64"))) }
        }
    }
}
