package dev.fortissimo.core.session

import dev.fortissimo.core.protocol.AudioState
import dev.fortissimo.core.protocol.Capabilities
import dev.fortissimo.core.protocol.ClientMessage
import dev.fortissimo.core.protocol.Excerpt
import dev.fortissimo.core.protocol.ParseResult
import dev.fortissimo.core.protocol.Resume
import dev.fortissimo.core.protocol.Role
import dev.fortissimo.core.protocol.RoomSnapshot
import dev.fortissimo.core.protocol.ServerMessage
import dev.fortissimo.core.protocol.TrackFormat
import dev.fortissimo.core.protocol.TrackVariant
import dev.fortissimo.core.protocol.encode
import dev.fortissimo.core.protocol.parseClientMessage
import kotlin.test.Test
import kotlin.test.assertEquals

/** Mirrors the prepare tests in packages/web/src/net/sync-client.test.ts. */
class SyncClientPrepareTest {
    private val track = "a".repeat(64)
    private val prepareMessage =
        ServerMessage.Prepare(
            trackId = track,
            durationSec = 2.0,
            variants = listOf(TrackVariant(TrackFormat.Wav, "/api/t/track.wav", "e".repeat(64), 5)),
            excerpt = Excerpt("/api/t/excerpt.wav", 0.5, 0.25),
        )

    private class Socket : ProtocolSocket {
        val sent = mutableListOf<ClientMessage>()

        override fun send(text: String) {
            val parsed = parseClientMessage(text)
            check(parsed is ParseResult.Ok) { "invalid: $parsed" }
            sent += parsed.message
        }

        override fun close(
            code: Int,
            reason: String,
        ) = Unit
    }

    private class Running(
        val client: SyncClient,
        val socket: Socket,
        val listener: SocketListener,
    )

    private fun start(prepare: (ServerMessage.Prepare, (PreparedTrack) -> Unit) -> Unit): Running {
        val socket = Socket()
        var listener: SocketListener? = null
        val deps =
            SyncClientDeps(
                connect = {
                    listener = it
                    socket
                },
                clock = { 1_000.0 },
                timers =
                    object : Timers {
                        override fun schedule(
                            delayMs: Double,
                            task: () -> Unit,
                        ) = Cancellable {}
                    },
                resumeStore =
                    object : ResumeStore {
                        override fun load(roomToken: String): Resume? = null

                        override fun save(
                            roomToken: String,
                            resume: Resume,
                        ) = Unit
                    },
                audioState = { AudioState.Suspended },
                visible = { true },
                onChange = {},
                prepare = prepare,
            )
        val client =
            SyncClient(
                deps,
                JoinParams("r".repeat(22), "Kitchen", Capabilities(true, true, true, true, true, 48_000, "t")),
            )
        client.start()
        val l = checkNotNull(listener)
        l.onOpen()
        l.onMessage(
            encode(
                ServerMessage.Welcome(
                    deviceId = "dev_00000001",
                    resumeSecret = "s".repeat(22),
                    role = Role.Guest,
                    room = RoomSnapshot("K7QX2", null, emptyList(), emptyList()),
                    timeline = null,
                    serverNowMs = 1.8e12,
                ),
            ),
        )
        return Running(client, socket, l)
    }

    @Test
    fun `prepares each track once, then reports ready with the decode offset`() {
        val calls = mutableListOf<String>()
        var finish: ((PreparedTrack) -> Unit)? = null
        val r =
            start { m, done ->
                calls += m.trackId
                finish = done
            }
        r.listener.onMessage(encode(prepareMessage))
        r.listener.onMessage(encode(prepareMessage))
        assertEquals(listOf(track), calls)
        assertEquals(TrackPreparation.Preparing, r.client.tracks[track])

        checkNotNull(
            finish,
        )(PreparedTrack.Ready(track, TrackFormat.Wav, DecodedAudio(48_000, FloatArray(0)), 0.023, 0.99))
        assertEquals(
            listOf(ClientMessage.Ready(trackId = track, decodeOffsetSec = 0.023)),
            r.socket.sent.filterIsInstance<ClientMessage.Ready>(),
        )

        // asked again (e.g. after a resume): answered from the cache
        r.listener.onMessage(encode(prepareMessage))
        assertEquals(listOf(track), calls)
        assertEquals(
            2,
            r.socket.sent
                .filterIsInstance<ClientMessage.Ready>()
                .size,
        )
    }

    @Test
    fun `reports prepareFailed with the reason`() {
        val r = start { m, done -> done(PreparedTrack.Failed(m.trackId, "network down")) }
        r.listener.onMessage(encode(prepareMessage))
        assertEquals(TrackPreparation.Failed("network down"), r.client.tracks[track])
        assertEquals(
            listOf(ClientMessage.PrepareFailed(trackId = track, reason = "network down")),
            r.socket.sent.filterIsInstance<ClientMessage.PrepareFailed>(),
        )
    }

    @Test
    fun `ignores results that arrive after leaving`() {
        var finish: ((PreparedTrack) -> Unit)? = null
        val r = start { _, done -> finish = done }
        r.listener.onMessage(encode(prepareMessage))
        r.client.stop()
        checkNotNull(finish)(PreparedTrack.Failed(track, "late"))
        assertEquals(TrackPreparation.Preparing, r.client.tracks[track])
        assertEquals(emptyList(), r.socket.sent.filterIsInstance<ClientMessage.PrepareFailed>())
    }

    @Test
    fun `keeps the newest timeline epoch`() {
        val r = start { _, _ -> }

        fun epoch(id: Long) =
            dev.fortissimo.core.protocol.TimelineEpoch
                .Paused(id, track, 1.8e12, id.toDouble())
        r.listener.onMessage(encode(ServerMessage.Timeline(epoch = epoch(5))))
        r.listener.onMessage(encode(ServerMessage.Timeline(epoch = epoch(4))))
        assertEquals(epoch(5), r.client.timeline)
    }
}
