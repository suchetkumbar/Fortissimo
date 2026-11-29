package dev.fortissimo.core.session

import dev.fortissimo.core.protocol.AudioState
import dev.fortissimo.core.protocol.Capabilities
import dev.fortissimo.core.protocol.ClientMessage
import dev.fortissimo.core.protocol.ErrorCode
import dev.fortissimo.core.protocol.ParseResult
import dev.fortissimo.core.protocol.Resume
import dev.fortissimo.core.protocol.Role
import dev.fortissimo.core.protocol.RoomSnapshot
import dev.fortissimo.core.protocol.ServerMessage
import dev.fortissimo.core.protocol.encode
import dev.fortissimo.core.protocol.parseClientMessage
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertNotNull
import kotlin.test.assertTrue

/** Mirrors packages/web/src/net/sync-client.test.ts. */
class SyncClientTest {
    private class FakeSocket : ProtocolSocket {
        val sent = mutableListOf<ClientMessage>()
        var closed: Pair<Int, String>? = null

        override fun send(text: String) {
            val parsed = parseClientMessage(text)
            check(parsed is ParseResult.Ok) { "client sent an invalid message: $parsed" }
            sent += parsed.message
        }

        override fun close(
            code: Int,
            reason: String,
        ) {
            closed = code to reason
        }
    }

    private class Harness {
        var nowMs = 1_000.0
        private var timers = mutableListOf<Triple<Double, Int, () -> Unit>>()
        private var nextId = 0
        val sockets = mutableListOf<Pair<FakeSocket, SocketListener>>()
        val resumes = mutableMapOf<String, Resume>()
        var changes = 0
        var jitter = 1.0

        val deps =
            SyncClientDeps(
                connect = { listener ->
                    FakeSocket().also { sockets += it to listener }
                },
                clock = { nowMs },
                timers =
                    object : Timers {
                        override fun schedule(
                            delayMs: Double,
                            task: () -> Unit,
                        ): Cancellable {
                            val id = nextId++
                            timers += Triple(nowMs + delayMs, id, task)
                            return Cancellable { timers.removeAll { it.second == id } }
                        }
                    },
                resumeStore =
                    object : ResumeStore {
                        override fun load(roomToken: String) = resumes[roomToken]

                        override fun save(
                            roomToken: String,
                            resume: Resume,
                        ) {
                            resumes[roomToken] = resume
                        }
                    },
                audioState = { AudioState.Suspended },
                visible = { true },
                onChange = { changes++ },
                random = { jitter },
            )

        fun advance(ms: Double) {
            val end = nowMs + ms
            while (true) {
                val next = timers.filter { it.first <= end }.minByOrNull { it.first } ?: break
                nowMs = next.first
                timers.remove(next)
                next.third()
            }
            nowMs = end
        }

        fun socket(i: Int = 0) = sockets[i].first

        fun listener(i: Int = 0) = sockets[i].second

        fun receive(
            message: ServerMessage,
            i: Int = 0,
        ) = listener(i).onMessage(encode(message))
    }

    private val caps = Capabilities(true, true, true, true, true, 48_000, "test")
    private val room = RoomSnapshot("K7QX2", null, emptyList(), emptyList())
    private val roomToken = "r".repeat(22)
    private val join = JoinParams(roomToken, "Kitchen", caps)

    private fun welcome(deviceId: String = "dev_00000001") =
        ServerMessage.Welcome(
            deviceId = deviceId,
            resumeSecret = "s".repeat(22),
            role = Role.Guest,
            room = room,
            timeline = null,
            serverNowMs = 1.8e12,
        )

    @Test
    fun `joins on open with the device name and capabilities`() {
        val h = Harness()
        SyncClient(h.deps, join).start()
        h.listener().onOpen()
        val first = assertIs<ClientMessage.Join>(h.socket().sent.first())
        assertEquals("Kitchen", first.deviceName)
        assertEquals(roomToken, first.roomToken)
    }

