package dev.fortissimo.core.vectors

import dev.fortissimo.core.net.STALE_CONNECTION_MS
import dev.fortissimo.core.net.isTerminalClose
import dev.fortissimo.core.net.reconnectDelayMs
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.jsonPrimitive
import kotlin.test.Test
import kotlin.test.assertEquals

class ReconnectVectorsTest {
    private val v = Vectors.load("reconnect.json")

    @Test
    fun `terminal close codes match TS`() {
        assertEquals(
            v
                .getValue("staleConnectionMs")
                .jsonPrimitive.content
                .toDouble(),
            STALE_CONNECTION_MS,
        )
        for (c in v.getValue("closes").arr) {
            val code = c.num("code").toInt()
            assertEquals(
                c.obj
                    .getValue("terminal")
                    .jsonPrimitive.boolean,
                isTerminalClose(code),
                "code $code",
            )
        }
    }

    @Test
    fun `backoff delays match TS`() {
        for (c in v.getValue("delays").arr) {
            val attempt = c.num("attempt").toInt()
            val jitter = c.num("jitter01")
            assertClose(c.num("delayMs"), reconnectDelayMs(attempt, jitter), 1e-9, "attempt $attempt jitter $jitter")
        }
    }
}
