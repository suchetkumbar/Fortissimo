package dev.fortissimo.app.party

import android.annotation.SuppressLint
import android.content.Context
import android.content.Intent
import android.media.AudioManager
import android.net.ConnectivityManager
import android.os.Build
import androidx.core.content.ContextCompat
import androidx.core.content.edit
import dev.fortissimo.core.playback.PlaybackController
import dev.fortissimo.core.playback.PlaybackDeps
import dev.fortissimo.core.protocol.AudioState
import dev.fortissimo.core.protocol.Capabilities
import dev.fortissimo.core.protocol.ClientMessage
import dev.fortissimo.core.protocol.HostAction
import dev.fortissimo.core.protocol.Resume
import dev.fortissimo.core.session.Cancellable
import dev.fortissimo.core.session.JoinParams
import dev.fortissimo.core.session.JoinTarget
import dev.fortissimo.core.session.PlaybackReport
import dev.fortissimo.core.session.ProtocolSocket
import dev.fortissimo.core.session.ResumeStore
import dev.fortissimo.core.session.SocketListener
import dev.fortissimo.core.session.SyncClient
import dev.fortissimo.core.session.SyncClientDeps
import dev.fortissimo.core.session.Timers
import dev.fortissimo.core.session.TrackPreparation
import dev.fortissimo.core.session.prepareTrack
import dev.fortissimo.engine.AudioEngine
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.MultipartBody
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.BufferedSink
import okio.source
import java.io.File
import java.io.IOException
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.ScheduledFuture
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

    /** Uploads wait for the server's transcode; downloads may be tens of MB on party Wi-Fi. */
    private val transfers =
        http
            .newBuilder()
            .readTimeout(5, TimeUnit.MINUTES)
            .writeTimeout(5, TimeUnit.MINUTES)
            .build()

    /** Downloads and decodes, one track at a time, off the sync thread. */
    private val trackWorker = Executors.newSingleThreadExecutor { r -> Thread(r, "fortissimo-tracks") }
    private val tracksDir = File(context.cacheDir, "tracks")

    @Volatile private var hostToken: String? = null
    private val prefs = context.getSharedPreferences("fortissimo.session", Context.MODE_PRIVATE)
    private val mutable = MutableStateFlow(PartyState())
    private var client: SyncClient? = null

    /** Playback: the native engine, its adapter and the controller; only touched on [executor]. */
    private var audio: AudioEngine? = null
    private var audioRunning = false
    private var output: OboePlaybackEngine? = null
    private var player: PlaybackController? = null
    private var playerTick: ScheduledFuture<*>? = null

    /** Who has the audio output; only touched on [executor]. */
    private var focus = AudioFocus.Full
    private val focusKeeper =
        AudioFocusKeeper(context.getSystemService(AudioManager::class.java)) { change ->
            executor.execute {
                focus = change
                publish()
            }
        }
    private val network =
        NetworkWatcher(
            context.getSystemService(ConnectivityManager::class.java),
            onLost = { executor.execute { client?.networkLost() } },
            onAvailable = { executor.execute { client?.reconnectNow() } },
        )

    @Volatile var visible: Boolean = true

    override val state: StateFlow<PartyState> = mutable.asStateFlow()

    override fun createRoom(serverOrigin: String): CreatedRoom {
        http.newCall(createRoomRequest(serverOrigin)).execute().use { response: Response ->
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
            this.hostToken = hostToken
            trackWorker.execute { tracksDir.deleteRecursively() }
            mutable.value = PartyState(target = target, asHost = hostToken != null)
            val params = JoinParams(target.roomToken, deviceName.take(40), capabilities(), hostToken)
            stopPlayback()
            client = SyncClient(deps(target), params).also { it.start() }
            startPlayback()
            network.start()
            publish()
        }
        ContextCompat.startForegroundService(context, Intent(context, SyncService::class.java))
    }

    override fun leave() {
        executor.execute {
            network.stop()
            stopPlayback()
            client?.stop()
            client = null
            hostToken = null
            mutable.value = PartyState()
            trackWorker.execute { tracksDir.deleteRecursively() }
        }
        context.stopService(Intent(context, SyncService::class.java))
    }

    override fun resync() = executor.execute { client?.resync() }

    override fun reclaimAudio() = executor.execute { if (player != null) focusKeeper.request() }

    override fun hostAction(action: HostAction) =
        executor.execute {
            client?.send(ClientMessage.HostActionMessage(action = action))
        }

    override fun rename(deviceName: String) =
        executor.execute {
            client?.send(ClientMessage.UpdateDevice(deviceName = deviceName.take(40)))
        }

    override fun uploadTrack(upload: TrackUpload): UploadResult {
        val target = mutable.value.target ?: return UploadResult.Failed("not in a party")
        val token = hostToken ?: return UploadResult.Failed("only the host can add tracks")
        val file =
            object : RequestBody() {
                override fun contentType() = "application/octet-stream".toMediaType()

                override fun contentLength() = upload.sizeBytes ?: -1L

                override fun writeTo(sink: BufferedSink) {
                    upload.open().source().use { sink.writeAll(it) }
                }
            }
        val body =
            MultipartBody
                .Builder()
                .setType(MultipartBody.FORM)
                .addFormDataPart("file", upload.name, file)
                .build()
        val request =
            Request
                .Builder()
                .url("${target.origin}/api/rooms/${target.roomToken}/tracks")
                .header("Authorization", "Bearer $token")
                .post(body)
                .build()
        return try {
            transfers.newCall(request).execute().use { response ->
                val json = runCatching { Json.parseToJsonElement(response.body.string()).jsonObject }.getOrNull()
                when {
                    response.isSuccessful -> {
                        UploadResult.Added(json?.get("title")?.jsonPrimitive?.content ?: upload.name)
                    }

                    response.code == 413 -> {
                        UploadResult.Failed("the file is too large")
                    }

                    response.code == 415 -> {
                        UploadResult.Failed("that file isn't audio the server can read")
                    }

                    else -> {
                        UploadResult.Failed("the server answered ${response.code}")
                    }
                }
            }
        } catch (error: IOException) {
            UploadResult.Failed(error.message ?: "network error")
        }
    }

    private fun startPlayback() {
        val engine = AudioEngine()
        audioRunning = engine.start()
        focusKeeper.request()
        val adapter = OboePlaybackEngine(engine)
        audio = engine
        output = adapter
        player =
            PlaybackController(
                adapter,
                PlaybackDeps(
                    perfNowMs = { System.nanoTime() / 1e6 },
                    syncMap = { client?.estimate()?.map },
                    correctionMs = { client?.params?.correctionMs ?: 0.0 },
                    track = { id ->
                        val ready = client?.tracks?.get(id) as? TrackPreparation.Ready
                        val decoded = ready?.track?.audio as? DecodedTrackFile
                        if (ready == null ||
                            decoded == null
                        ) {
                            null
                        } else {
                            adapter.register(id, decoded, ready.track.decodeOffsetSec)
                        }
                    },
                ),
            )
        playerTick =
            executor.scheduleWithFixedDelay(::tickPlayer, PLAYER_TICK_MS, PLAYER_TICK_MS, TimeUnit.MILLISECONDS)
    }

    private fun tickPlayer() {
        val c = client ?: return
        val p = player ?: return
        val params = c.params
        val hostGain = if (params?.muted == true) 0f else (params?.gain ?: 1.0).toFloat()
        audio?.setPlayerGain(hostGain * focusGain(focus))
        c.timeline?.let(p::setEpoch)
        p.tick()
        publish()
    }

    /** Stops the player; frees the engine once the fade has played out. */
    private fun stopPlayback() {
        playerTick?.cancel(false)
        playerTick = null
        if (player != null) focusKeeper.abandon()
        focus = AudioFocus.Full
        player?.stop()
        player = null
        val engine = audio ?: return
        val adapter = output
        audio = null
        output = null
        audioRunning = false
        executor.schedule({
            adapter?.releaseAll()
            engine.stop()
            engine.close()
        }, RELEASE_AFTER_MS, TimeUnit.MILLISECONDS)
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
                tracks = c.tracks.toMap(),
                timeline = c.timeline,
                playing = player?.playing == true,
                positionErrorMs = player?.positionErrorMs,
                audioFocus = focus,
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
            audioState = {
                when {
                    !audioRunning -> AudioState.Suspended
                    focus == AudioFocus.TransientLoss || focus == AudioFocus.Lost -> AudioState.Interrupted
                    else -> AudioState.Running
                }
            },
            visible = { visible },
            onChange = ::publish,
            playbackReport = {
                PlaybackReport(
                    presentSource = player?.presentSource ?: dev.fortissimo.core.protocol.PresentSource.None,
                    outputLatencyMs = audio?.latencyMillis(),
                    positionErrorMs = player?.positionErrorMs,
                )
            },
            prepare = { message, done ->
                trackWorker.execute {
                    val source = AndroidTrackSource(transfers, target, File(tracksDir, message.trackId))
                    val result = prepareTrack(message, source)
                    executor.execute { done(result) }
                }
            },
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
        private const val PLAYER_TICK_MS = 250L

        /** Longer than any fade the player uses, so the audio thread is done with the sources. */
        private const val RELEASE_AFTER_MS = 500L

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

/** POST /api/rooms. The body is `{}`: the server rejects an empty body labelled as JSON (400). */
internal fun createRoomRequest(serverOrigin: String): Request =
    Request
        .Builder()
        .url("$serverOrigin/api/rooms")
        .post("{}".toRequestBody("application/json".toMediaType()))
        .build()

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
