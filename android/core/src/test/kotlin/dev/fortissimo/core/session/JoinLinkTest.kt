package dev.fortissimo.core.session

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

class JoinLinkTest {
    private val token = "AbCdEfGhIjKlMnOpQrStUv"

    @Test
    fun `parses the web join link that QR codes carry`() {
        assertEquals(
            JoinTarget("https://192.168.1.23:5173", token),
            parseJoinLink("https://192.168.1.23:5173/r/$token"),
        )
        assertEquals(
            JoinTarget("https://party.example", token),
            parseJoinLink("  https://party.example/r/$token/?x=1#y "),
        )
    }

    @Test
    fun `parses the app deep link`() {
        val link = "fortissimo://join?server=https%3A%2F%2F192.168.1.23%3A8443&token=$token"
        assertEquals(JoinTarget("https://192.168.1.23:8443", token), parseJoinLink(link))
    }

    @Test
    fun `builds deep links that parse back`() {
        val target = JoinTarget("https://10.0.0.5:5173", token)
        assertEquals(target, parseJoinLink(target.deepLink()))
        assertEquals("https://10.0.0.5:5173/r/$token", target.webLink())
    }

    @Test
    fun `rejects anything else`() {
        for (bad in listOf(
            "",
            "hello",
            "http://192.168.1.23:5173/r/$token", // cleartext
            "https://192.168.1.23:5173/r/short",
            "https://192.168.1.23:5173/room/$token",
            "https://user@evil.example/r/$token",
            "fortissimo://join?token=$token",
            "fortissimo://join?server=http%3A%2F%2Fx&token=$token",
            "ftp://x/r/$token",
        )) {
            assertNull(parseJoinLink(bad), bad)
        }
    }

    @Test
    fun `normalizes server addresses typed by people`() {
        assertEquals("https://192.168.1.23:5173", normalizeServerAddress("192.168.1.23:5173"))
        assertEquals("https://192.168.1.23:5173", normalizeServerAddress(" https://192.168.1.23:5173/ "))
        assertNull(normalizeServerAddress("http://192.168.1.23"))
        assertNull(normalizeServerAddress("https://"))
    }

    @Test
    fun `finds the link inside shared text`() {
        assertEquals(
            JoinTarget("https://192.168.1.23:5173", token),
            parseJoinLink("Join my party: https://192.168.1.23:5173/r/$token."),
        )
        assertEquals(
            JoinTarget("https://192.168.1.23:5173", token),
            parseJoinLink("(https://192.168.1.23:5173/r/$token)\n"),
        )
    }

    @Test
    fun `explains why a link is not a party link`() {
        assertNull(joinLinkProblem(""))
        assertNull(joinLinkProblem("https://192.168.1.23:5173/r/$token"))
        assertEquals(
            "That's the server's address, not a party link. Open the link from the host's QR code " +
                "(it ends in /r/…), or host a party.",
            joinLinkProblem("https://192.168.88.5:5173"),
        )
        assertEquals(
            "That's the server's address, not a party link. Open the link from the host's QR code " +
                "(it ends in /r/…), or host a party.",
            joinLinkProblem("192.168.88.5:5173"),
        )
        assertEquals(
            "Party links use https://, not http://.",
            joinLinkProblem("http://192.168.1.23:5173/r/$token"),
        )
        assertEquals(
            "That isn't a party link. It looks like https://192.168.1.23:5173/r/AbCd…",
            joinLinkProblem("hello"),
        )
    }
}