    @Test
    fun `becomes joined on welcome and remembers how to resume`() {
        val h = Harness()
        val client = SyncClient(h.deps, join)
        client.start()
        h.listener().onOpen()
        h.receive(welcome())
        assertIs<SyncStatus.Joined>(client.status)
        assertTrue(h.changes > 0)

        SyncClient(h.deps, join).start()
        h.listener(1).onOpen()
        val again = assertIs<ClientMessage.Join>(h.socket(1).sent.first())
        assertEquals(Resume("dev_00000001", "s".repeat(22)), again.resume)
    }

    @Test
    fun `pings with the core cadence and estimates the offset from pongs`() {
        val h = Harness()
        val client = SyncClient(h.deps, join)
        client.start()
        h.listener().onOpen()
        h.receive(welcome())
        repeat(100) {
            h.advance(10.0)
            val pings = h.socket().sent.filterIsInstance<ClientMessage.Ping>()
            h.socket().sent.clear()
            for (ping in pings) {
                h.advance(2.0)
                val t2 = (ping.t1PerfMs + h.nowMs) / 2 + 5_000
                h.receive(
                    ServerMessage.Pong(seq = ping.seq, t1PerfMs = ping.t1PerfMs, t2ServerMs = t2, t3ServerMs = t2),
                )
            }
        }
        val estimate = assertNotNull(client.estimate())
        assertEquals(5_000.0, estimate.offsetMs, 1e-6)
    }

    @Test
    fun `reports device health every 2 s once it has an estimate`() {
        val h = Harness()
        val client = SyncClient(h.deps, join)
        client.start()
        h.listener().onOpen()
        h.receive(welcome())
        val answered = mutableSetOf<Long>()
        repeat(500) {
            h.advance(10.0)
            for (ping in h.socket().sent.filterIsInstance<ClientMessage.Ping>()) {
                if (answered.add(ping.seq)) {
                    val t = ping.t1PerfMs + 1
                    h.receive(
                        ServerMessage.Pong(seq = ping.seq, t1PerfMs = ping.t1PerfMs, t2ServerMs = t, t3ServerMs = t),
                    )
                }
            }
        }
        val reports = h.socket().sent.filterIsInstance<ClientMessage.DeviceReport>()
        assertTrue(reports.size in 2..3, "reports: ${reports.size}")
        assertEquals(AudioState.Suspended, reports.first().audioState)
    }

    @Test
    fun `turns protocol errors and closes into a readable status`() {
        val h = Harness()
        val client = SyncClient(h.deps, join)
        client.start()
        h.listener().onOpen()
        h.receive(ServerMessage.Error(code = ErrorCode.RoomNotFound, message = "no such room", refType = "join"))
        assertEquals(SyncStatus.Error(ErrorCode.RoomNotFound, "no such room"), client.status)
        h.listener().onClosed(4404, "room not found")
        assertEquals(SyncStatus.Error(ErrorCode.RoomNotFound, "no such room"), client.status)

        val other = SyncClient(h.deps, join)
        other.start()
        h.listener(1).onOpen()
        h.receive(welcome(), 1)
        h.listener(1).onClosed(4001, "room closed")
        assertEquals(SyncStatus.Closed(4001, "room closed"), other.status)
    }

    @Test
    fun `reports a connection failure`() {
        val h = Harness()
        val client = SyncClient(h.deps, join)
        client.start()
        h.listener().onFailure("certificate not trusted")
        assertEquals(SyncStatus.Failed("certificate not trusted"), client.status)
    }

    @Test
    fun `ignores frames that fail validation`() {
        val h = Harness()
        val client = SyncClient(h.deps, join)
        client.start()
        h.listener().onOpen()
        h.listener().onMessage("""{"v":1,"type":"welcome"}""")
        assertEquals(SyncStatus.Connecting, client.status)
        assertEquals(1, client.invalidFrames)
    }

