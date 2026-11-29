package dev.fortissimo.app.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Slider
import androidx.compose.material3.SliderState
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import dev.fortissimo.app.devicecheck.ClockProbe
import dev.fortissimo.app.party.AudioFocus
import dev.fortissimo.app.party.PartySession
import dev.fortissimo.app.party.PartyState
import dev.fortissimo.app.party.TrackUpload
import dev.fortissimo.app.party.UploadResult
import dev.fortissimo.app.party.audioFocusText
import dev.fortissimo.app.party.connectionProblem
import dev.fortissimo.app.party.nowPlayingText
import dev.fortissimo.app.party.statusText
import dev.fortissimo.app.party.tracksText
import dev.fortissimo.core.playback.positionAt
import dev.fortissimo.core.protocol.AudioState
import dev.fortissimo.core.protocol.HostAction
import dev.fortissimo.core.protocol.QueueEntry
import dev.fortissimo.core.protocol.Role
import dev.fortissimo.core.protocol.RoomDevice
import dev.fortissimo.core.protocol.TimelineEpoch
import dev.fortissimo.core.session.joinLinkProblem
import dev.fortissimo.core.session.normalizeServerAddress
import dev.fortissimo.core.session.parseJoinLink
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.util.Locale

@Composable
private fun ScreenColumn(content: @Composable () -> Unit) {
    Column(
        modifier =
            Modifier
                .fillMaxSize()
                .safeDrawingPadding()
                .verticalScroll(rememberScrollState())
                .padding(FortissimoSizes.screenPadding),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) { content() }
}

@Composable
private fun Back(onBack: () -> Unit) {
    TextButton(onClick = onBack, modifier = Modifier.heightIn(min = FortissimoSizes.touchTarget)) { Text("← Back") }
}

/** Shared by guests and the host once in a room: status, details overlay, leave. */
@Composable
private fun InParty(
    state: PartyState,
    clockProbe: ClockProbe,
    leaveLabel: String,
    onLeave: () -> Unit,
    onReclaimAudio: () -> Unit,
) {
    var details by rememberSaveable { mutableStateOf(false) }
    val joined = state.estimate != null
    Panel(
        legend = "Sync",
        trailing = { Led(lit = joined, color = if (joined) FortissimoColors.ok else FortissimoColors.warn) },
    ) {
        Text(
            statusText(state),
            style = MaterialTheme.typography.titleMedium,
            modifier = Modifier.testTag("sync-status"),
        )
        SyncMeter(state.estimate?.let { 2 * it.offsetUncertaintyMs }, label = "Clock", legend = "Clock")
        if (state.playing) SyncMeter(state.positionErrorMs, label = "Playback", legend = "Play")
        nowPlayingText(state)?.let {
            Text(
                it,
                style = MaterialTheme.typography.titleMedium,
                color = FortissimoColors.accent,
                modifier = Modifier.testTag("now-playing"),
            )
        }
        tracksText(state)?.let {
            Text(it, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.testTag("tracks-status"))
        }
        audioFocusText(state)?.let {
            Text(it, color = FortissimoColors.warn, modifier = Modifier.testTag("audio-focus"))
            if (state.audioFocus == AudioFocus.Lost) {
                Button(onClick = onReclaimAudio, modifier = Modifier.heightIn(min = FortissimoSizes.touchTarget)) {
                    Text("Play here")
                }
            }
        }
        TextButton(onClick = { details = !details }, modifier = Modifier.heightIn(min = FortissimoSizes.touchTarget)) {
            Text(if (details) "Hide details" else "Show details")
        }
        if (details) SyncOverlay(state, clockProbe)
    }
    OutlinedButton(onClick = onLeave, modifier = Modifier.fillMaxWidth().heightIn(min = FortissimoSizes.touchTarget)) {
        Text(leaveLabel)
    }
}

