package dev.fortissimo.app.ui

import android.content.ClipData
import android.content.ClipboardManager
import androidx.compose.foundation.clickable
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
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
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
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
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
import kotlin.math.abs

@Composable
private fun ScreenColumn(content: @Composable () -> Unit) {
    Column(
        modifier =
            Modifier
                .fillMaxSize()
                .safeDrawingPadding()
                .verticalScroll(rememberScrollState())
                .padding(FortissimoSizes.screenPadding),
        verticalArrangement = Arrangement.spacedBy(16.dp),
    ) { content() }
}

@Composable
private fun Back(onBack: () -> Unit) {
    TextButton(onClick = onBack, modifier = Modifier.heightIn(min = FortissimoSizes.touchTarget)) { Text("← Back") }
}

@Composable
private fun SectionTitle(
    text: String,
    trailing: (@Composable () -> Unit)? = null,
) {
    Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth().padding(top = 8.dp)) {
        Text(text, style = MaterialTheme.typography.titleLarge, modifier = Modifier.weight(1f))
        trailing?.invoke()
    }
}

/** This phone's own state for its dot on the stage, from what it knows first-hand. */
private fun selfState(state: PartyState): SpeakerState =
    when {
        state.estimate == null -> SpeakerState.Joining
        state.audioFocus == AudioFocus.Lost || state.audioFocus == AudioFocus.TransientLoss -> SpeakerState.Trouble
        state.positionErrorMs?.let { abs(it) > OUT_OF_STEP_MS } == true -> SpeakerState.Trouble
        else -> SpeakerState.InSync
    }

/** e.g. "Playing on 3 speakers"; for a room with nothing on, what happens next. */
internal fun playStateText(
    state: PartyState,
    asHost: Boolean,
): String {
    val speakers =
        state.room
            ?.devices
            .orEmpty()
            .count { it.connected }
            .coerceAtLeast(1)
    return when (state.timeline) {
        is TimelineEpoch.Playing -> "Playing on $speakers ${if (speakers == 1) "speaker" else "speakers"}"
        is TimelineEpoch.Paused -> "Paused"
        null -> if (asHost) "Add songs, or run the sync test" else "Waiting for the host to play something"
    }
}

/**
 * The top of every party screen: the room as a speaker (see [PulseStage]), what's playing, whether
 * this phone is in sync, and, for the host, the transport.
 */
@Composable
private fun NowPlaying(
    state: PartyState,
    asHost: Boolean,
    onReclaimAudio: () -> Unit,
    transport: @Composable () -> Unit = {},
) {
    val epoch = state.timeline
    val title =
        epoch?.let { e ->
            state.room
                ?.queue
                ?.firstOrNull { it.trackId == e.trackId }
                ?.title
        }
    val roomPlaying = epoch is TimelineEpoch.Playing
    val selfId = state.welcome?.deviceId
    val devices = state.room?.devices.orEmpty()
    val speakers =
        devices
            .map { d ->
                val self = d.deviceId == selfId
                StageSpeaker(self, if (self) selfState(state) else speakerState(d, roomPlaying, epoch?.trackId))
            }.ifEmpty { listOf(StageSpeaker(self = true, state = selfState(state))) }
    Column(
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(6.dp),
        modifier = Modifier.fillMaxWidth(),
    ) {
        PulseStage(
            speakers,
            playing = roomPlaying && state.estimate != null,
            serverNowMs = { state.estimate?.map?.apply(System.nanoTime() / 1e6) },
            modifier = Modifier.widthIn(max = 280.dp).padding(horizontal = 24.dp),
        )
        Text(
            title ?: "Nothing playing",
            style = MaterialTheme.typography.headlineMedium,
            color = if (title != null) FortissimoColors.foreground else FortissimoColors.muted,
            textAlign = TextAlign.Center,
            modifier = Modifier.fillMaxWidth().testTag("now-playing"),
        )
        Text(
            playStateText(state, asHost),
            color = if (roomPlaying) FortissimoColors.accent else FortissimoColors.muted,
            textAlign = TextAlign.Center,
            modifier = Modifier.testTag("play-state"),
        )
        Text(
            statusText(state),
            color = if (state.estimate != null) FortissimoColors.ok else FortissimoColors.muted,
            fontSize = 14.sp,
            textAlign = TextAlign.Center,
            modifier = Modifier.testTag("sync-status"),
        )
        tracksText(state)?.let {
            Text(
                it,
                color = FortissimoColors.muted,
                fontSize = 14.sp,
                textAlign = TextAlign.Center,
                modifier = Modifier.testTag("tracks-status"),
            )
        }
        audioFocusText(state)?.let {
            Text(
                it,
                color = FortissimoColors.warn,
                textAlign = TextAlign.Center,
                modifier = Modifier.testTag("audio-focus"),
            )
            if (state.audioFocus == AudioFocus.Lost) {
                Button(onClick = onReclaimAudio, modifier = Modifier.heightIn(min = FortissimoSizes.touchTarget)) {
                    Text("Play here")
                }
            }
        }
        transport()
    }
}

