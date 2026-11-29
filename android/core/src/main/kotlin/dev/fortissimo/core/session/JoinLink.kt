package dev.fortissimo.core.session

import java.net.URI
import java.net.URLDecoder
import java.net.URLEncoder
import java.nio.charset.StandardCharsets

/** Where to join: the server origin (https only) and the room's token. */
data class JoinTarget(
    val origin: String,
    val roomToken: String,
) {
    /** wss://<origin>/ws */
    fun webSocketUrl(): String = "wss://" + origin.removePrefix("https://") + "/ws"

    fun webLink(): String = "$origin/r/$roomToken"

    fun deepLink(): String =
        "fortissimo://join?server=${URLEncoder.encode(origin, StandardCharsets.UTF_8)}&token=$roomToken"
}

private val TOKEN = Regex("^[A-Za-z0-9_-]{16,128}$")
private val WEB_PATH = Regex("^/r/([A-Za-z0-9_-]{16,128})/?$")

/**
 * Reads a join link: the web link from QR codes (`https://host:port/r/<token>`) or the app's deep
 * link (`fortissimo://join?server=<origin>&token=<token>`). Null for anything else, including http.
 */
fun parseJoinLink(text: String): JoinTarget? {
    val uri = runCatching { URI(extractLink(text)) }.getOrNull() ?: return null
    return when (uri.scheme?.lowercase()) {
        "https" -> {
            val token = WEB_PATH.find(uri.rawPath ?: "")?.groupValues?.get(1) ?: return null
            originOf(uri)?.let { JoinTarget(it, token) }
        }

        "fortissimo" -> {
            if (uri.host != "join") return null
            val query = queryParameters(uri.rawQuery ?: "")
            val token = query["token"]?.takeIf { TOKEN.matches(it) } ?: return null
            val server = query["server"]?.let(::normalizeServerAddress) ?: return null
            JoinTarget(server, token)
        }

        else -> {
            null
        }
    }
}

private val LINK_IN_TEXT = Regex("""(?i)(https?|fortissimo)://[^\s<>"']+""")

/** The first link in shared text ("Join my party: https://…."), without trailing punctuation. */
private fun extractLink(text: String): String {
    val found = LINK_IN_TEXT.find(text)?.value ?: return text.trim()
    return found.trimEnd('.', ',', ')', ']', '!', '?', ';', ':')
}

/** Why [text] is not a party link, in words for the join screen; null if it is one or is empty. */
fun joinLinkProblem(text: String): String? {
    if (text.isBlank() || parseJoinLink(text) != null) return null
    val link = extractLink(text)
    if (link.startsWith("http://", ignoreCase = true)) return "Party links use https://, not http://."
    if ((link.contains('.') || link.contains(':')) && normalizeServerAddress(link) != null) {
        return "That's the server's address, not a party link. Open the link from the host's QR code " +
            "(it ends in /r/…), or host a party."
    }
    return "That isn't a party link. It looks like https://192.168.1.23:5173/r/AbCd…"
}

/** "192.168.1.23:5173" or "https://192.168.1.23:5173/" → "https://192.168.1.23:5173"; null if not https. */
fun normalizeServerAddress(text: String): String? {
    val trimmed = text.trim()
    val withScheme = if ("://" in trimmed) trimmed else "https://$trimmed"
    val uri = runCatching { URI(withScheme) }.getOrNull() ?: return null
    if (uri.scheme?.lowercase() != "https") return null
    val path = uri.rawPath ?: ""
    if (path.isNotEmpty() && path != "/") return null
    return originOf(uri)
}

private fun originOf(uri: URI): String? {
    if (uri.rawUserInfo != null) return null
    val host = uri.host?.takeIf { it.isNotEmpty() } ?: return null
    return if (uri.port == -1) "https://$host" else "https://$host:${uri.port}"
}

private fun queryParameters(rawQuery: String): Map<String, String> =
    rawQuery
        .split('&')
        .filter { '=' in it }
        .associate {
            val (k, v) = it.split('=', limit = 2)
            URLDecoder.decode(k, StandardCharsets.UTF_8) to URLDecoder.decode(v, StandardCharsets.UTF_8)
        }