@Composable
fun JoinScreen(
    session: PartySession,
    clockProbe: ClockProbe,
    initialLink: String,
    defaultName: String,
    onBack: () -> Unit,
) {
    val state by session.state.collectAsState()
    var link by rememberSaveable { mutableStateOf(initialLink) }
    var name by rememberSaveable { mutableStateOf(defaultName) }
    val target = parseJoinLink(link)
    // reads the link and name as they are when permissions are settled (the screen may be rebuilt meanwhile)
    val join =
        rememberPartyPermissions {
            parseJoinLink(link)?.let { session.join(it, name.trim().ifEmpty { defaultName }) }
        }

    ScreenColumn {
        Back(onBack)
        if (state.target == null) {
            Text("Join a party", style = MaterialTheme.typography.headlineMedium)
            Panel(legend = "Party link") {
                Text(
                    "Scan the host's QR code with your camera and tap \"Open in the Fortissimo app\", or paste the party link here.",
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                OutlinedTextField(
                    value = link,
                    onValueChange = { link = it },
                    label = { Text("Party link") },
                    isError = link.isNotBlank() && target == null,
                    supportingText = { joinLinkProblem(link)?.let { Text(it) } },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                )
                OutlinedTextField(
                    value = name,
                    onValueChange = { name = it.take(40) },
                    label = { Text("Name for this phone") },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                )
                Button(
                    onClick = join,
                    enabled = target != null,
                    modifier = Modifier.fillMaxWidth().heightIn(min = 80.dp),
                ) { Text("Join", style = MaterialTheme.typography.headlineSmall) }
            }
        } else {
            Text(
                state.room?.code?.let { "Party $it" } ?: "Joining…",
                style = MaterialTheme.typography.headlineMedium,
            )
            InParty(state, clockProbe, "Leave the party", session::leave, session::reclaimAudio)
        }
    }
}

@Composable
fun HostScreen(
    session: PartySession,
    clockProbe: ClockProbe,
    initialServer: String,
    onServerChosen: (String) -> Unit,
    defaultName: String,
    onBack: () -> Unit,
    /** Opens the system file picker; replaced in tests. */
    trackPicker: @Composable (onPicked: (List<TrackUpload>) -> Unit) -> () -> Unit = { rememberTrackPicker(it) },
) {
    val state by session.state.collectAsState()
    var uploadStatus by remember { mutableStateOf<String?>(null) }
    var uploading by remember { mutableStateOf(false) }
    var server by rememberSaveable { mutableStateOf(initialServer) }
    var code by rememberSaveable { mutableStateOf<String?>(null) }
    var creating by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()
    val origin = normalizeServerAddress(server)
    val create =
        rememberPartyPermissions {
            val chosen = normalizeServerAddress(server) ?: return@rememberPartyPermissions
            creating = true
            error = null
            scope.launch {
                try {
                    val room = withContext(Dispatchers.IO) { session.createRoom(chosen) }
                    onServerChosen(chosen)
                    code = room.code
                    session.join(room.target, defaultName, hostToken = room.hostToken)
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Exception) {
                    error = "Couldn't create a room: ${connectionProblem(e.message ?: e.javaClass.simpleName)}"
                } finally {
                    creating = false
                }
            }
        }
    val hosting = state.target != null && state.asHost

    ScreenColumn {
        Back(onBack)
        if (!hosting) {
            Text("Host a party", style = MaterialTheme.typography.headlineMedium)
            Panel(legend = "Server") {
                Text(
                    "Start the Fortissimo server on a laptop on this Wi-Fi (pnpm dev) and enter the address " +
                        "it prints, e.g. 192.168.1.23:5173.",
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                OutlinedTextField(
                    value = server,
                    onValueChange = { server = it },
                    label = { Text("Server address") },
                    isError = server.isNotBlank() && origin == null,
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                )
                Button(
                    onClick = create,
                    enabled = origin != null && !creating,
                    modifier = Modifier.fillMaxWidth().heightIn(min = FortissimoSizes.touchTarget),
                ) { Text(if (creating) "Creating…" else "Create party") }
                error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
            }
        } else {
            val target = state.target
            val roomCode = state.room?.code ?: code
            Text(roomCode?.let { "Party $it" } ?: "Starting…", style = MaterialTheme.typography.headlineMedium)
            if (target != null) {
                Panel(legend = "Invite") {
                    Column(horizontalAlignment = Alignment.CenterHorizontally, modifier = Modifier.fillMaxWidth()) {
                        QrCode(target.webLink(), size = 220.dp)
                        Text(
                            target.webLink(),
                            fontFamily = ReadoutFamily,
                            fontSize = 12.sp,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            modifier = Modifier.padding(top = 10.dp),
                        )
                    }
                }
            }
            val pickTracks =
                trackPicker { uploads ->
                    if (uploads.isEmpty()) return@trackPicker
                    uploading = true
                    scope.launch {
                        val failures = mutableListOf<String>()
                        uploads.forEachIndexed { i, upload ->
                            uploadStatus = "Adding ${i + 1} of ${uploads.size}: ${upload.name}…"
                            val result = withContext(Dispatchers.IO) { session.uploadTrack(upload) }
                            if (result is UploadResult.Failed) failures += "${upload.name}: ${result.message}"
                        }
                        uploadStatus =
                            if (failures.isEmpty()) {
                                "Added ${uploads.size} ${if (uploads.size == 1) "track" else "tracks"}"
                            } else {
                                "Couldn't add " + failures.joinToString("; ")
                            }
                        uploading = false
                    }
                }
            Transport(state, session::hostAction)
            Panel(legend = "Music") {
                OutlinedButton(
                    onClick = pickTracks,
                    enabled = !uploading,
                    modifier = Modifier.fillMaxWidth().heightIn(min = FortissimoSizes.touchTarget),
                ) { Text(if (uploading) "Adding tracks…" else "Add tracks") }
                uploadStatus?.let {
                    Text(
                        it,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.testTag("upload-status"),
                    )
                }
                TrackQueue(state.room?.queue.orEmpty(), state.room?.devices.orEmpty(), state.timeline, onPlay = {
                    session.hostAction(HostAction.Play(trackId = it))
                })
                SyncTestButton(state, session::hostAction)
            }
            DeviceList(state.room?.devices.orEmpty(), session::hostAction)
            InParty(state, clockProbe, "End the party", {
                session.hostAction(HostAction.CloseRoom)
                session.leave()
            }, session::reclaimAudio)
        }
    }
}

/** Play/pause and skip for the whole room (host controls live only in the app, D-027). */
@Composable
private fun Transport(
    state: PartyState,
    onAction: (HostAction) -> Unit,
) {
    if (state.room?.queue.isNullOrEmpty()) return
    val playing = state.timeline is TimelineEpoch.Playing
    Panel(legend = "Transport") {
        SeekBar(state, onAction)
        Row(
            horizontalArrangement = Arrangement.SpaceEvenly,
            verticalAlignment = Alignment.CenterVertically,
            modifier = Modifier.fillMaxWidth(),
        ) {
            Spacer(Modifier.width(FortissimoSizes.touchTarget * 1.6f))
            PlayButton(playing, onClick = { onAction(if (playing) HostAction.Pause else HostAction.Play()) })
            OutlinedButton(
                onClick = { onAction(HostAction.Skip) },
                enabled = state.timeline != null,
                modifier =
                    Modifier
                        .heightIn(
                            min = FortissimoSizes.touchTarget,
                        ).width(FortissimoSizes.touchTarget * 1.6f),
            ) { Text("Skip") }
        }
    }
}

/** The server's name for the click track it plays in sync-test mode. */
internal const val SYNC_TEST_TITLE = "Sync test (clicks)"

/** Sync-test mode (BRIEF Phase 1): every device plays the click track; in step, it sounds like one click. */
@Composable
private fun SyncTestButton(
    state: PartyState,
    onAction: (HostAction) -> Unit,
) {
    val epoch = state.timeline
    val current = state.room?.queue?.firstOrNull { it.trackId == epoch?.trackId }
    val running = epoch is TimelineEpoch.Playing && current?.title == SYNC_TEST_TITLE
    TextButton(
        onClick = { onAction(HostAction.SyncTest(on = !running)) },
        modifier = Modifier.fillMaxWidth().heightIn(min = FortissimoSizes.touchTarget),
    ) { Text(if (running) "Stop the sync test" else "Sync test (play clicks)") }
}

/** Position in the current track on the shared timeline; dragging seeks the whole room. */
@Composable
private fun SeekBar(
    state: PartyState,
    onAction: (HostAction) -> Unit,
) {
    val epoch = state.timeline ?: return
    val durationSec =
        state.room
            ?.queue
            ?.firstOrNull { it.trackId == epoch.trackId }
            ?.durationSec ?: return
    if (durationSec <= 0) return
    val slider = remember(epoch) { SliderState(fractionAt(epoch, state, durationSec)) }
    var dragging by remember(epoch) { mutableStateOf(false) }
    val latest by rememberUpdatedState(state)
    LaunchedEffect(epoch) {
        while (true) {
            if (!dragging) slider.value = fractionAt(epoch, latest, durationSec)
            delay(SEEK_BAR_REFRESH_MS)
        }
    }
    Column(modifier = Modifier.fillMaxWidth()) {
        Slider(
            state = slider,
            onValueChange = {
                dragging = true
                slider.value = it
            },
            onValueChangeFinished = {
                onAction(HostAction.Seek(positionSec = slider.value * durationSec))
                dragging = false
            },
            colors = studioSliderColors(),
            modifier = Modifier.fillMaxWidth().semantics { contentDescription = "Position in the track" },
        )
        Text(
            "${clock(slider.value * durationSec)} / ${clock(durationSec)}",
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            fontFamily = ReadoutFamily,
            fontSize = 13.sp,
            modifier = Modifier.testTag("position"),
        )
    }
}

private const val SEEK_BAR_REFRESH_MS = 500L

/** Where the shared timeline is now, as a fraction of the track (0 before the clock is synced). */
private fun fractionAt(
    epoch: TimelineEpoch,
    state: PartyState,
    durationSec: Double,
): Float {
    val nowServerMs = state.estimate?.map?.apply(System.nanoTime() / 1e6)
    val position = if (nowServerMs == null) 0.0 else positionAt(epoch, nowServerMs)
    return (position / durationSec).coerceIn(0.0, 1.0).toFloat()
}

/** e.g. "3:07". */
internal fun clock(seconds: Double): String {
    val s = seconds.toInt().coerceAtLeast(0)
    return String.format(Locale.ROOT, "%d:%02d", s / 60, s % 60)
}

@Composable
private fun TrackQueue(
    queue: List<QueueEntry>,
    devices: List<RoomDevice>,
    timeline: TimelineEpoch?,
    onPlay: (String) -> Unit,
) {
    if (queue.isEmpty()) return
    Text("Queue (${queue.size})".uppercase(Locale.ROOT), style = LegendStyle)
    val connected = devices.filter { it.connected }
    for (entry in queue) {
        val ready = connected.count { entry.trackId in it.readyTrackIds }
        val seconds = entry.durationSec.toInt()
        val current = timeline?.trackId == entry.trackId
        Row(modifier = Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Led(lit = current, color = FortissimoColors.accent)
            Column(modifier = Modifier.weight(1f).padding(vertical = 4.dp)) {
                Text(entry.title, color = if (current) FortissimoColors.accent else Color.Unspecified)
                Text(
                    String.format(
                        Locale.ROOT,
                        "%d:%02d · %d of %d devices ready",
                        seconds / 60,
                        seconds % 60,
                        ready,
                        connected.size,
                    ),
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    fontSize = 13.sp,
                )
            }
            TextButton(
                onClick = { onPlay(entry.trackId) },
                modifier =
                    Modifier.heightIn(min = FortissimoSizes.touchTarget).semantics {
                        contentDescription = "Play ${entry.title}"
                    },
            ) {
                Text("▶", fontSize = 18.sp)
            }
        }
    }
}

/** Each device with live health, and its volume and mute (BRIEF Phase 1 host controls). */
@Composable
private fun DeviceList(
    devices: List<RoomDevice>,
    onAction: (HostAction) -> Unit,
) {
    Panel(legend = "Devices (${devices.size})") {
        for (d in devices) {
            Column(
                modifier = Modifier.fillMaxWidth().padding(vertical = 4.dp).testTag("device-${d.deviceId}"),
                verticalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                Row(modifier = Modifier.fillMaxWidth(), verticalAlignment = Alignment.Top) {
                    Led(
                        lit = d.connected,
                        color = if (d.connected) FortissimoColors.ok else FortissimoColors.warn,
                        modifier = Modifier.padding(top = 2.dp),
                    )
                    Column(modifier = Modifier.weight(1f)) {
                        val suffix = if (d.role == Role.Host) " (host)" else ""
                        Text(d.name + suffix, style = MaterialTheme.typography.titleMedium)
                        Text(
                            healthText(d),
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            fontFamily = ReadoutFamily,
                            fontSize = 12.sp,
                        )
                        playbackHealthText(d)?.let {
                            Text(it, color = MaterialTheme.colorScheme.onSurfaceVariant, fontSize = 12.sp)
                        }
                    }
                    Text(
                        if (d.connected) "connected" else "away",
                        modifier = Modifier.padding(top = 6.dp),
                        style =
                            LegendStyle.copy(
                                color = if (d.connected) FortissimoColors.ok else FortissimoColors.warn,
                            ),
                    )
                }
                d.health?.positionErrorMs?.let { SyncMeter(it, label = "${d.name} playback", legend = "Play") }
                val params = d.params ?: return@Column
                Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth()) {
                    // follows the server's value; a drag shows locally until the host lets go
                    val slider =
                        remember(d.deviceId, params.gain) { SliderState(params.gain.toFloat().coerceIn(0f, 1f)) }
                    Slider(
                        state = slider,
                        onValueChange = { slider.value = it },
                        onValueChangeFinished = {
                            onAction(HostAction.SetDeviceParams(d.deviceId, gain = slider.value.toDouble()))
                        },
                        enabled = !params.muted,
                        colors = studioSliderColors(),
                        modifier =
                            Modifier.weight(1f).semantics {
                                contentDescription = "Volume for ${d.name}"
                            },
                    )
                    TextButton(
                        onClick = { onAction(HostAction.SetDeviceParams(d.deviceId, muted = !params.muted)) },
                        modifier = Modifier.heightIn(min = FortissimoSizes.touchTarget),
                    ) {
                        Text(
                            if (params.muted) "Unmute" else "Mute",
                            color = if (params.muted) FortissimoColors.fail else FortissimoColors.accent,
                        )
                    }
                }
            }
        }
    }
}

/** e.g. "±0.10 ms · RTT 5.2 ms · 1 s ago". */
internal fun healthText(d: RoomDevice): String =
    d.health?.let {
        String.format(
            Locale.ROOT,
            "±%.2f ms · RTT %.1f ms · %.0f s ago",
            2 * it.offsetUncertaintyMs,
            it.rttMs,
            it.lastReportAgeMs / 1000,
        )
    } ?: "waiting for first report"

/** What the host needs to know about a device's audio, or null when there is nothing to say. */
internal fun playbackHealthText(d: RoomDevice): String? {
    val h = d.health ?: return null
    val audio =
        when (h.audioState) {
            AudioState.Running -> null
            AudioState.Interrupted -> "audio interrupted (call or another app)"
            AudioState.Suspended -> "audio paused on the device"
            AudioState.Closed -> "audio stopped"
        }
    val parts = mutableListOf<String>()
    h.positionErrorMs?.let { parts += String.format(Locale.ROOT, "%+.1f ms from the timeline", it) }
    audio?.let { parts += it }
    if (!h.visible) parts += "screen off"
    return parts.takeIf { it.isNotEmpty() }?.joinToString(" · ")
}
