package dev.fortissimo.core.protocol

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs

/** Cases where kotlinx.serialization alone is more lenient than zod; the parser must not be. */
class StrictnessTest {
    private val token = "rt_0123456789abcdefghijk"
    private val caps =
        """{"audioWorklet":true,"wakeLock":true,"getOutputTimestamp":true,"outputLatency":true,""" +
            """"crossOriginIsolated":true,"sampleRateHz":48000,"userAgent":"x"}"""

    @Test
    fun `an explicit null for an optional field is rejected`() {
        val raw =
            """{"v":1,"type":"join","roomToken":"$token","deviceName":"P",""" +
                """"capabilities":$caps,"hostToken":null}"""
        assertEquals(ErrorCode.InvalidMessage, assertIs<ParseResult.Err>(parseClientMessage(raw)).code)
    }

    @Test
    fun `a boolean sent as a string is rejected`() {
        val raw = """{"v":1,"type":"setDeviceParams","gain":1,"muted":"false","correctionMs":0}"""
        assertEquals(ErrorCode.InvalidMessage, assertIs<ParseResult.Err>(parseServerMessage(raw)).code)
    }

    @Test
    fun `a missing version is rejected`() {
        assertEquals(
            ErrorCode.InvalidMessage,
            assertIs<ParseResult.Err>(parseServerMessage("""{"type":"error"}""")).code,
        )
    }

    @Test
    fun `encoded client messages always carry the version and omit absent optional fields`() {
        val json = encode(ClientMessage.HostActionMessage(action = HostAction.Play()))
        assertEquals("""{"type":"hostAction","v":1,"action":{"kind":"play"}}""", json)
    }
}
