package dev.fortissimo.app.party

import dev.fortissimo.core.clock.ClockEstimate
import dev.fortissimo.core.protocol.HostAction
import dev.fortissimo.core.protocol.RoomSnapshot
import dev.fortissimo.core.protocol.ServerMessage
import dev.fortissimo.core.session.JoinTarget
import dev.fortissimo.core.session.SyncStatus
import kotlinx.coroutines.flow.StateFlow
import java.util.Locale
import kotlin.math.ceil
import kotlin.math.max

/** A room this phone created as host. */
data class CreatedRoom(
    val target: JoinTarget,
    val code: String,
    val hostToken: String,
)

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
) {
    val welcome: ServerMessage.Welcome? get() = (status as? SyncStatus.Joined)?.welcome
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
            "Couldn't connect: ${status.message}"
        }

        is SyncStatus.Error -> {
            if (status.code.wire == "room_not_found") {
                "This party link doesn't work any more. Ask the host for a new one."
            } else {
                "Couldn't join: ${status.message}"
            }
        }

        is SyncStatus.Closed -> {
            if (status.code == 4001) "The host ended the party." else "Connection lost. Join again to continue."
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
