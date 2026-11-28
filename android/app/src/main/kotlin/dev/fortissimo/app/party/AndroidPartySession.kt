package dev.fortissimo.app.party

import android.annotation.SuppressLint
import android.content.Context
import android.content.Intent
import android.media.AudioManager
import android.os.Build
import androidx.core.content.ContextCompat
import androidx.core.content.edit
import dev.fortissimo.core.protocol.AudioState
import dev.fortissimo.core.protocol.Capabilities
import dev.fortissimo.core.protocol.ClientMessage
import dev.fortissimo.core.protocol.HostAction
import dev.fortissimo.core.protocol.Resume
import dev.fortissimo.core.session.Cancellable
import dev.fortissimo.core.session.JoinParams
import dev.fortissimo.core.session.JoinTarget
import dev.fortissimo.core.session.ProtocolSocket
import dev.fortissimo.core.session.ResumeStore
import dev.fortissimo.core.session.SocketListener
import dev.fortissimo.core.session.SyncClient
import dev.fortissimo.core.session.SyncClientDeps
import dev.fortissimo.core.session.Timers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.TimeUnit

/**
 * The real party session. Every SyncClient call and callback runs on one single-threaded executor
 * (SyncClient's contract); the UI only reads [state]. While joined, [SyncService] keeps the process
 * alive with a wake lock and a Wi-Fi low-latency lock.
 */
class AndroidPartySession private constructor(
    private val context: Context,
) : PartySession {
    private val executor: ScheduledExecutorService =
        Executors.newSingleThreadScheduledExecutor { r ->
            Thread(r, "fortissimo-sync").apply {
                priority =
                    Thread.MAX_PRIORITY
            }
        }
    private val http = OkHttpClient.Builder().pingInterval(0, TimeUnit.SECONDS).build()
    private val prefs = context.getSharedPreferences("fortissimo.session", Context.MODE_PRIVATE)
    private val mutable = MutableStateFlow(PartyState())
    private var client: SyncClient? = null

    @Volatile var visible: Boolean = true

    override val state: StateFlow<PartyState> = mutable.asStateFlow()

    override fun createRoom(serverOrigin: String): CreatedRoom {
        val request =
            Request
                .Builder()
                .url("$serverOrigin/api/rooms")
                .post(ByteArray(0).toRequestBody("application/json".toMediaType()))
                .build()
        http.newCall(request).execute().use { response: Response ->
            check(response.isSuccessful) { "the server answered ${response.code}" }
            val body = Json.parseToJsonElement(response.body.string()).jsonObject

            fun field(name: String) = body.getValue(name).jsonPrimitive.content
            return CreatedRoom(JoinTarget(serverOrigin, field("roomToken")), field("code"), field("hostToken"))
        }
    }

    override fun join(
        target: JoinTarget,
        deviceName: String,
        hostToken: String?,
    ) {
        executor.execute {
            client?.stop()
            mutable.value = PartyState(target = target, asHost = hostToken != null)
            val params = JoinParams(target.roomToken, deviceName.take(40), capabilities(), hostToken)
            client = SyncClient(deps(target), params).also { it.start() }
            publish()
        }
        ContextCompat.startForegroundService(context, Intent(context, SyncService::class.java))
    }

    override fun leave() {
        executor.execute {
            client?.stop()
            client = null
            mutable.value = PartyState()
        }
        context.stopService(Intent(context, SyncService::class.java))
    }

    override fun resync() = executor.execute { client?.resync() }

    override fun hostAction(action: HostAction) =
        executor.execute {
            client?.send(ClientMessage.HostActionMessage(action = action))
        }

    override fun rename(deviceName: String) =
        executor.execute {
            client?.send(ClientMessage.UpdateDevice(deviceName = deviceName.take(40)))
        }

    private fun publish() {
        val c = client ?: return
        mutable.value =
            mutable.value.copy(
                status = c.status,
                room = c.room,
                estimate = c.estimate(),
                jumpResets = c.jumpResets,
                invalidFrames = c.invalidFrames,
                params = c.params,
            )
    }

    private fun deps(target: JoinTarget) =
        SyncClientDeps(
            connect = { listener -> OkHttpProtocolSocket(http, target.webSocketUrl(), listener, executor) },
            clock = { System.nanoTime() / 1e6 },
            timers =
                object : Timers {
                    override fun schedule(
                        delayMs: Double,
                        task: () -> Unit,
                    ): Cancellable {
                        val future = executor.schedule(task, (delayMs * 1000).toLong(), TimeUnit.MICROSECONDS)
                        return Cancellable { future.cancel(false) }
                    }
                },
            resumeStore =
                object : ResumeStore {
                    override fun load(roomToken: String): Resume? {
                        val id = prefs.getString("$roomToken.id", null) ?: return null
                        val secret = prefs.getString("$roomToken.secret", null) ?: return null
                        return Resume(id, secret)
                    }

                    override fun save(
                        roomToken: String,
                        resume: Resume,
                    ) {
                        prefs.edit {
                            putString("$roomToken.id", resume.deviceId)
                            putString("$roomToken.secret", resume.resumeSecret)
                        }
                    }
                },
            audioState = { AudioState.Suspended }, // no playback until M11
            visible = { visible },
            onChange = ::publish,
        )

    private fun capabilities(): Capabilities {
        val audio = context.getSystemService(AudioManager::class.java)
        val version = context.packageManager.getPackageInfo(context.packageName, 0).versionName ?: "?"
        return Capabilities(
            audioWorklet = false,
            wakeLock = true,
            getOutputTimestamp = true,
            outputLatency = true,
            crossOriginIsolated = false,
            sampleRateHz =
                audio.getProperty(AudioManager.PROPERTY_OUTPUT_SAMPLE_RATE)?.toLongOrNull()?.takeIf {
                    it in
                        8_000..384_000
                },
            userAgent =
                "Fortissimo-Android/$version (${Build.MANUFACTURER} ${Build.MODEL}; Android ${Build.VERSION.RELEASE})"
                    .take(
                        512,
                    ),
        )
    }

    companion object {
        // Holds only the application context (see get()), which lives as long as the process.
        @SuppressLint("StaticFieldLeak")
        @Volatile
        private var instance: AndroidPartySession? = null

        fun get(context: Context): AndroidPartySession =
            instance ?: synchronized(this) {
                instance ?: AndroidPartySession(context.applicationContext).also { instance = it }
            }
    }
}

