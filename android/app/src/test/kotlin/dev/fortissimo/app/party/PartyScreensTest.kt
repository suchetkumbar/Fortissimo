package dev.fortissimo.app.party

import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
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
import dev.fortissimo.core.protocol.Role
import dev.fortissimo.core.protocol.RoomDevice
import dev.fortissimo.core.protocol.RoomSnapshot
import dev.fortissimo.core.protocol.ServerMessage
import dev.fortissimo.core.session.JoinTarget
import dev.fortissimo.core.session.SyncStatus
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
}
