package dev.fortissimo.app.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import dev.fortissimo.app.devicecheck.ClockProbe
import dev.fortissimo.app.party.PartySession
import dev.fortissimo.app.party.PartyState
import dev.fortissimo.app.party.TrackUpload
import dev.fortissimo.app.party.UploadResult
import dev.fortissimo.app.party.nowPlayingText
import dev.fortissimo.app.party.statusText
import dev.fortissimo.app.party.tracksText
import dev.fortissimo.core.protocol.HostAction
import dev.fortissimo.core.protocol.QueueEntry
import dev.fortissimo.core.protocol.Role
import dev.fortissimo.core.protocol.RoomDevice
import dev.fortissimo.core.protocol.TimelineEpoch
import dev.fortissimo.core.session.normalizeServerAddress
import dev.fortissimo.core.session.parseJoinLink
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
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
) {
    var details by rememberSaveable { mutableStateOf(false) }
    Text(statusText(state), style = MaterialTheme.typography.titleMedium, modifier = Modifier.testTag("sync-status"))
    nowPlayingText(state)?.let {
        Text(it, style = MaterialTheme.typography.titleMedium, modifier = Modifier.testTag("now-playing"))
    }
    tracksText(state)?.let { Text(it, modifier = Modifier.testTag("tracks-status")) }
    OutlinedButton(onClick = { details = !details }, modifier = Modifier.heightIn(min = FortissimoSizes.touchTarget)) {
        Text(if (details) "Hide details" else "Show details")
    }
    if (details) SyncOverlay(state, clockProbe)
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
    val askNotifications = rememberNotificationPermissionAsker()
    val target = parseJoinLink(link)

    ScreenColumn {
        Back(onBack)
        if (state.target == null) {
            Text("Join a party", style = MaterialTheme.typography.headlineMedium)
            Text(
                "Scan the host's QR code with your camera and tap \"Open in the Fortissimo app\", or paste the party link here.",
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            OutlinedTextField(
                value = link,
                onValueChange = { link = it },
                label = { Text("Party link") },
                isError = link.isNotBlank() && target == null,
                supportingText = {
                    if (link.isNotBlank() &&
                        target == null
                    ) {
                        Text("That isn't a party link (it must start with https://)")
                    }
                },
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
                onClick = {
                    askNotifications()
                    target?.let { session.join(it, name.trim().ifEmpty { defaultName }) }
                },
                enabled = target != null,
                modifier = Modifier.fillMaxWidth().heightIn(min = 80.dp),
            ) { Text("Join", style = MaterialTheme.typography.headlineSmall) }
        } else {
            Text(
                state.room?.code?.let { "Party $it" } ?: "Joining…",
                style = MaterialTheme.typography.headlineMedium,
            )
            InParty(state, clockProbe, "Leave the party", session::leave)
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
    val askNotifications = rememberNotificationPermissionAsker()
    val origin = normalizeServerAddress(server)
    val hosting = state.target != null && state.asHost

    ScreenColumn {
        Back(onBack)
        if (!hosting) {
            Text("Host a party", style = MaterialTheme.typography.headlineMedium)
            Text(
                "Start the Fortissimo server on a laptop on this Wi-Fi (pnpm dev) and enter the address it prints, " +
                    "e.g. 192.168.1.23:5173.",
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
                onClick = {
                    val chosen = origin ?: return@Button
                    askNotifications()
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
                            error = "Couldn't create a room: ${e.message ?: e.javaClass.simpleName}"
                        } finally {
                            creating = false
                        }
                    }
                },
                enabled = origin != null && !creating,
                modifier = Modifier.fillMaxWidth().heightIn(min = FortissimoSizes.touchTarget),
            ) { Text(if (creating) "Creating…" else "Create party") }
            error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
        } else {
            val target = state.target
            val roomCode = state.room?.code ?: code
            Text(roomCode?.let { "Party $it" } ?: "Starting…", style = MaterialTheme.typography.headlineMedium)
            if (target != null) {
                Column(horizontalAlignment = Alignment.CenterHorizontally, modifier = Modifier.fillMaxWidth()) {
                    QrCode(target.webLink(), size = 240.dp)
                    Text(
                        target.webLink(),
                        fontFamily = FontFamily.Monospace,
                        fontSize = 12.sp,
                        modifier = Modifier.padding(top = 8.dp),
                    )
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
            Button(
                onClick = pickTracks,
                enabled = !uploading,
                modifier = Modifier.fillMaxWidth().heightIn(min = FortissimoSizes.touchTarget),
            ) { Text(if (uploading) "Adding tracks…" else "Add tracks") }
            uploadStatus?.let { Text(it, modifier = Modifier.testTag("upload-status")) }
            Transport(state, session::hostAction)
            TrackQueue(state.room?.queue.orEmpty(), state.room?.devices.orEmpty(), onPlay = {
                session.hostAction(HostAction.Play(trackId = it))
            })
            DeviceList(state.room?.devices.orEmpty())
            InParty(state, clockProbe, "End the party") {
                session.hostAction(HostAction.CloseRoom)
                session.leave()
            }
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
    Row(horizontalArrangement = Arrangement.spacedBy(12.dp), modifier = Modifier.fillMaxWidth()) {
        Button(
            onClick = { onAction(if (playing) HostAction.Pause else HostAction.Play()) },
            modifier = Modifier.weight(1f).heightIn(min = FortissimoSizes.touchTarget),
        ) { Text(if (playing) "Pause" else "Play") }
        OutlinedButton(
            onClick = { onAction(HostAction.Skip) },
            enabled = state.timeline != null,
            modifier = Modifier.weight(1f).heightIn(min = FortissimoSizes.touchTarget),
        ) { Text("Skip") }
    }
}

@Composable
private fun TrackQueue(
    queue: List<QueueEntry>,
    devices: List<RoomDevice>,
    onPlay: (String) -> Unit,
) {
    if (queue.isEmpty()) return
    Text("Music (${queue.size})", style = MaterialTheme.typography.titleMedium)
    val connected = devices.filter { it.connected }
    for (entry in queue) {
        val ready = connected.count { it.readyTrackId == entry.trackId }
        val seconds = entry.durationSec.toInt()
        Row(modifier = Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Column(modifier = Modifier.weight(1f).padding(vertical = 4.dp)) {
                Text(entry.title)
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
                modifier = Modifier.heightIn(min = FortissimoSizes.touchTarget),
            ) {
                Text("Play")
            }
        }
    }
}

@Composable
private fun DeviceList(devices: List<RoomDevice>) {
    Text("Devices (${devices.size})", style = MaterialTheme.typography.titleMedium)
    for (d in devices) {
        Row(
            modifier = Modifier.fillMaxWidth().padding(vertical = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Column(modifier = Modifier.weight(1f)) {
                Text(d.name + if (d.role == Role.Host) " (host)" else "")
                val health =
                    d.health?.let {
                        String.format(
                            Locale.ROOT,
                            "±%.2f ms · RTT %.1f ms · %.0f s ago",
                            2 * it.offsetUncertaintyMs,
                            it.rttMs,
                            it.lastReportAgeMs / 1000,
                        )
                    } ?: "waiting for first report"
                Text(health, color = MaterialTheme.colorScheme.onSurfaceVariant, fontSize = 13.sp)
            }
            Text(
                if (d.connected) "connected" else "away",
                color = if (d.connected) FortissimoColors.ok else FortissimoColors.warn,
            )
        }
    }
}
