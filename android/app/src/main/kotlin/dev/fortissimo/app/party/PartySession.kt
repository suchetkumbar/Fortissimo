package dev.fortissimo.app.party

import dev.fortissimo.core.clock.ClockEstimate
import dev.fortissimo.core.protocol.HostAction
import dev.fortissimo.core.protocol.RoomSnapshot
import dev.fortissimo.core.protocol.ServerMessage
import dev.fortissimo.core.protocol.TimelineEpoch
import dev.fortissimo.core.session.JoinTarget
import dev.fortissimo.core.session.SyncStatus
import dev.fortissimo.core.session.TrackPreparation
import kotlinx.coroutines.flow.StateFlow
import java.io.InputStream
import java.util.Locale
import kotlin.math.ceil
import kotlin.math.max

/** A room this phone created as host. */
data class CreatedRoom(
    val target: JoinTarget,
    val code: String,
    val hostToken: String,
)

/** Who has the phone's audio output (Android audio focus). */
enum class AudioFocus {
    /** Ours: playing at the host-set volume. */
    Full,

    /** Another app needs to be heard briefly (navigation prompt): play quieter. */
    Ducked,

    /** A call or alarm took it for a while: silent, back by itself afterwards. */
    TransientLoss,

    /** Another app started playing: silent until the user takes it back. */
    Lost,
}

/** Multiplier on the host-set volume for the current audio focus. */
fun focusGain(focus: AudioFocus): Float =
    when (focus) {
        AudioFocus.Full -> 1f
        AudioFocus.Ducked -> DUCKED_GAIN
        AudioFocus.TransientLoss, AudioFocus.Lost -> 0f
    }

private const val DUCKED_GAIN = 0.3f

/** What to tell the user about audio focus; null while this phone plays normally. */
fun audioFocusText(state: PartyState): String? =
    when (state.audioFocus) {
        AudioFocus.Full, AudioFocus.Ducked -> null
        AudioFocus.TransientLoss -> "Paused for a call or alarm · back in step when it ends."
        AudioFocus.Lost -> "Another app is playing sound. Tap Play here to rejoin the music."
    }

/** Everything the screens show about the current party; an immutable snapshot. */
data class PartyState(
    val target: JoinTarget? = null,
    /** Joined with the host token (this phone created the room). */
    val asHost: Boolean = false,
    val status: SyncStatus? = null,
    val room: RoomSnapshot? = null,
    val estimate: ClockEstimate? = null,
    val jumpResets: Int = 0,
    val invalidFrames: Int = 0,
    val params: ServerMessage.SetDeviceParams? = null,
    /** Tracks this phone was asked to prepare, by track id. */
    val tracks: Map<String, TrackPreparation> = emptyMap(),
    /** The shared timeline's current epoch. */
    val timeline: TimelineEpoch? = null,
    /** This phone is rendering the current track. */
    val playing: Boolean = false,
    /** Latest measured position error (> 0: ahead), ms. */
    val positionErrorMs: Double? = null,
    val audioFocus: AudioFocus = AudioFocus.Full,
) {
    val welcome: ServerMessage.Welcome? get() = (status as? SyncStatus.Joined)?.welcome
}

/** A file the host picked to add to the queue. */
class TrackUpload(
    val name: String,
    val sizeBytes: Long?,
    val open: () -> InputStream,
)

sealed interface UploadResult {
    data class Added(
        val title: String,
    ) : UploadResult

    data class Failed(
        val message: String,
    ) : UploadResult
}

/** The app's connection to a party. One per process (see [AndroidPartySession]); faked in UI tests. */
interface PartySession {
    val state: StateFlow<PartyState>

    /** POST /api/rooms on [serverOrigin]. Blocking network call: run it off the main thread. */
    fun createRoom(serverOrigin: String): CreatedRoom

    fun join(
        target: JoinTarget,
        deviceName: String,
        hostToken: String? = null,
    )

    fun leave()

    /** After the screen comes back on: converge the clock again quickly. */
    fun resync()

    fun hostAction(action: HostAction)

    fun rename(deviceName: String)

    /** After another app took the audio output for good: ask for it back (a user tap). */
    fun reclaimAudio() {}

    /** Host only: uploads a file to the current room. Blocking network call: run it off the main thread. */
    fun uploadTrack(upload: TrackUpload): UploadResult
}

/** "Playing · Song" / "Paused · Song"; null before anything played. */
fun nowPlayingText(state: PartyState): String? {
    val epoch = state.timeline ?: return null
    val title =
        state.room
            ?.queue
            ?.firstOrNull { it.trackId == epoch.trackId }
            ?.title ?: "a track"
    return when (epoch) {
        is TimelineEpoch.Playing -> "Playing · $title"
        is TimelineEpoch.Paused -> "Paused · $title"
    }
}

/** e.g. "2 tracks ready", "Getting a track ready…"; null before the first track (same wording as web). */
fun tracksText(state: PartyState): String? {
    val tracks = state.tracks.values
    if (tracks.isEmpty()) return null
    val ready = tracks.count { it is TrackPreparation.Ready }
    val failed = tracks.count { it is TrackPreparation.Failed }
    val parts = mutableListOf<String>()
    if (tracks.any { it == TrackPreparation.Preparing }) parts += "Getting a track ready…"
    if (ready > 0) parts += "$ready ${if (ready == 1) "track" else "tracks"} ready"
    if (failed > 0) parts += "$failed couldn’t load"
    return parts.joinToString(" · ")
}

/**
 * A network error from OkHttp in words that say what to do: the dev certificate not installed,
 * the server not reachable (not running, another Wi-Fi, local network access denied), or as is.
 */
fun connectionProblem(message: String): String =
    when {
        "Trust anchor" in message || "CertPathValidator" in message || "certificate" in message.lowercase() -> {
            "This phone doesn't trust the laptop's certificate yet. Install the dev certificate once " +
                "(README, \"Testing on phones\"), then try again."
        }

        "failed to connect" in message || "timeout" in message.lowercase() || "ECONNREFUSED" in message ||
            "No route to host" in message || "Unable to resolve host" in message -> {
            "Couldn't reach the server. Check that pnpm dev is running on the laptop, that this phone is on " +
                "the same Wi-Fi, and that Fortissimo may use the local network (Settings → Apps → Fortissimo → " +
                "Permissions → Nearby devices)."
        }

        else -> {
            message
        }
    }

/** Plain status line (BRIEF §6), the same wording as the web client. */
fun statusText(state: PartyState): String =
    when (val status = state.status) {
        null -> {
            ""
        }

        SyncStatus.Connecting -> {
            "Connecting…"
        }

        is SyncStatus.Failed -> {
            "Couldn't connect: ${connectionProblem(status.message)}"
        }

        is SyncStatus.Error -> {
            if (status.code.wire == "room_not_found") {
                "This party link doesn't work any more. Ask the host for a new one."
            } else {
                "Couldn't join: ${status.message}"
            }
        }

        is SyncStatus.Closed -> {
            when (status.code) {
                4001 -> "The host ended the party."
                4000 -> "This phone joined again on another screen."
                else -> "Connection lost. Join again to continue."
            }
        }

        is SyncStatus.Reconnecting -> {
            "Connection dropped · reconnecting…"
        }

        is SyncStatus.Joined -> {
            val estimate = state.estimate
            if (estimate == null) {
                "Joined · syncing clock…"
            } else {
                // ±2σ, rounded up to 0.1 ms
                val spread = max(0.1, ceil(estimate.offsetUncertaintyMs * 20) / 10)
                "In sync · ±${String.format(Locale.ROOT, "%.1f", spread)} ms"
            }
        }
    }
