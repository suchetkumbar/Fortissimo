package dev.fortissimo.core.session

import dev.fortissimo.core.clock.ClockEstimate
import dev.fortissimo.core.clock.ClockSyncEstimator
import dev.fortissimo.core.clock.PingScheduler
import dev.fortissimo.core.clock.ntpSample
import dev.fortissimo.core.protocol.AudioState
import dev.fortissimo.core.protocol.Capabilities
import dev.fortissimo.core.protocol.ClientMessage
import dev.fortissimo.core.protocol.ErrorCode
import dev.fortissimo.core.protocol.ParseResult
import dev.fortissimo.core.protocol.PresentSource
import dev.fortissimo.core.protocol.Resume
import dev.fortissimo.core.protocol.RoomSnapshot
import dev.fortissimo.core.protocol.ServerMessage
import dev.fortissimo.core.protocol.TimelineEpoch
import dev.fortissimo.core.protocol.encode
import dev.fortissimo.core.protocol.parseServerMessage
import kotlin.math.max

/*
 * Port of packages/web/src/net/sync-client.ts for the Android app. Single-threaded: the caller runs
 * every method and callback on one thread (the app uses a dedicated executor). Environment access is
 * injected, so it is tested on the JVM with fakes.
 */

fun interface Cancellable {
    fun cancel()
}

interface Timers {
    fun schedule(
        delayMs: Double,
        task: () -> Unit,
    ): Cancellable
}

interface ProtocolSocket {
    fun send(text: String)

    fun close(
        code: Int,
        reason: String,
    )
}

/** Socket events, delivered on the client's thread. */
interface SocketListener {
    fun onOpen()

    fun onMessage(text: String)

    fun onClosed(
        code: Int,
        reason: String,
    )

    /** The connection could not be made or broke (TLS, network); no close frame. */
    fun onFailure(message: String)
}

interface ResumeStore {
    fun load(roomToken: String): Resume?

    fun save(
        roomToken: String,
        resume: Resume,
    )
}

class SyncClientDeps(
    val connect: (SocketListener) -> ProtocolSocket,
    /** Monotonic ms (System.nanoTime / 1e6 on Android; ARCHITECTURE §4.9). */
    val clock: () -> Double,
    val timers: Timers,
    val resumeStore: ResumeStore,
    val audioState: () -> AudioState,
    val visible: () -> Boolean,
    val onChange: () -> Unit,
    /**
     * Prepares a track off-thread (prepareTrack) and calls back on the sync thread; null ignores
     * prepare messages.
     */
    val prepare: ((ServerMessage.Prepare, (PreparedTrack) -> Unit) -> Unit)? = null,
    /** What the player reports about itself (ARCHITECTURE §4.3, §4.6); null before playback exists. */
    val playbackReport: (() -> PlaybackReport)? = null,
)

data class PlaybackReport(
    val presentSource: PresentSource,
    val outputLatencyMs: Double?,
    val positionErrorMs: Double?,
)

sealed interface TrackPreparation {
    data object Preparing : TrackPreparation

    data class Ready(
        val track: PreparedTrack.Ready,
    ) : TrackPreparation

    data class Failed(
        val reason: String,
    ) : TrackPreparation
}

data class JoinParams(
    val roomToken: String,
    val deviceName: String,
    val capabilities: Capabilities,
    val hostToken: String? = null,
)

sealed interface SyncStatus {
    data object Connecting : SyncStatus

    data class Joined(
        val welcome: ServerMessage.Welcome,
    ) : SyncStatus

    data class Error(
        val code: ErrorCode,
        val message: String,
    ) : SyncStatus

    data class Closed(
        val code: Int,
        val reason: String,
    ) : SyncStatus

    data class Failed(
        val message: String,
    ) : SyncStatus
}