/** OkHttp WebSocket behind SyncClient's socket interface; callbacks hop onto the session's executor. */
private class OkHttpProtocolSocket(
    http: OkHttpClient,
    url: String,
    private val listener: SocketListener,
    private val executor: ScheduledExecutorService,
) : ProtocolSocket {
    private val socket: WebSocket =
        http.newWebSocket(
            Request.Builder().url(url).build(),
            object : WebSocketListener() {
                override fun onOpen(
                    webSocket: WebSocket,
                    response: Response,
                ) = executor.execute { listener.onOpen() }

                override fun onMessage(
                    webSocket: WebSocket,
                    text: String,
                ) = executor.execute { listener.onMessage(text) }

                override fun onClosing(
                    webSocket: WebSocket,
                    code: Int,
                    reason: String,
                ) {
                    webSocket.close(code, null)
                }

                override fun onClosed(
                    webSocket: WebSocket,
                    code: Int,
                    reason: String,
                ) = executor.execute { listener.onClosed(code, reason) }

                override fun onFailure(
                    webSocket: WebSocket,
                    t: Throwable,
                    response: Response?,
                ) = executor.execute { listener.onFailure(t.message ?: t.javaClass.simpleName) }
            },
        )

    override fun send(text: String) {
        socket.send(text)
    }

    override fun close(
        code: Int,
        reason: String,
    ) {
        socket.close(code, reason)
    }
}
