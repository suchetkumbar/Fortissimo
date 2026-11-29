package dev.fortissimo.app.party

import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertTextEquals
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performTextReplacement
import androidx.test.ext.junit.runners.AndroidJUnit4
import dev.fortissimo.app.devicecheck.ClockProbe
import dev.fortissimo.app.ui.FortissimoTheme
import dev.fortissimo.app.ui.HostScreen
import dev.fortissimo.app.ui.JoinScreen
import dev.fortissimo.core.clock.ClockEstimate
import dev.fortissimo.core.clock.DriftSource
import dev.fortissimo.core.protocol.AudioState
import dev.fortissimo.core.protocol.DeviceHealth
import dev.fortissimo.core.protocol.HostAction
import dev.fortissimo.core.protocol.QueueEntry
import dev.fortissimo.core.protocol.Role
import dev.fortissimo.core.protocol.RoomDevice
import dev.fortissimo.core.protocol.RoomSnapshot
import dev.fortissimo.core.protocol.ServerMessage
import dev.fortissimo.core.protocol.TimelineEpoch
import dev.fortissimo.core.protocol.TrackFormat
import dev.fortissimo.core.session.DecodedAudio
import dev.fortissimo.core.session.JoinTarget
import dev.fortissimo.core.session.PreparedTrack
import dev.fortissimo.core.session.SyncStatus
import dev.fortissimo.core.session.TrackPreparation
import dev.fortissimo.core.time.LinearMap
import kotlinx.coroutines.flow.MutableStateFlow
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class PartyScreensTest {
    @get:Rule
    val compose = createComposeRule()

    private val token = "AbCdEfGhIjKlMnOpQrStUv"
    private val target = JoinTarget("https://192.168.1.23:5173", token)

    private class FakeSession : PartySession {
        override val state = MutableStateFlow(PartyState())
        val joins = mutableListOf<Triple<JoinTarget, String, String?>>()
        val actions = mutableListOf<HostAction>()
        var created: CreatedRoom? = null

        override fun createRoom(serverOrigin: String): CreatedRoom =
            checkNotNull(created) {
                "no room"
            }.copy(target = JoinTarget(serverOrigin, "AbCdEfGhIjKlMnOpQrStUv"))

        override fun join(
            target: JoinTarget,
            deviceName: String,
            hostToken: String?,
        ) {
            joins += Triple(target, deviceName, hostToken)
            state.value = PartyState(target = target, asHost = hostToken != null, status = SyncStatus.Connecting)
        }

        override fun leave() {
            state.value = PartyState()
        }

        override fun resync() = Unit

        override fun hostAction(action: HostAction) {
            actions += action
        }

        override fun rename(deviceName: String) = Unit

        val uploads = mutableListOf<String>()
        var uploadResult: (TrackUpload) -> UploadResult = { UploadResult.Added(it.name) }

        override fun uploadTrack(upload: TrackUpload): UploadResult {
            uploads += upload.name
            return uploadResult(upload)
        }
    }

    private fun welcome(role: Role) =
        ServerMessage.Welcome(
            deviceId = "dev_00000001",
            resumeSecret = "s".repeat(22),
            role = role,
            room = RoomSnapshot("K7QX2", null, emptyList(), emptyList()),
            timeline = null,
            serverNowMs = 1.8e12,
        )

    private val estimate =
        ClockEstimate(
            offsetMs = 1.8e12,
            driftPpm = 3.0,
            driftSource = DriftSource.Envelope,
            offsetUncertaintyMs = 0.04,
            rttFloorMs = 4.1,
            sampleCount = 120,
            usedCount = 36,
            map = LinearMap(0.0, 1.8e12, 1.0),
        )

    @Test
    fun joinNeedsAValidLinkThenShowsSyncStatus() {
        val session = FakeSession()
        compose.setContent {
            FortissimoTheme {
                JoinScreen(
                    session,
                    ClockProbe(),
                    initialLink = "",
                    defaultName = "Pixel 9",
                    onBack = {},
                )
            }
        }
        compose.onNodeWithText("Join").assertIsNotEnabled()
        compose.onNodeWithText("Party link").performTextInput("http://192.168.1.23:5173/r/$token")
        compose.onNodeWithText("Join").assertIsNotEnabled()
        compose.onNodeWithText("Party link").performTextReplacement(target.webLink())
        compose.onNodeWithText("Join").assertIsEnabled().performClick()

        assertEquals(listOf(Triple(target, "Pixel 9", null)), session.joins)
        compose.onNodeWithTag("sync-status").assertExists()
        compose.onAllNodesWithText("Connecting…").fetchSemanticsNodes().let { assertEquals(1, it.size) }

        session.state.value =
            session.state.value.copy(
                status = SyncStatus.Joined(welcome(Role.Guest)),
                room = welcome(Role.Guest).room,
                estimate = estimate,
            )
        compose.waitUntil { compose.onAllNodesWithText("In sync · ±0.1 ms").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("Party K7QX2").assertExists()
    }

    @Test
    fun aDeepLinkPrefillsTheJoinScreen() {
        val session = FakeSession()
        compose.setContent {
            FortissimoTheme {
                JoinScreen(session, ClockProbe(), initialLink = target.deepLink(), defaultName = "Pixel 9", onBack = {})
            }
        }
        compose.onNodeWithText("Join").assertIsEnabled()
    }

    @Test
    fun hostCreatesARoomAndShowsItsQrCodeAndDevices() {
        val session = FakeSession().apply { created = CreatedRoom(target, "K7QX2", "h".repeat(22)) }
        var saved: String? = null
        compose.setContent {
            FortissimoTheme {
                HostScreen(session, ClockProbe(), initialServer = "", onServerChosen = {
                    saved = it
                }, defaultName = "Pixel 9", onBack = {})
            }
        }
        compose.onNodeWithText("Server address").performTextInput("192.168.1.23:5173")
        compose.onNodeWithText("Create party").performClick()
        compose.waitUntil { session.joins.isNotEmpty() }

        assertEquals("https://192.168.1.23:5173", saved)
        assertEquals("h".repeat(22), session.joins.single().third)
        compose.waitUntil { compose.onAllNodes(hasText("Party K7QX2")).fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithContentDescription("QR code for ${target.webLink()}").assertExists()

        val guest =
            RoomDevice(
                "dev_00000002",
                "Kitchen phone",
                Role.Guest,
                true,
                null,
                DeviceHealth(0.05, 5.2, 1.0, null, AudioState.Suspended, true, 900.0),
            )
        session.state.value =
            session.state.value.copy(
                status = SyncStatus.Joined(welcome(Role.Host)),
                room = RoomSnapshot("K7QX2", "dev_00000001", listOf(guest), emptyList()),
            )
        compose.waitUntil { compose.onAllNodesWithText("Kitchen phone").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("±0.10 ms · RTT 5.2 ms · 1 s ago").assertExists()

        compose.onNodeWithText("End the party").performScrollTo().performClick()
        assertEquals(listOf<HostAction>(HostAction.CloseRoom), session.actions)
    }

    private fun hostingSession(): FakeSession {
        val session = FakeSession()
        session.state.value = PartyState(target = target, asHost = true, status = SyncStatus.Joined(welcome(Role.Host)))
        return session
    }

    @Test
    fun hostAddsTracksAndSeesWhichDevicesAreReady() {
        val session = hostingSession()
        session.uploadResult =
            {
                if (it.name ==
                    "notes.txt"
                ) {
                    UploadResult.Failed("that file isn't audio the server can read")
                } else {
                    UploadResult.Added(it.name)
                }
            }
        val picked = listOf("Song.flac", "notes.txt").map { name -> TrackUpload(name, 4) { "data".byteInputStream() } }
        compose.setContent {
            FortissimoTheme {
                HostScreen(
                    session,
                    ClockProbe(),
                    initialServer = "",
                    onServerChosen = {},
                    defaultName = "Pixel 9",
                    onBack = {},
                    trackPicker = { onPicked -> { onPicked(picked) } },
                )
            }
        }
        compose.onNodeWithText("Add tracks").performScrollTo().performClick()
        compose.waitUntil(5_000) {
            compose.onAllNodesWithText("Couldn't add", substring = true).fetchSemanticsNodes().isNotEmpty()
        }
        assertEquals(listOf("Song.flac", "notes.txt"), session.uploads)
        compose
            .onNodeWithTag("upload-status")
            .assertTextEquals("Couldn't add notes.txt: that file isn't audio the server can read")

        val track = "a".repeat(64)

        fun device(
            id: String,
            ready: String?,
            connected: Boolean = true,
        ) = RoomDevice(id, "Phone $id", Role.Guest, connected, ready, null)
        session.state.value =
            session.state.value.copy(
                room =
                    RoomSnapshot(
                        "K7QX2",
                        "dev_00000001",
                        listOf(
                            device("dev_00000002", track),
                            device("dev_00000003", null),
                            device("dev_00000004", track, connected = false),
                        ),
                        listOf(QueueEntry(track, "Song", 185.4)),
                    ),
            )
        compose.waitUntil {
            compose
                .onAllNodesWithText(
                    "3:05 · 1 of 2 devices ready",
                ).fetchSemanticsNodes()
                .isNotEmpty()
        }
        compose.onNodeWithText("Music (1)").assertExists()
    }

    @Test
    fun guestsSeeHowManyTracksAreReady() {
        val session = FakeSession()
        session.state.value =
            PartyState(
                target = target,
                status = SyncStatus.Joined(welcome(Role.Guest)),
                room = welcome(Role.Guest).room,
                tracks =
                    mapOf(
                        "a".repeat(64) to
                            TrackPreparation.Ready(
                                PreparedTrack.Ready(
                                    "a".repeat(64),
                                    TrackFormat.Flac,
                                    DecodedAudio(48_000, FloatArray(0)),
                                    0.0,
                                    1.0,
                                ),
                            ),
                        "b".repeat(64) to TrackPreparation.Preparing,
                    ),
            )
        compose.setContent {
            FortissimoTheme {
                JoinScreen(
                    session,
                    ClockProbe(),
                    initialLink = "",
                    defaultName = "Pixel 9",
                    onBack = {},
                )
            }
        }
        compose.onNodeWithTag("tracks-status").assertTextEquals("Getting a track ready… · 1 track ready")
    }

    @Test
    fun hostControlsPlaybackAndEveryoneSeesWhatIsPlaying() {
        val session = hostingSession()
        val track = "a".repeat(64)
        val queue = listOf(QueueEntry(track, "Song", 185.0), QueueEntry("b".repeat(64), "Other", 60.0))
        session.state.value = session.state.value.copy(room = RoomSnapshot("K7QX2", "dev_00000001", emptyList(), queue))
        compose.setContent {
            FortissimoTheme {
                HostScreen(
                    session,
                    ClockProbe(),
                    initialServer = "",
                    onServerChosen = {},
                    defaultName = "Pixel 9",
                    onBack = {},
                )
            }
        }
        compose.onAllNodesWithText("Play")[0].performScrollTo().performClick() // the transport button
        compose.onNodeWithText("Skip").assertIsNotEnabled()
        compose.onAllNodesWithText("Play")[2].performScrollTo().performClick() // "Other"'s own Play
        assertEquals(listOf(HostAction.Play(), HostAction.Play(trackId = "b".repeat(64))), session.actions)

        session.state.value =
            session.state.value.copy(timeline = TimelineEpoch.Playing(1, track, 1.8e12, 0.0))
        compose.waitUntil { compose.onAllNodesWithText("Playing · Song").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("Pause").performScrollTo().performClick()
        compose.onNodeWithText("Skip").performScrollTo().performClick()
        assertEquals(listOf(HostAction.Pause, HostAction.Skip), session.actions.drop(2))
    }
}