    @Test
    fun `stops timers and closes the socket on stop`() {
        val h = Harness()
        val client = SyncClient(h.deps, join)
        client.start()
        h.listener().onOpen()
        client.stop()
        assertEquals(1000, h.socket().closed?.first)
        val before = h.socket().sent.size
        h.advance(5_000.0)
        assertEquals(before, h.socket().sent.size)
    }

    @Test
    fun `keeps the latest room state and lets the host send actions`() {
        val h = Harness()
        val client = SyncClient(h.deps, join)
        client.start()
        h.listener().onOpen()
        h.receive(welcome())
        h.receive(ServerMessage.RoomState(room = room.copy(code = "ZZZZZ")))
        assertEquals("ZZZZZ", client.room?.code)
        client.send(ClientMessage.UpdateDevice(deviceName = "Lounge"))
        assertIs<ClientMessage.UpdateDevice>(h.socket().sent.last())
    }

    @Test
    fun `reconnects with backoff after an unexpected drop, resuming the same device`() {
        val h = Harness()
        val client = SyncClient(h.deps, join)
        client.start()
        h.listener().onOpen()
        h.receive(welcome())
        h.listener().onFailure("software caused connection abort")
        assertEquals(SyncStatus.Reconnecting(1), client.status)
        h.advance(499.0)
        assertEquals(1, h.sockets.size)
        h.advance(1.0)
        assertEquals(2, h.sockets.size)
        h.listener(1).onFailure("network unreachable")
        assertEquals(SyncStatus.Reconnecting(2), client.status)
        h.advance(999.0)
        assertEquals(2, h.sockets.size)
        h.advance(1.0)
        h.listener(2).onOpen()
        val rejoin = assertIs<ClientMessage.Join>(h.socket(2).sent.first())
        assertEquals(Resume("dev_00000001", "s".repeat(22)), rejoin.resume)
        h.receive(welcome(), 2)
        assertIs<SyncStatus.Joined>(client.status)
        h.listener(2).onClosed(1012, "restart") // a successful join reset the backoff
        h.advance(500.0)
        assertEquals(4, h.sockets.size)
    }

    @Test
    fun `does not retry when retrying cannot help, or before it ever joined`() {
        for (code in listOf(1000, 4000, 4001, 4403, 4404, 4409)) {
            val h = Harness()
            val client = SyncClient(h.deps, join)
            client.start()
            h.listener().onOpen()
            h.receive(welcome())
            h.listener().onClosed(code, "x")
            assertEquals(SyncStatus.Closed(code, "x"), client.status)
            h.advance(60_000.0)
            assertEquals(1, h.sockets.size, "code $code")
        }
        val h = Harness()
        val client = SyncClient(h.deps, join)
        client.start()
        h.listener().onFailure("refused")
        assertEquals(SyncStatus.Failed("refused"), client.status)
    }

    @Test
    fun `drops a socket that went silent and ignores it afterwards`() {
        val h = Harness()
        h.jitter = 0.0
        val client = SyncClient(h.deps, join)
        client.start()
        h.listener().onOpen()
        h.receive(welcome())
        h.advance(5_200.0) // pings go out, no pongs come back
        assertEquals(4100, h.socket().closed?.first)
        assertEquals(SyncStatus.Reconnecting(1), client.status)
        h.receive(welcome("dev_99999999")) // late frames from the dead socket
        h.listener().onClosed(1006, "")
        assertEquals(SyncStatus.Reconnecting(1), client.status)
        h.advance(250.0)
        assertEquals(2, h.sockets.size)
    }

    @Test
    fun `reconnects at once when the network comes back or goes away`() {
        val h = Harness()
        val client = SyncClient(h.deps, join)
        client.start()
        h.listener().onOpen()
        h.receive(welcome())
        client.reconnectNow() // healthy: nothing to do
        assertEquals(1, h.sockets.size)
        client.networkLost()
        assertEquals(SyncStatus.Reconnecting(1), client.status)
        client.reconnectNow()
        assertEquals(2, h.sockets.size)
        h.advance(10_000.0) // the cancelled backoff timer does not open a third
        assertEquals(2, h.sockets.size)
        client.stop()
    }
}
