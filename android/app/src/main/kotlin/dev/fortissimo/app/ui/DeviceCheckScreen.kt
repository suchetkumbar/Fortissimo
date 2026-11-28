package dev.fortissimo.app.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import dev.fortissimo.engine.AudioEngine
import dev.fortissimo.engine.StreamInfo

/** For now: a test tone through the native engine (M6.4). The full device check arrives in M7. */
@Composable
fun DeviceCheckScreen(onBack: () -> Unit) {
    // The native library loads on first use only, so this screen renders in JVM UI tests.
    var engine by remember { mutableStateOf<AudioEngine?>(null) }
    var playing by remember { mutableStateOf(false) }
    var info by remember { mutableStateOf<StreamInfo?>(null) }
    var error by remember { mutableStateOf<String?>(null) }

    DisposableEffect(Unit) {
        onDispose { engine?.close() }
    }

    Column(
        modifier =
            Modifier
                .fillMaxSize()
                .safeDrawingPadding()
                .padding(FortissimoSizes.screenPadding),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        TextButton(onClick = onBack, modifier = Modifier.heightIn(min = FortissimoSizes.touchTarget)) {
            Text("← Back")
        }
        Text(Screen.DeviceCheck.title, style = MaterialTheme.typography.headlineMedium)
        Text(
            "Plays a quiet 440 Hz tone through the low-latency audio engine. Full checks come in M7.",
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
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
                    info = current.streamInfo()
                    error = null
                    playing = true
                } else {
                    error = "The audio engine couldn't start (see logcat, tag FortissimoEngine)."
                }
            },
            modifier = Modifier.fillMaxWidth().heightIn(min = FortissimoSizes.touchTarget),
        ) { Text(if (playing) "Stop test tone" else "Play test tone") }
        error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
        info?.let { stream ->
            Text("Audio API: ${stream.audioApi}")
            Text("Sample rate: ${stream.sampleRateHz} Hz")
            Text("Burst: ${stream.framesPerBurst} frames · buffer capacity ${stream.bufferCapacityFrames} frames")
            Text("Exclusive: ${stream.exclusive} · low latency: ${stream.lowLatency}")
        }
    }
}
