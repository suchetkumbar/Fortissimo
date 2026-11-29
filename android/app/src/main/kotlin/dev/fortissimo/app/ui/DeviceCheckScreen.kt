package dev.fortissimo.app.ui

import android.Manifest
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.ContextCompat
import dev.fortissimo.app.devicecheck.ClockAssessment
import dev.fortissimo.app.devicecheck.ClockProbe
import dev.fortissimo.app.devicecheck.DeviceCheckProbes
import dev.fortissimo.app.devicecheck.MicCheck
import dev.fortissimo.app.devicecheck.OutputCheck
import dev.fortissimo.app.devicecheck.ProbeState
import dev.fortissimo.app.devicecheck.assessClock
import dev.fortissimo.app.devicecheck.deviceCheckReportJson
import dev.fortissimo.core.audio.OutputTimestampAssessment
import dev.fortissimo.engine.AudioApi
import dev.fortissimo.engine.AudioEngine
import dev.fortissimo.engine.InputPreset
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.time.Instant
import java.util.Locale
import kotlin.math.log10

private enum class Status { Ok, Warn, Fail, Info }

private val Status.color: Color
    get() =
        when (this) {
            Status.Ok -> FortissimoColors.ok
            Status.Warn -> FortissimoColors.warn
            Status.Fail -> FortissimoColors.fail
            Status.Info -> FortissimoColors.muted
        }

private fun fmt(
    pattern: String,
    vararg args: Any,
) = String.format(Locale.ROOT, pattern, *args)

/** Runs a blocking probe off the main thread and turns any failure into a readable state. */
private fun <T> CoroutineScope.runProbe(
    probe: () -> T,
    update: (ProbeState<T>) -> Unit,
) {
    update(ProbeState.Running)
    launch {
        val state =
            try {
                ProbeState.Done(withContext(Dispatchers.Default) { probe() })
            } catch (e: CancellationException) {
                throw e
            } catch (e: Throwable) {
                // includes UnsatisfiedLinkError if the native library is missing
                ProbeState.Failed(e.message ?: e.javaClass.simpleName)
            }
        update(state)
    }
}