/** Clock and playback meters and the raw numbers, for testing on real phones (BRIEF §6). */
@Composable
private fun SyncDetails(
    state: PartyState,
    clockProbe: ClockProbe,
) {
    var open by rememberSaveable { mutableStateOf(false) }
    TextButton(onClick = { open = !open }, modifier = Modifier.heightIn(min = FortissimoSizes.touchTarget)) {
        Text(if (open) "Hide sync details" else "Sync details")
    }
    if (open) {
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            SyncMeter(state.estimate?.let { 2 * it.offsetUncertaintyMs }, label = "Clock", legend = "Clock")
            if (state.playing) SyncMeter(state.positionErrorMs, label = "Playback", legend = "Playback")
            SyncOverlay(state, clockProbe)
        }
    }
}

@Composable
private fun LeaveButton(
    label: String,
    onLeave: () -> Unit,
) {
    OutlinedButton(onClick = onLeave, modifier = Modifier.fillMaxWidth().heightIn(min = FortissimoSizes.touchTarget)) {
        Text(label)
    }
}

@Composable
private fun PartyTitle(code: String?) {
    Text(code?.let { "Party $it" } ?: "Joining…", style = MaterialTheme.typography.headlineSmall)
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
            Text(
                "This phone becomes one of the party's speakers. Scan the host's QR code with your camera and tap " +
                    "\"Open in the Fortissimo app\", or paste the party link here.",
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
                modifier = Modifier.fillMaxWidth().heightIn(min = 72.dp),
            ) { Text("Join", fontSize = 20.sp) }
        } else {
            PartyTitle(state.room?.code)
            NowPlaying(state, asHost = false, onReclaimAudio = session::reclaimAudio)
            SyncDetails(state, clockProbe)
            LeaveButton("Leave the party", session::leave)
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
    var inviteOpen by rememberSaveable { mutableStateOf(false) }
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
        } else {
            val devices = state.room?.devices.orEmpty()
            val guests = devices.count { it.role != Role.Host }
            PartyTitle(state.room?.code ?: code)
            val link = state.target?.webLink()
            if (link != null && (guests == 0 || inviteOpen)) Invite(link)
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
                                "Added ${uploads.size} ${if (uploads.size == 1) "song" else "songs"}"
                            } else {
                                "Couldn't add " + failures.joinToString("; ")
                            }
                        uploading = false
                    }
                }
            NowPlaying(state, asHost = true, onReclaimAudio = session::reclaimAudio) {
                Transport(state, session::hostAction)
            }

            SectionTitle("Music")
            TrackQueue(state.room?.queue.orEmpty(), devices, state.timeline, onPlay = {
                session.hostAction(HostAction.Play(trackId = it))
            })
            uploadStatus?.let {
                Text(
                    it,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.testTag("upload-status"),
                )
            }
            val addLabel = if (uploading) "Adding songs…" else "Add songs from this phone"
            val addModifier = Modifier.fillMaxWidth().heightIn(min = FortissimoSizes.touchTarget)
            if (state.room?.queue.isNullOrEmpty()) {
                Button(onClick = pickTracks, enabled = !uploading, modifier = addModifier) { Text(addLabel) }
            } else {
                OutlinedButton(onClick = pickTracks, enabled = !uploading, modifier = addModifier) { Text(addLabel) }
            }
            SyncTestButton(state, session::hostAction)

            SectionTitle("Speakers (${devices.size})") {
                if (guests > 0) {
                    TextButton(onClick = { inviteOpen = !inviteOpen }) {
                        Text(if (inviteOpen) "Hide invite" else "Invite")
                    }
                }
            }
            if (guests == 0) {
                Text(
                    "Only this phone is playing. Open the invite link on a laptop or another phone to add it " +
                        "as a speaker; running the server doesn't make the laptop play.",
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            for (d in devices) SpeakerRow(d, state.timeline, session::hostAction)

            SyncDetails(state, clockProbe)
            LeaveButton("End the party") {
                session.hostAction(HostAction.CloseRoom)
                session.leave()
            }
        }
    }
}