class SyncClient(
    private val deps: SyncClientDeps,
    private val join: JoinParams,
) {
    private val scheduler = PingScheduler()
    private val estimator = ClockSyncEstimator()
    private var socket: ProtocolSocket? = null
    private var open = false
    private var pingTimer: Cancellable? = null
    private var reportTimer: Cancellable? = null
    private var stopped = false
    private val trackMap = LinkedHashMap<String, TrackPreparation>()

    /** The shared timeline's current epoch (from the welcome, then each timeline message). */
    var timeline: TimelineEpoch? = null
        private set

    /** Every track the server asked this device to prepare, by track id. */
    val tracks: Map<String, TrackPreparation> get() = trackMap

    var status: SyncStatus = SyncStatus.Connecting
        private set
    var room: RoomSnapshot? = null
        private set
    var invalidFrames = 0
        private set

    /** Latest server-assigned device parameters (volume, mute, correction). */
    var params: ServerMessage.SetDeviceParams? = null
        private set

    val jumpResets: Int get() = estimator.resets

    fun estimate(): ClockEstimate? = estimator.estimate(deps.clock())

    fun start() {
        socket =
            deps.connect(
                object : SocketListener {
                    override fun onOpen() {
                        open = true
                        sendNow(joinMessage())
                        scheduler.start(deps.clock())
                        armPing()
                    }

                    override fun onMessage(text: String) {
                        val t4 = deps.clock()
                        when (val parsed = parseServerMessage(text)) {
                            is ParseResult.Ok -> onServerMessage(parsed.message, t4)
                            is ParseResult.Err -> invalidFrames++
                        }
                    }

                    override fun onClosed(
                        code: Int,
                        reason: String,
                    ) {
                        open = false
                        stopTimers()
                        if (status !is SyncStatus.Error) setStatus(SyncStatus.Closed(code, reason))
                    }

                    override fun onFailure(message: String) {
                        open = false
                        stopTimers()
                        if (status !is SyncStatus.Error) setStatus(SyncStatus.Failed(message))
                    }
                },
            )
    }

    /** After a discontinuity (screen back on, app resumed): converge again fast. */
    fun resync() {
        scheduler.burst(deps.clock())
        armPing()
    }

    fun send(message: ClientMessage) = sendNow(message)

    fun stop() {
        stopped = true
        stopTimers()
        socket?.close(1000, "left")
        open = false
    }

    private fun joinMessage() =
        ClientMessage.Join(
            roomToken = join.roomToken,
            deviceName = join.deviceName,
            capabilities = join.capabilities,
            hostToken = join.hostToken,
            resume = deps.resumeStore.load(join.roomToken),
        )

    private fun onServerMessage(
        message: ServerMessage,
        t4: Double,
    ) {
        when (message) {
            is ServerMessage.Pong -> {
                if (scheduler.onPong(message.seq, t4)) {
                    estimator.addSample(ntpSample(message.t1PerfMs, message.t2ServerMs, message.t3ServerMs, t4))
                    deps.onChange()
                }
                armPing()
            }

            is ServerMessage.Welcome -> {
                deps.resumeStore.save(join.roomToken, Resume(message.deviceId, message.resumeSecret))
                room = message.room
                message.timeline?.let { timeline = it }
                setStatus(SyncStatus.Joined(message))
                armReport()
            }

            is ServerMessage.RoomState -> {
                room = message.room
                deps.onChange()
            }

            is ServerMessage.Error -> {
                if (status !is SyncStatus.Joined) setStatus(SyncStatus.Error(message.code, message.message))
            }

            is ServerMessage.SetDeviceParams -> {
                params = message
                deps.onChange()
            }

            is ServerMessage.Prepare -> {
                prepare(message)
            }

            is ServerMessage.Timeline -> {
                val current = timeline
                if (current == null || message.epoch.epochId > current.epochId) {
                    timeline = message.epoch
                    deps.onChange()
                }
            }
        }
    }

    private fun prepare(message: ServerMessage.Prepare) {
        val prepare = deps.prepare ?: return
        when (val existing = trackMap[message.trackId]) {
            TrackPreparation.Preparing -> {
                return
            }

            is TrackPreparation.Ready -> {
                sendReady(existing.track)
                return
            }

            is TrackPreparation.Failed, null -> {
                // (re)try
            }
        }
        trackMap[message.trackId] = TrackPreparation.Preparing
        deps.onChange()
        prepare(message) { result ->
            if (stopped) return@prepare
            when (result) {
                is PreparedTrack.Ready -> {
                    trackMap[message.trackId] = TrackPreparation.Ready(result)
                    sendReady(result)
                }

                is PreparedTrack.Failed -> {
                    trackMap[message.trackId] = TrackPreparation.Failed(result.reason)
                    sendNow(ClientMessage.PrepareFailed(trackId = message.trackId, reason = result.reason.take(200)))
                }
            }
            deps.onChange()
        }
    }

    private fun sendReady(track: PreparedTrack.Ready) {
        sendNow(ClientMessage.Ready(trackId = track.trackId, decodeOffsetSec = track.decodeOffsetSec))
    }

    private fun armPing() {
        pingTimer?.cancel()
        pingTimer = null
        val due = scheduler.nextDueMs() ?: return
        pingTimer =
            deps.timers.schedule(max(0.0, due - deps.clock())) {
                pingTimer = null
                val now = deps.clock()
                if (scheduler.isDue(now) && open) {
                    val seq = scheduler.onSent(now)
                    sendNow(ClientMessage.Ping(seq = seq, t1PerfMs = deps.clock()))
                }
                armPing()
            }
    }

    private fun armReport() {
        reportTimer =
            deps.timers.schedule(REPORT_INTERVAL_MS) {
                reportTimer = null
                sendReport()
                armReport()
            }
    }

    private fun sendReport() {
        val e = estimate() ?: return
        val playback = deps.playbackReport?.invoke() ?: PlaybackReport(PresentSource.None, null, null)
        sendNow(
            ClientMessage.DeviceReport(
                offsetMs = e.offsetMs,
                offsetUncertaintyMs = e.offsetUncertaintyMs,
                rttMs = e.rttFloorMs,
                driftPpm = e.driftPpm,
                presentSource = playback.presentSource,
                outputLatencyMs = playback.outputLatencyMs,
                positionErrorMs = playback.positionErrorMs,
                audioState = deps.audioState(),
                visible = deps.visible(),
            ),
        )
    }

    private fun sendNow(message: ClientMessage) {
        if (open) socket?.send(encode(message))
    }

    private fun setStatus(next: SyncStatus) {
        status = next
        deps.onChange()
    }

    private fun stopTimers() {
        pingTimer?.cancel()
        reportTimer?.cancel()
        pingTimer = null
        reportTimer = null
    }

    private companion object {
        const val REPORT_INTERVAL_MS = 2_000.0
    }
}
