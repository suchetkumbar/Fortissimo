package dev.fortissimo.app.ui

import android.provider.Settings
import androidx.compose.animation.core.withInfiniteAnimationFrameNanos
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import dev.fortissimo.core.protocol.AudioState
import dev.fortissimo.core.protocol.RoomDevice
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.pow
import kotlin.math.sin

/** How a speaker in the room is doing, in the words and colours the screens use. */
enum class SpeakerState { InSync, Joining, Trouble, Away }

/** One dot on the stage's outer ring. */
data class StageSpeaker(
    val self: Boolean,
    val state: SpeakerState,
)

/** Further from the shared timeline than this is audible as an echo (the meters turn red here too). */
internal const val OUT_OF_STEP_MS = 5.0

/**
 * While the room plays a track, a speaker that has it but reports no playback position is making
 * no sound (a browser holding audio back, say); one without it is still fetching it.
 */
private fun silentWhilePlaying(
    d: RoomDevice,
    roomPlaying: Boolean,
    currentTrackId: String?,
): SpeakerState? {
    if (!roomPlaying || currentTrackId == null || d.health?.positionErrorMs != null) return null
    return if (currentTrackId in d.readyTrackIds) SpeakerState.Trouble else SpeakerState.Joining
}

/** [d]'s state; an idle device's audio is suspended, which only matters while the room is playing. */
internal fun speakerState(
    d: RoomDevice,
    roomPlaying: Boolean,
    currentTrackId: String? = null,
): SpeakerState {
    if (!d.connected) return SpeakerState.Away
    val h = d.health ?: return SpeakerState.Joining
    val audioTrouble =
        when (h.audioState) {
            AudioState.Running -> false
            AudioState.Suspended -> roomPlaying
            AudioState.Interrupted, AudioState.Closed -> true
        }
    val outOfStep = h.positionErrorMs?.let { abs(it) > OUT_OF_STEP_MS } == true
    if (audioTrouble || outOfStep) return SpeakerState.Trouble
    return silentWhilePlaying(d, roomPlaying, currentTrackId) ?: SpeakerState.InSync
}

/** e.g. "In sync", "Interrupted by a call or another app". */
internal fun speakerStatusText(
    d: RoomDevice,
    roomPlaying: Boolean,
    currentTrackId: String? = null,
): String {
    if (!d.connected) return "Away"
    val h = d.health ?: return "Joining…"
    val silent = silentWhilePlaying(d, roomPlaying, currentTrackId)
    return when {
        d.params?.muted == true -> "Muted"
        h.audioState == AudioState.Interrupted -> "Interrupted by a call or another app"
        h.audioState == AudioState.Closed -> "Audio stopped"
        h.audioState == AudioState.Suspended && roomPlaying -> "Audio paused on the device"
        h.positionErrorMs?.let { abs(it) > OUT_OF_STEP_MS } == true -> "Out of step"
        silent == SpeakerState.Joining -> "Getting the song…"
        silent == SpeakerState.Trouble -> "Not playing"
        else -> "In sync"
    }
}

/** e.g. "3 speakers, 2 in sync". */
internal fun stageDescription(speakers: List<StageSpeaker>): String {
    val n = speakers.size
    val inSync = speakers.count { it.state == SpeakerState.InSync }
    return "$n ${if (n == 1) "speaker" else "speakers"}, $inSync in sync"
}

/** One pulse per period of the shared clock, so every phone in the room pulses at the same instant. */
private const val PULSE_PERIOD_MS = 1000.0

/**
 * The room as a speaker cone: each speaker is a dot on the outer ring and, while music plays, the
 * cone kicks and a ring of sound leaves it once a second on the server's clock. Phones that are in
 * sync pulse together, which is the point of the whole app, made visible.
 */
@Composable
fun PulseStage(
    speakers: List<StageSpeaker>,
    playing: Boolean,
    serverNowMs: () -> Double?,
    modifier: Modifier = Modifier,
) {
    val reduceMotion = rememberReducedMotion()
    val now by rememberUpdatedState(serverNowMs)
    var phase by remember { mutableFloatStateOf(-1f) }
    LaunchedEffect(playing, reduceMotion) {
        phase = -1f
        if (!playing || reduceMotion) return@LaunchedEffect
        while (true) {
            withInfiniteAnimationFrameNanos {
                phase = now()?.let { ((it % PULSE_PERIOD_MS) / PULSE_PERIOD_MS).toFloat() } ?: -1f
            }
        }
    }
    val c = FortissimoColors
    Canvas(modifier.fillMaxWidth().aspectRatio(1f).semantics { contentDescription = stageDescription(speakers) }) {
        val mid = center
        val r = size.minDimension / 2
        val hairline = 1.dp.toPx()
        val p = phase
        val beat = if (p >= 0f) (1f - p).pow(6) else 0f

        for (f in listOf(0.84f, 0.66f, 0.5f)) drawCircle(c.border, r * f, mid, style = Stroke(hairline))
        if (p >= 0f) {
            drawCircle(
                c.accent.copy(alpha = 0.55f * (1f - p)),
                r * (0.34f + 0.5f * p),
                mid,
                style = Stroke(hairline + 5.dp.toPx() * (1f - p)),
            )
        }

        val cone = r * 0.34f
        drawCircle(Brush.radialGradient(listOf(c.surfaceHigh, c.background), mid, cone), cone, mid)
        drawCircle(c.accent.copy(alpha = 0.18f + 0.5f * beat), cone * 0.93f, mid, style = Stroke(3.dp.toPx()))
        drawCircle(c.border, cone * 0.7f, mid, style = Stroke(hairline))
        val cap = cone * (0.36f + 0.05f * beat)
        drawCircle(
            Brush.radialGradient(listOf(c.accent, c.accentDim), mid + Offset(-cap * 0.35f, -cap * 0.35f), cap * 1.7f),
            cap,
            mid,
        )

        speakers.forEachIndexed { i, s ->
            val angle = -PI / 2 + 2 * PI * i / speakers.size
            val pos = mid + Offset((cos(angle) * r * 0.84f).toFloat(), (sin(angle) * r * 0.84f).toFloat())
            val color =
                when (s.state) {
                    SpeakerState.InSync -> c.ok
                    SpeakerState.Joining -> c.muted
                    SpeakerState.Trouble -> c.fail
                    SpeakerState.Away -> c.ledOff
                }
            val dot = (if (s.self) 9 else 7).dp.toPx()
            if (s.state == SpeakerState.InSync &&
                beat > 0f
            ) {
                drawCircle(color.copy(alpha = 0.4f * beat), dot * 2f, pos)
            }
            drawCircle(c.background, dot + 4.dp.toPx(), pos)
            drawCircle(color, dot, pos)
            if (s.self) drawCircle(c.foreground, dot + 2.dp.toPx(), pos, style = Stroke(hairline * 1.5f))
        }
    }
}

/** The system's "remove animations" setting (animator scale 0). */
@Composable
private fun rememberReducedMotion(): Boolean {
    val context = LocalContext.current
    return remember(context) {
        Settings.Global.getFloat(context.contentResolver, Settings.Global.ANIMATOR_DURATION_SCALE, 1f) == 0f
    }
}