@Composable
fun DeviceCheckScreen(
    probes: DeviceCheckProbes,
    clockProbe: ClockProbe,
    onBack: () -> Unit,
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val environment = remember { probes.environment() }
    var output by remember { mutableStateOf<ProbeState<OutputCheck>>(ProbeState.NotRun) }
    var mic by remember { mutableStateOf<ProbeState<MicCheck>>(ProbeState.NotRun) }

    val startMic = { scope.runProbe(probes::mic) { mic = it } }
    val requestMic =
        rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
            if (granted) startMic() else mic = ProbeState.PermissionDenied
        }

    Column(
        modifier =
            Modifier
                .fillMaxSize()
                .safeDrawingPadding()
                .verticalScroll(rememberScrollState())
                .padding(FortissimoSizes.screenPadding),
        verticalArrangement = Arrangement.spacedBy(16.dp),
    ) {
        TextButton(onClick = onBack, modifier = Modifier.heightIn(min = FortissimoSizes.touchTarget)) {
            Text("← Back")
        }
        Text(Screen.DeviceCheck.title, style = MaterialTheme.typography.headlineMedium)
        Text("What this phone can do for Fortissimo.", color = MaterialTheme.colorScheme.onSurfaceVariant)

        Section("Phone")
        Facts {
            Fact("Model", "${environment.manufacturer} ${environment.model}", Status.Info)
            Fact("Android", "${environment.androidRelease} (API ${environment.sdkInt})", Status.Info)
            Fact(
                "Low-latency audio feature",
                yesNo(environment.lowLatencyFeature),
                okIf(environment.lowLatencyFeature),
            )
            Fact("Pro audio feature", yesNo(environment.proAudioFeature), Status.Info)
            Fact(
                "Native sample rate / buffer",
                "${environment.nativeSampleRateHz ?: "?"} Hz / ${environment.nativeFramesPerBuffer ?: "?"} frames",
                Status.Info,
            )
        }

        Section("Audio output")
        Text(
            "Plays silence for about a second to measure the audio clock.",
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        Button(
            onClick = { scope.runProbe(probes::output) { output = it } },
            enabled = output != ProbeState.Running,
            modifier = Modifier.fillMaxWidth().heightIn(min = FortissimoSizes.touchTarget),
        ) { Text(if (output == ProbeState.Running) "Measuring…" else "Run audio checks") }
        OutputResult(output)

        Section("Microphone")
        Text(
            "Fortissimo listens to the room to measure when each phone's sound really arrives. Sound is " +
                "analysed on this phone only and never recorded or sent. This test asks for permission, " +
                "listens for half a second with all processing off, and releases the microphone.",
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        OutlinedButton(
            onClick = {
                val granted =
                    ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) ==
                        PackageManager.PERMISSION_GRANTED
                if (granted) startMic() else requestMic.launch(Manifest.permission.RECORD_AUDIO)
            },
            enabled = mic != ProbeState.Running,
            modifier = Modifier.fillMaxWidth().heightIn(min = FortissimoSizes.touchTarget),
        ) { Text(if (mic == ProbeState.Running) "Listening…" else "Test microphone") }
        MicResult(mic)

        Section("Clock in sleep")
        Text(
            "Unplug the phone, lock the screen for two minutes, then come back here. This shows whether " +
                "the phone's monotonic clock stops while it sleeps.",
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        Facts { ClockResult(assessClock(clockProbe.gaps), clockProbe.gaps.size) }

        Section("Test tone")
        ToneTest()

        Section("Report")
        val report =
            deviceCheckReportJson(
                generatedAt = Instant.now().toString(),
                appVersion = appVersion(context),
                environment = environment,
                output = output,
                mic = mic,
                clockGaps = clockProbe.gaps.toList(),
            )
        Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            OutlinedButton(
                onClick = { copyToClipboard(context, report) },
                modifier = Modifier.heightIn(min = FortissimoSizes.touchTarget),
            ) { Text("Copy report") }
            OutlinedButton(
                onClick = { share(context, report) },
                modifier = Modifier.heightIn(min = FortissimoSizes.touchTarget),
            ) { Text("Share report") }
        }
        Facts {
            SelectionContainer {
                Text(
                    report,
                    fontFamily = FontFamily.Monospace,
                    fontSize = 11.sp,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
    }
}

@Composable
private fun OutputResult(state: ProbeState<OutputCheck>) {
    when (state) {
        ProbeState.NotRun, ProbeState.Running, ProbeState.PermissionDenied -> {
            // nothing to show yet
        }

        is ProbeState.Failed -> {
            Facts { Fact("Audio output", state.message, Status.Fail) }
        }

        is ProbeState.Done -> {
            Facts { OutputFacts(state.value) }
        }
    }
}

@Composable
private fun OutputFacts(o: OutputCheck) {
    Fact(
        "Audio API",
        o.stream.audioApi.name,
        if (o.stream.audioApi ==
            AudioApi.AAudio
        ) {
            Status.Ok
        } else {
            Status.Warn
        },
    )
    Fact("Sample rate", "${o.stream.sampleRateHz} Hz", Status.Info)
    Fact("Burst / buffer", "${o.stream.framesPerBurst} / ${o.stream.bufferCapacityFrames} frames", Status.Info)
    Fact(
        "Exclusive / low latency",
        "${yesNo(o.stream.exclusive)} / ${yesNo(o.stream.lowLatency)}",
        okIf(o.stream.lowLatency),
    )
    Fact("Output", o.route, Status.Info)
    Fact("Latency (Oboe estimate)", o.latencyMs?.let { fmt("%.1f ms", it) } ?: "not available", Status.Info)
    val (text, status) = describeTimestamps(o.timestamps)
    Fact("Output timestamps", text, status)
}

private fun describeTimestamps(a: OutputTimestampAssessment): Pair<String, Status> =
    when (a) {
        is OutputTimestampAssessment.Ok -> {
            fmt("OK · lag %.1f ms · clock ratio %.5f", a.lagMs, a.clockRatio) to
                Status.Ok
        }

        OutputTimestampAssessment.Missing -> {
            "not available; acoustic measurement will be needed" to Status.Warn
        }

        OutputTimestampAssessment.Zeros -> {
            "returns zeros; not usable" to Status.Warn
        }

        OutputTimestampAssessment.Stalled -> {
            "not advancing; not usable" to Status.Warn
        }

        is OutputTimestampAssessment.Implausible -> {
            "implausible (${a.reason}); not trusted" to Status.Warn
        }
    }

@Composable
private fun MicResult(state: ProbeState<MicCheck>) {
    when (state) {
        ProbeState.NotRun, ProbeState.Running -> {
            // nothing to show yet
        }

        ProbeState.PermissionDenied -> {
            Facts { Fact("Microphone", "permission denied: this phone can play but not measure", Status.Fail) }
        }

        is ProbeState.Failed -> {
            Facts { Fact("Microphone", state.message, Status.Fail) }
        }

        is ProbeState.Done -> {
            Facts { MicFacts(state.value) }
        }
    }
}

@Composable
private fun MicFacts(m: MicCheck) {
    if (!m.probe.ok) {
        Fact("Microphone", "couldn't open the input stream (Oboe result ${m.probe.oboeResult})", Status.Fail)
        return
    }
    val presetStatus = if (m.probe.preset == InputPreset.Unprocessed) Status.Ok else Status.Warn
    val presetText = m.probe.preset.name + if (m.probe.fellBack) " (unprocessed was refused)" else ""
    Fact("Input preset", presetText, presetStatus)
    val dbfs = if (m.probe.peak > 0f) fmt("%.0f dBFS", 20 * log10(m.probe.peak)) else "silence"
    Fact("Peak level", dbfs, if (m.probe.peak > 0f) Status.Ok else Status.Warn)
    Fact("Sample rate / burst", "${m.probe.sampleRateHz} Hz / ${m.probe.framesPerBurst} frames", Status.Info)
    Fact("Input timestamps", yesNo(m.probe.timestampOk), okIf(m.probe.timestampOk))
    Fact("Input", m.route, Status.Info)
    Fact(
        "Effects on this phone (AEC / NS / AGC)",
        "${yesNo(
            m.echoCancelerAvailable,
        )} / ${yesNo(m.noiseSuppressorAvailable)} / ${yesNo(m.gainControlAvailable)}",
        Status.Info,
    )
}

@Composable
private fun ClockResult(
    assessment: ClockAssessment,
    gaps: Int,
) {
    when (assessment) {
        ClockAssessment.NoData -> {
            Fact("Monotonic clock", "no screen-off yet", Status.Info)
        }

        is ClockAssessment.Inconclusive -> {
            Fact(
                "Monotonic clock",
                fmt("only %.0f s away so far; lock it for longer", assessment.maxAwayMs / 1000),
                Status.Info,
            )
        }

        is ClockAssessment.KeepsRunning -> {
            Fact(
                "Monotonic clock",
                fmt("kept running through %.0f s away (%d checks)", assessment.maxAwayMs / 1000, gaps),
                Status.Ok,
            )
        }

        is ClockAssessment.PausesInSleep -> {
            Fact(
                "Monotonic clock",
                fmt(
                    "paused %.1f s during %.0f s asleep: sync re-bursts after wake",
                    assessment.maxPausedMs / 1000,
                    assessment.awayMs / 1000,
                ),
                Status.Warn,
            )
        }
    }
}

@Composable
private fun ToneTest() {
    // The native library loads on first use only, so the screen renders in JVM UI tests.
    var engine by remember { mutableStateOf<AudioEngine?>(null) }
    var playing by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    DisposableEffect(Unit) { onDispose { engine?.close() } }

    Button(
        onClick = {
            val current = engine ?: AudioEngine().also { engine = it }
            if (playing) {
                current.setToneGain(0f)
                current.stop()
                playing = false
            } else if (current.start()) {
                current.setToneFrequency(440.0)
                current.setToneGain(0.2f)
                error = null
                playing = true
            } else {
                error = "The audio engine couldn't start (see logcat, tag FortissimoEngine)."
            }
        },
        modifier = Modifier.fillMaxWidth().heightIn(min = FortissimoSizes.touchTarget),
    ) { Text(if (playing) "Stop test tone" else "Play test tone") }
    error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
}

@Composable
private fun Section(title: String) {
    Text(title, style = MaterialTheme.typography.titleLarge, modifier = Modifier.padding(top = 8.dp))
}

/** A group of measured facts, as one panel. */
@Composable
private fun Facts(content: @Composable ColumnScope.() -> Unit) {
    Panel(legend = null, content = content)
}

/** One measured fact: a status LED (unlit for plain information), the label, then the value. */
@Composable
private fun Fact(
    label: String,
    value: String,
    status: Status,
) {
    Row(modifier = Modifier.fillMaxWidth(), verticalAlignment = Alignment.Top) {
        Led(lit = status != Status.Info, color = status.color, modifier = Modifier.padding(top = 2.dp))
        Column(modifier = Modifier.weight(1f).padding(start = 8.dp)) {
            Text(label, style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.onSurfaceVariant)
            Text(value, color = if (status == Status.Fail) status.color else MaterialTheme.colorScheme.onBackground)
        }
    }
}

private fun yesNo(value: Boolean) = if (value) "yes" else "no"

private fun okIf(value: Boolean) = if (value) Status.Ok else Status.Warn

private fun appVersion(context: Context): String =
    context.packageManager.getPackageInfo(context.packageName, 0).versionName ?: "unknown"

private fun copyToClipboard(
    context: Context,
    text: String,
) {
    context
        .getSystemService(
            ClipboardManager::class.java,
        ).setPrimaryClip(ClipData.newPlainText("Fortissimo device check", text))
}

private fun share(
    context: Context,
    text: String,
) {
    val send =
        Intent(Intent.ACTION_SEND).apply {
            type = "text/plain"
            putExtra(Intent.EXTRA_TEXT, text)
        }
    context.startActivity(Intent.createChooser(send, "Share device check").addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
}
