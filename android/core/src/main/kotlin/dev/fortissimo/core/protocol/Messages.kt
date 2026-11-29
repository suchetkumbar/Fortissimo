@file:OptIn(ExperimentalSerializationApi::class)

package dev.fortissimo.core.protocol

import kotlinx.serialization.EncodeDefault
import kotlinx.serialization.ExperimentalSerializationApi
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonClassDiscriminator

/*
 * Port of packages/core/src/protocol/protocol.ts (protocol v1). Field names and units match the zod
 * schemas exactly; Validation.kt repeats every zod rule. Optional fields have defaults (omitted when
 * encoding); nullable-but-required fields have none (always present, possibly null).
 */

const val PROTOCOL_VERSION = 1

@Serializable
enum class AudioState {
    @SerialName("suspended")
    Suspended,

    @SerialName("running")
    Running,

    @SerialName("closed")
    Closed,

    @SerialName("interrupted")
    Interrupted,
}

@Serializable
enum class PresentSource {
    @SerialName("outputTimestamp")
    OutputTimestamp,

    @SerialName("pairedSamples")
    PairedSamples,

    @SerialName("none")
    None,
}

@Serializable
enum class Role {
    @SerialName("host")
    Host,

    @SerialName("guest")
    Guest,
}

@Serializable
enum class ErrorCode {
    @SerialName("bad_json")
    BadJson,

    @SerialName("too_large")
    TooLarge,

    @SerialName("unsupported_version")
    UnsupportedVersion,

    @SerialName("unknown_type")
    UnknownType,

    @SerialName("invalid_message")
    InvalidMessage,

    @SerialName("not_joined")
    NotJoined,

    @SerialName("not_host")
    NotHost,

    @SerialName("room_not_found")
    RoomNotFound,

    @SerialName("room_full")
    RoomFull,

    @SerialName("unsupported")
    Unsupported,

    @SerialName("rate_limited")
    RateLimited,

    @SerialName("internal")
    Internal,
    ;

    /** The wire value, e.g. "bad_json". */
    val wire: String get() = serializer().descriptor.getElementName(ordinal)
}

@Serializable
data class Capabilities(
    val audioWorklet: Boolean,
    val wakeLock: Boolean,
    val getOutputTimestamp: Boolean,
    val outputLatency: Boolean,
    val crossOriginIsolated: Boolean,
    val sampleRateHz: Long?,
    val userAgent: String,
)

@Serializable
data class Resume(
    val deviceId: String,
    val resumeSecret: String,
)

// ── Client → server ─────────────────────────────────────────────────────────────

@Serializable
@JsonClassDiscriminator("kind")
sealed interface HostAction {
    @Serializable
    @SerialName("play")
    data class Play(
        val trackId: String? = null,
        val positionSec: Double? = null,
    ) : HostAction

    @Serializable
    @SerialName("pause")
    data object Pause : HostAction

    @Serializable
    @SerialName("seek")
    data class Seek(
        val positionSec: Double,
    ) : HostAction

    @Serializable
    @SerialName("skip")
    data object Skip : HostAction

    @Serializable
    @SerialName("setDeviceParams")
    data class SetDeviceParams(
        val deviceId: String,
        val gain: Double? = null,
        val muted: Boolean? = null,
        val correctionMs: Double? = null,
    ) : HostAction

    @Serializable
    @SerialName("queueAdd")
    data class QueueAdd(
        val trackId: String,
    ) : HostAction

    @Serializable
    @SerialName("queueRemove")
    data class QueueRemove(
        val trackId: String,
    ) : HostAction

    @Serializable
    @SerialName("queueMove")
    data class QueueMove(
        val trackId: String,
        val toIndex: Long,
    ) : HostAction

    @Serializable
    @SerialName("syncTest")
    data class SyncTest(
        val on: Boolean,
    ) : HostAction

    @Serializable
    @SerialName("closeRoom")
    data object CloseRoom : HostAction
}

@Serializable
sealed interface ClientMessage {
    val v: Int

    @Serializable
    @SerialName("join")
    data class Join(
        @EncodeDefault override val v: Int = PROTOCOL_VERSION,
        val roomToken: String,
        val deviceName: String,
        val capabilities: Capabilities,
        val hostToken: String? = null,
        val resume: Resume? = null,
    ) : ClientMessage

    @Serializable
    @SerialName("ping")
    data class Ping(
        @EncodeDefault override val v: Int = PROTOCOL_VERSION,
        val seq: Long,
        val t1PerfMs: Double,
    ) : ClientMessage

    @Serializable
    @SerialName("ready")
    data class Ready(
        @EncodeDefault override val v: Int = PROTOCOL_VERSION,
        val trackId: String,
        val decodeOffsetSec: Double,
    ) : ClientMessage

    @Serializable
    @SerialName("prepareFailed")
    data class PrepareFailed(
        @EncodeDefault override val v: Int = PROTOCOL_VERSION,
        val trackId: String,
        val reason: String,
    ) : ClientMessage

