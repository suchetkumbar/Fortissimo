package dev.fortissimo.core.playback

import dev.fortissimo.core.protocol.TimelineEpoch
import dev.fortissimo.core.time.LinearMap

// Port of packages/core/src/playback/schedule.ts (golden vectors: schedule.json).

data class PlaybackMaps(
    /** syncMap: P (ms) → S (ms). */
    val sync: LinearMap,
    /** present: A (s) → P (ms). */
    val present: LinearMap,
    val correctionMs: Double,
)

data class StartPlan(
    val atAudioSec: Double,
    val positionSec: Double,
    val late: Boolean,
)

fun heardAtServerMs(
    maps: PlaybackMaps,
    audioSec: Double,
): Double = maps.sync.apply(maps.present.apply(audioSec) + maps.correctionMs)

fun audioSecForServerMs(
    maps: PlaybackMaps,
    serverMs: Double,
): Double = maps.present.inverse().apply(maps.sync.inverse().apply(serverMs) - maps.correctionMs)

fun planStart(
    epoch: TimelineEpoch.Playing,
    maps: PlaybackMaps,
    nowAudioSec: Double,
    guardSec: Double,
    durationSec: Double,
): StartPlan? {
    val ideal = audioSecForServerMs(maps, epoch.anchorServerMs)
    val earliest = nowAudioSec + guardSec
    val plan =
        if (ideal >= earliest) {
            StartPlan(ideal, epoch.anchorPositionSec, late = false)
        } else {
            StartPlan(earliest, positionAt(epoch, heardAtServerMs(maps, earliest)), late = true)
        }
    return if (plan.positionSec >= durationSec) null else plan
}

fun positionErrorSec(
    epoch: TimelineEpoch,
    maps: PlaybackMaps,
    audioSec: Double,
    renderedPositionSec: Double,
): Double = renderedPositionSec - positionAt(epoch, heardAtServerMs(maps, audioSec))