/** The QR code and link that turn another phone or a laptop into a speaker. */
@Composable
private fun Invite(link: String) {
    val context = LocalContext.current
    var copied by remember(link) { mutableStateOf(false) }
    Panel(legend = null) {
        Text("Invite speakers", style = MaterialTheme.typography.titleLarge)
        Text(
            "Every phone or laptop that opens this link plays the music in sync. Scan the code with a phone's " +
                "camera, or open the link in a browser on the laptop.",
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        Column(horizontalAlignment = Alignment.CenterHorizontally, modifier = Modifier.fillMaxWidth()) {
            QrCode(link, size = 200.dp)
            Text(
                link,
                fontFamily = ReadoutFamily,
                fontSize = 12.sp,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                textAlign = TextAlign.Center,
                modifier = Modifier.padding(top = 10.dp),
            )
            TextButton(
                onClick = {
                    context
                        .getSystemService(ClipboardManager::class.java)
                        ?.setPrimaryClip(ClipData.newPlainText("Party link", link))
                    copied = true
                },
                modifier = Modifier.heightIn(min = FortissimoSizes.touchTarget),
            ) { Text(if (copied) "Link copied" else "Copy link") }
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
    SeekBar(state, onAction)
    Row(
        horizontalArrangement = Arrangement.SpaceEvenly,
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier.fillMaxWidth(),
    ) {
        Spacer(Modifier.width(FortissimoSizes.touchTarget * 1.6f))
        PlayButton(playing, onClick = { onAction(if (playing) HostAction.Pause else HostAction.Play()) })
        TextButton(
            onClick = { onAction(HostAction.Skip) },
            enabled = state.timeline != null,
            modifier =
                Modifier
                    .heightIn(min = FortissimoSizes.touchTarget)
                    .width(FortissimoSizes.touchTarget * 1.6f),
        ) { Text("Skip") }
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
        Row(modifier = Modifier.fillMaxWidth()) {
            Text(
                "${clock(slider.value * durationSec)} / ${clock(durationSec)}",
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                fontSize = 13.sp,
                modifier = Modifier.testTag("position"),
            )
        }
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
    val connected = devices.filter { it.connected }
    for (entry in queue) {
        val ready = connected.count { entry.trackId in it.readyTrackIds }
        val current = timeline?.trackId == entry.trackId
        Row(modifier = Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Led(lit = current, color = FortissimoColors.accent)
            Column(modifier = Modifier.weight(1f).padding(vertical = 4.dp, horizontal = 4.dp)) {
                Text(
                    entry.title,
                    style = MaterialTheme.typography.titleMedium,
                    color = if (current) FortissimoColors.accent else Color.Unspecified,
                )
                Text(
                    "${clock(entry.durationSec)} · $ready of ${connected.size} speakers ready",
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

/** One speaker: how it's doing at a glance, its volume and mute, and its numbers on a tap. */
@Composable
private fun SpeakerRow(
    d: RoomDevice,
    timeline: TimelineEpoch?,
    onAction: (HostAction) -> Unit,
) {
    var open by rememberSaveable(d.deviceId) { mutableStateOf(false) }
    val roomPlaying = timeline is TimelineEpoch.Playing
    val speaker = speakerState(d, roomPlaying, timeline?.trackId)
    val color =
        when (speaker) {
            SpeakerState.InSync -> FortissimoColors.ok
            SpeakerState.Joining -> FortissimoColors.muted
            SpeakerState.Trouble -> FortissimoColors.fail
            SpeakerState.Away -> FortissimoColors.warn
        }
    Column(modifier = Modifier.fillMaxWidth().testTag("device-${d.deviceId}")) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            modifier =
                Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(8.dp))
                    .clickable(onClickLabel = if (open) "Hide details" else "Show details") { open = !open }
                    .heightIn(min = FortissimoSizes.touchTarget),
        ) {
            Led(lit = speaker != SpeakerState.Away, color = color)
            Column(modifier = Modifier.weight(1f).padding(horizontal = 4.dp)) {
                Text(d.name + if (d.role == Role.Host) " (host)" else "", style = MaterialTheme.typography.titleMedium)
                Text(speakerStatusText(d, roomPlaying, timeline?.trackId), color = color, fontSize = 13.sp)
            }
            Text(if (open) "▴" else "▾", color = FortissimoColors.muted, modifier = Modifier.padding(end = 8.dp))
        }
        d.params?.let { params ->
            Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth()) {
                // follows the server's value; a drag shows locally until the host lets go
                val slider = remember(d.deviceId, params.gain) { SliderState(params.gain.toFloat().coerceIn(0f, 1f)) }
                Slider(
                    state = slider,
                    onValueChange = { slider.value = it },
                    onValueChangeFinished = {
                        onAction(HostAction.SetDeviceParams(d.deviceId, gain = slider.value.toDouble()))
                    },
                    enabled = !params.muted,
                    colors = studioSliderColors(),
                    modifier = Modifier.weight(1f).semantics { contentDescription = "Volume for ${d.name}" },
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
        if (open) {
            Column(verticalArrangement = Arrangement.spacedBy(4.dp), modifier = Modifier.padding(start = 24.dp)) {
                Text(healthText(d), color = FortissimoColors.muted, fontFamily = ReadoutFamily, fontSize = 12.sp)
                playbackHealthText(d)?.let { Text(it, color = FortissimoColors.muted, fontSize = 12.sp) }
                d.health?.positionErrorMs?.let { SyncMeter(it, label = "${d.name} playback", legend = "Playback") }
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
