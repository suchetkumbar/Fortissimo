package dev.fortissimo.core.net

import kotlin.math.floor
import kotlin.math.min
import kotlin.math.pow

/*
 * Port of packages/core/src/net/reconnect.ts: when a dropped connection should retry, and after
 * how long. Checked against fixtures/vectors/reconnect.json.
 */

data class ReconnectConfig(
    val baseMs: Double = 500.0,
    val maxMs: Double = 10_000.0,
)

val DEFAULT_RECONNECT = ReconnectConfig()

/** No server message for this long while connected: the socket is dead; reconnect. */
const val STALE_CONNECTION_MS = 5_000.0

private val TERMINAL_CLOSE_CODES = setOf(1000, 4000, 4001, 4403, 4404, 4409, 4429)

fun isTerminalClose(code: Int): Boolean = code in TERMINAL_CLOSE_CODES

/** Exponential from baseMs, capped at maxMs, scaled by 0.5 + 0.5 · jitter01. */
fun reconnectDelayMs(
    attempt: Int,
    jitter01: Double,
    config: ReconnectConfig = DEFAULT_RECONNECT,
): Double {
    val n = attempt.coerceIn(0, 30)
    val jitter = if (jitter01.isNaN()) 0.0 else jitter01.coerceIn(0.0, 1.0)
    val full = min(config.maxMs, config.baseMs * 2.0.pow(floor(n.toDouble())))
    return full * (0.5 + 0.5 * jitter)
}
