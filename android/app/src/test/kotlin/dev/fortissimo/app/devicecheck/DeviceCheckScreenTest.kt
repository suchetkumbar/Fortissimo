package dev.fortissimo.app.devicecheck

import android.Manifest
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import dev.fortissimo.app.ui.DeviceCheckScreen
import dev.fortissimo.app.ui.FortissimoTheme
import dev.fortissimo.core.audio.OutputTimestampAssessment
import dev.fortissimo.engine.AudioApi
import dev.fortissimo.engine.InputPreset
import dev.fortissimo.engine.MicProbeResult
import dev.fortissimo.engine.StreamInfo
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf

@RunWith(AndroidJUnit4::class)
class DeviceCheckScreenTest {
    @get:Rule
    val compose = createComposeRule()

    private val environment =
        EnvironmentFacts(
            manufacturer = "Acme",
            model = "Phone 9",
            androidRelease = "17",
            sdkInt = 37,
            lowLatencyFeature = true,
            proAudioFeature = false,
            nativeSampleRateHz = 48_000,
            nativeFramesPerBuffer = 192,
            unprocessedSourceSupported = true,
        )

    private val output =
        OutputCheck(
            stream =
                StreamInfo(
                    48_000,
                    192,
                    3_072,
                    2,
                    AudioApi.AAudio,
                    exclusive = true,
                    lowLatency = true,
                    deviceId = 3,
                ),
            route = "Phone speaker (Acme)",
            latencyMs = 21.5,
            timestamps = OutputTimestampAssessment.Ok(clockRatio = 1.00001, lagMs = 12.0),
            timestampSamples = 16,
        )

    private val mic =
        MicCheck(
            probe =
                MicProbeResult(
                    ok = true,
                    oboeResult = 0,
                    preset = InputPreset.Unprocessed,
                    fellBack = false,
                    sampleRateHz = 48_000,
                    framesPerBurst = 96,
                    audioApi = AudioApi.AAudio,
                    exclusive = true,
                    lowLatency = true,
                    deviceId = 7,
                    peak = 0.01f,
                    framesRead = 28_800,
                    timestampOk = true,
                ),
            route = "Built-in microphone (Acme)",
            echoCancelerAvailable = true,
            noiseSuppressorAvailable = true,
            gainControlAvailable = false,
        )

    private class FakeProbes(
        private val env: EnvironmentFacts,
        private val out: () -> OutputCheck,
        private val micCheck: () -> MicCheck,
    ) : DeviceCheckProbes {
        override fun environment() = env

        override fun output() = out()

        override fun mic() = micCheck()
    }

    private fun show(probes: DeviceCheckProbes) {
        compose.setContent { FortissimoTheme { DeviceCheckScreen(probes, ClockProbe(), onBack = {}) } }
    }

    private fun waitForText(text: String) {
        compose.waitUntil(timeoutMillis = 5_000) {
            compose.onAllNodesWithText(text, substring = true).fetchSemanticsNodes().isNotEmpty()
        }
    }

    @Test
    fun showsThePhoneBeforeAnyCheckRuns() {
        show(FakeProbes(environment, { output }, { mic }))
        compose.onNodeWithText("Acme Phone 9").assertIsDisplayed()
        compose.onNodeWithText("17 (API 37)").assertIsDisplayed()
    }

    @Test
    fun runsTheAudioCheckAndReportsTimestamps() {
        show(FakeProbes(environment, { output }, { mic }))
        compose.onNodeWithText("Run audio checks").performScrollTo().performClick()
        waitForText("OK · lag 12.0 ms")
        compose.onNodeWithText("AAudio").assertExists()
        compose.onNodeWithText("Phone speaker (Acme)").assertExists()
        compose.onNodeWithText("21.5 ms").assertExists()
    }

    @Test
    fun showsAFailedProbeAsAMessageInsteadOfCrashing() {
        show(FakeProbes(environment, { error("the output stream couldn't start") }, { mic }))
        compose.onNodeWithText("Run audio checks").performScrollTo().performClick()
        waitForText("the output stream couldn't start")
    }

    @Test
    fun testsTheMicrophoneOnceAllowed() {
        shadowOf(ApplicationProvider.getApplicationContext<android.app.Application>())
            .grantPermissions(Manifest.permission.RECORD_AUDIO)
        show(FakeProbes(environment, { output }, { mic }))
        compose.onNodeWithText("Test microphone").performScrollTo().performClick()
        waitForText("Unprocessed")
        compose.onNodeWithText("-40 dBFS").assertExists()
        compose.onNodeWithText("yes / yes / no").assertExists()
    }

    @Test
    fun theReportCarriesWhatWasMeasured() {
        val json =
            JSONObject(
                deviceCheckReportJson(
                    generatedAt = "2026-11-28T00:00:00Z",
                    appVersion = "0.0.1",
                    environment = environment,
                    output = ProbeState.Done(output),
                    mic = ProbeState.PermissionDenied,
                    clockGaps = listOf(ClockGap(monotonicMs = 1_000.0, boottimeMs = 90_000.0)),
                ),
            )
        assertEquals("Phone 9", json.getJSONObject("environment").getString("model"))
        assertEquals("ok", json.getJSONObject("output").getJSONObject("timestamps").getString("status"))
        assertEquals(12.0, json.getJSONObject("output").getJSONObject("timestamps").getDouble("lagMs"), 1e-9)
        assertEquals("permission denied", json.getString("mic"))
        assertEquals("pauses in sleep", json.getJSONObject("clock").getString("assessment"))
    }
}