    @Serializable
    @SerialName("deviceReport")
    data class DeviceReport(
        @EncodeDefault override val v: Int = PROTOCOL_VERSION,
        val offsetMs: Double,
        val offsetUncertaintyMs: Double,
        val rttMs: Double,
        val driftPpm: Double,
        val presentSource: PresentSource,
        val outputLatencyMs: Double?,
        val positionErrorMs: Double?,
        val audioState: AudioState,
        val visible: Boolean,
    ) : ClientMessage

    @Serializable
    @SerialName("updateDevice")
    data class UpdateDevice(
        @EncodeDefault override val v: Int = PROTOCOL_VERSION,
        val deviceName: String,
    ) : ClientMessage

    @Serializable
    @SerialName("hostAction")
    data class HostActionMessage(
        @EncodeDefault override val v: Int = PROTOCOL_VERSION,
        val action: HostAction,
    ) : ClientMessage
}

// ── Server → client ─────────────────────────────────────────────────────────────

@Serializable
data class DeviceHealth(
    val offsetUncertaintyMs: Double,
    val rttMs: Double,
    val driftPpm: Double,
    val positionErrorMs: Double?,
    val audioState: AudioState,
    val visible: Boolean,
    val lastReportAgeMs: Double,
)

/** What the host set for a device; in the host's room view. */
@Serializable
data class DeviceParams(
    val gain: Double,
    val muted: Boolean,
    val correctionMs: Double,
)

@Serializable
data class RoomDevice(
    val deviceId: String,
    val name: String,
    val role: Role,
    val connected: Boolean,
    /** Tracks this device has prepared and can play. */
    val readyTrackIds: List<String>,
    val health: DeviceHealth?,
    val params: DeviceParams?,
)

@Serializable
data class QueueEntry(
    val trackId: String,
    val title: String,
    val durationSec: Double,
)

@Serializable
data class RoomSnapshot(
    val code: String,
    val hostDeviceId: String?,
    val devices: List<RoomDevice>,
    val queue: List<QueueEntry>,
)

@Serializable
@JsonClassDiscriminator("state")
sealed interface TimelineEpoch {
    val epochId: Long
    val trackId: String

    @Serializable
    @SerialName("playing")
    data class Playing(
        override val epochId: Long,
        override val trackId: String,
        val anchorServerMs: Double,
        val anchorPositionSec: Double,
    ) : TimelineEpoch

    @Serializable
    @SerialName("paused")
    data class Paused(
        override val epochId: Long,
        override val trackId: String,
        val atServerMs: Double,
        val positionSec: Double,
    ) : TimelineEpoch
}

@Serializable
enum class TrackFormat {
    @SerialName("flac")
    Flac,

    @SerialName("wav")
    Wav,
}

@Serializable
data class TrackVariant(
    val format: TrackFormat,
    val url: String,
    val sha256: String,
    val bytes: Long,
)

@Serializable
data class Excerpt(
    val url: String,
    val offsetSec: Double,
    val durationSec: Double,
)

@Serializable
sealed interface ServerMessage {
    val v: Int

    @Serializable
    @SerialName("welcome")
    data class Welcome(
        @EncodeDefault override val v: Int = PROTOCOL_VERSION,
        val deviceId: String,
        val resumeSecret: String,
        val role: Role,
        val room: RoomSnapshot,
        val timeline: TimelineEpoch?,
        val serverNowMs: Double,
    ) : ServerMessage

    @Serializable
    @SerialName("pong")
    data class Pong(
        @EncodeDefault override val v: Int = PROTOCOL_VERSION,
        val seq: Long,
        val t1PerfMs: Double,
        val t2ServerMs: Double,
        val t3ServerMs: Double,
    ) : ServerMessage

    @Serializable
    @SerialName("roomState")
    data class RoomState(
        @EncodeDefault override val v: Int = PROTOCOL_VERSION,
        val room: RoomSnapshot,
    ) : ServerMessage

    @Serializable
    @SerialName("prepare")
    data class Prepare(
        @EncodeDefault override val v: Int = PROTOCOL_VERSION,
        val trackId: String,
        val durationSec: Double,
        val variants: List<TrackVariant>,
        val excerpt: Excerpt,
    ) : ServerMessage

    @Serializable
    @SerialName("timeline")
    data class Timeline(
        @EncodeDefault override val v: Int = PROTOCOL_VERSION,
        val epoch: TimelineEpoch,
    ) : ServerMessage

    @Serializable
    @SerialName("setDeviceParams")
    data class SetDeviceParams(
        @EncodeDefault override val v: Int = PROTOCOL_VERSION,
        val gain: Double,
        val muted: Boolean,
        val correctionMs: Double,
    ) : ServerMessage

    @Serializable
    @SerialName("error")
    data class Error(
        @EncodeDefault override val v: Int = PROTOCOL_VERSION,
        val code: ErrorCode,
        val message: String,
        val refType: String?,
    ) : ServerMessage
}
