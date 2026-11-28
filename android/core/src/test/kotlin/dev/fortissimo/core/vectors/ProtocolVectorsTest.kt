package dev.fortissimo.core.vectors

import dev.fortissimo.core.protocol.MAX_FRAME_CHARS
import dev.fortissimo.core.protocol.ParseResult
import dev.fortissimo.core.protocol.encode
import dev.fortissimo.core.protocol.parseClientMessage
import dev.fortissimo.core.protocol.parseServerMessage
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonPrimitive
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs

class ProtocolVectorsTest {
    private val vectors = Vectors.load("protocol.json")

    @Test
    fun `frame cap matches`() {
        assertEquals(vectors.num("maxFrameChars").toInt(), MAX_FRAME_CHARS)
    }

    @Test
    fun `every valid server message parses and re-encodes to the same JSON`() {
        for (example in vectors.getValue("serverValid").arr) {
            val parsed = parseServerMessage(example.toString())
            val ok = assertIs<ParseResult.Ok<*>>(parsed, "rejected: $example → $parsed")
            val reEncoded = Json.parseToJsonElement(encode(ok.message as dev.fortissimo.core.protocol.ServerMessage))
            assertJsonEquivalent(example, reEncoded)
        }
    }

    @Test
    fun `every valid client message parses and re-encodes to the same JSON`() {
        for (example in vectors.getValue("clientValid").arr) {
            val parsed = parseClientMessage(example.toString())
            val ok = assertIs<ParseResult.Ok<*>>(parsed, "rejected: $example → $parsed")
            val reEncoded = Json.parseToJsonElement(encode(ok.message as dev.fortissimo.core.protocol.ClientMessage))
            assertJsonEquivalent(example, reEncoded)
        }
    }

    @Test
    fun `every invalid server frame is rejected with the same error code as in TS`() {
        for (case in vectors.getValue("serverInvalid").arr) {
            val label =
                case.obj
                    .getValue("label")
                    .jsonPrimitive.content
            val raw =
                case.obj
                    .getValue("raw")
                    .jsonPrimitive.content
            val expected =
                case.obj
                    .getValue("code")
                    .jsonPrimitive.content
            val err = assertIs<ParseResult.Err>(parseServerMessage(raw), "accepted: $label")
            assertEquals(expected, err.code.wire, "error code for: $label (${err.message})")
        }
    }
}
