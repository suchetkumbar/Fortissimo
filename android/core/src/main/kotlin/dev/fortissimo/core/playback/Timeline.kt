package dev.fortissimo.core.playback

import dev.fortissimo.core.math.quantile
import dev.fortissimo.core.protocol.TimelineEpoch
import kotlin.math.ceil
import kotlin.math.max
import kotlin.math.min

// Port of packages/core/src/playback/timeline.ts (golden vectors: timeline.json).

data class QueueTrack(
    val trackId: String,
    val durationSec: Double,
)

sealed interface TransportAction {
    data class Play(
        val trackId: String? = null,
        val positionSec: Double? = null,
    ) : TransportAction

    data object Pause : TransportAction

    data class Seek(
        val positionSec: Double,
    ) : TransportAction

    data object Skip : TransportAction
}

sealed interface TransportResult {
    data class Ok(
        val epoch: TimelineEpoch,
    ) : TransportResult

    data class Rejected(
        val reason: String,
    ) : TransportResult
}

fun positionAt(
    epoch: TimelineEpoch,
    serverMs: Double,
): Double =
    when (epoch) {
        is TimelineEpoch.Playing -> epoch.anchorPositionSec + (serverMs - epoch.anchorServerMs) / 1000
        is TimelineEpoch.Paused -> epoch.positionSec
    }

fun endServerMs(
    epoch: TimelineEpoch.Playing,
    durationSec: Double,
): Double = epoch.anchorServerMs + (durationSec - epoch.anchorPositionSec) * 1000

private fun clampPosition(
    positionSec: Double,
    durationSec: Double,
) = min(max(0.0, positionSec), durationSec)

fun applyTransport(
    current: TimelineEpoch?,
    action: TransportAction,
    nowServerMs: Double,
    leadMs: Double,
    queue: List<QueueTrack>,
): TransportResult {
    val epochId = (current?.epochId ?: 0) + 1
    val effectiveMs = nowServerMs + leadMs

    fun find(trackId: String) = queue.firstOrNull { it.trackId == trackId }
    val currentTrack = current?.let { find(it.trackId) }

    fun playing(
        trackId: String,
        positionSec: Double,
        durationSec: Double,
    ) = TransportResult.Ok(
        TimelineEpoch.Playing(epochId, trackId, effectiveMs, clampPosition(positionSec, durationSec)),
    )

    fun paused(
        trackId: String,
        positionSec: Double,
        durationSec: Double,
        atServerMs: Double,
    ) = TransportResult.Ok(TimelineEpoch.Paused(epochId, trackId, atServerMs, clampPosition(positionSec, durationSec)))
    val noChange = TransportResult.Rejected("no_change")

    return when (action) {
        is TransportAction.Play -> {
            if (action.trackId != null) {
                val track = find(action.trackId) ?: return TransportResult.Rejected("unknown_track")
                val resumeAt =
                    if (current is TimelineEpoch.Paused &&
                        current.trackId == track.trackId
                    ) {
                        current.positionSec
                    } else {
                        0.0
                    }
                playing(track.trackId, action.positionSec ?: resumeAt, track.durationSec)
            } else if (current != null && currentTrack != null) {
                if (current is TimelineEpoch.Playing && action.positionSec == null) return noChange
                val from = action.positionSec ?: positionAt(current, effectiveMs)
                playing(
                    currentTrack.trackId,
                    if (from >=
                        currentTrack.durationSec
                    ) {
                        0.0
                    } else {
                        from
                    },
                    currentTrack.durationSec,
                )
            } else {
                val first = queue.firstOrNull() ?: return TransportResult.Rejected("empty_queue")
                playing(first.trackId, action.positionSec ?: 0.0, first.durationSec)
            }
        }

        TransportAction.Pause -> {
            if (current !is TimelineEpoch.Playing || currentTrack == null) return noChange
            paused(current.trackId, positionAt(current, effectiveMs), currentTrack.durationSec, effectiveMs)
        }

        is TransportAction.Seek -> {
            if (current == null || currentTrack == null) return noChange
            when (current) {
                is TimelineEpoch.Playing -> {
                    playing(current.trackId, action.positionSec, currentTrack.durationSec)
                }

                is TimelineEpoch.Paused -> {
                    paused(
                        current.trackId,
                        action.positionSec,
                        currentTrack.durationSec,
                        nowServerMs,
                    )
                }
            }
        }

        TransportAction.Skip -> {
            if (current == null) return noChange
            val index = queue.indexOfFirst { it.trackId == current.trackId }
            val next = queue.getOrNull(index + 1)
            if (next == null) {
                if (currentTrack == null) return noChange
                paused(current.trackId, currentTrack.durationSec, currentTrack.durationSec, effectiveMs)
            } else if (current is TimelineEpoch.Playing) {
                playing(next.trackId, 0.0, next.durationSec)
            } else {
                paused(next.trackId, 0.0, next.durationSec, nowServerMs)
            }
        }
    }
}

fun advanceAtTrackEnd(
    current: TimelineEpoch?,
    queue: List<QueueTrack>,
    nowServerMs: Double,
): TimelineEpoch? {
    if (current !is TimelineEpoch.Playing) return null
    val index = queue.indexOfFirst { it.trackId == current.trackId }
    val track = queue.getOrNull(index) ?: return null
    val endMs = endServerMs(current, track.durationSec)
    if (nowServerMs < endMs) return null
    val next = queue.getOrNull(index + 1)
    val epochId = current.epochId + 1
    return if (next == null) {
        TimelineEpoch.Paused(epochId, track.trackId, endMs, track.durationSec)
    } else {
        TimelineEpoch.Playing(epochId, next.trackId, endMs, 0.0)
    }
}

const val DEFAULT_LEAD_MS = 600.0
const val MAX_LEAD_MS = 5_000.0
private const val LEAD_MARGIN_MS = 300.0

fun leadPolicyMs(
    rttsMs: List<Double>,
    correctionsMs: List<Double>,
): Double {
    val finite = rttsMs.filter { it.isFinite() && it >= 0 }
    val rttP95 = if (finite.isEmpty()) 0.0 else quantile(finite, 0.95)
    val earliest = max(0.0, correctionsMs.filter { it.isFinite() }.maxOrNull() ?: 0.0)
    return min(MAX_LEAD_MS, max(DEFAULT_LEAD_MS, ceil(rttP95 + earliest + LEAD_MARGIN_MS)))
}
