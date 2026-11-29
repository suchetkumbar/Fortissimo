package dev.fortissimo.app.ui

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.SliderColors
import androidx.compose.material3.SliderDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import java.util.Locale
import kotlin.math.abs
import kotlin.math.ln
import kotlin.math.roundToInt

/** A brushed-metal panel with an engraved legend, like a section of a hi-fi front plate. */
@Composable
fun Panel(
    legend: String?,
    modifier: Modifier = Modifier,
    trailing: @Composable (() -> Unit)? = null,
    content: @Composable ColumnScope.() -> Unit,
) {
    val shape = RoundedCornerShape(FortissimoSizes.panelRadius)
    Column(
        modifier =
            modifier
                .fillMaxWidth()
                .clip(shape)
                .background(FortissimoColors.panelBrush)
                .border(1.dp, FortissimoColors.border, shape)
                .padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        if (legend != null || trailing != null) {
            Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth()) {
                legend?.let { Text(it.uppercase(Locale.ROOT), style = LegendStyle, modifier = Modifier.weight(1f)) }
                trailing?.invoke()
            }
        }
        content()
    }
}

/** An indicator LED with a soft glow when lit. */
@Composable
fun Led(
    lit: Boolean,
    color: Color,
    modifier: Modifier = Modifier,
    size: Dp = 10.dp,
) {
    Canvas(modifier.size(size * 2)) {
        val r = this.size.minDimension / 4
        if (lit) {
            drawCircle(
                Brush.radialGradient(listOf(color.copy(alpha = 0.55f), Color.Transparent), center, r * 2),
                radius = r * 2,
            )
        }
        drawCircle(if (lit) color else FortissimoColors.ledOff, radius = r)
    }
}

/** Segments of a sync meter, lowest first, and how many light for an error of [errorMs]. */
const val METER_SEGMENTS = 12

/**
 * How many of [segments] light for |[errorMs]|: logarithmic from 0.1 ms (one segment) to 20 ms
 * (all), so a meter reads well across "perfect" (≤ 0.5 ms), "fine" (≤ 2 ms) and "audible" (≥ 5 ms).
 * Null (nothing measured) lights none.
 */
fun meterLevel(
    errorMs: Double?,
    segments: Int = METER_SEGMENTS,
): Int {
    if (errorMs == null || errorMs.isNaN()) return 0
    val e = abs(errorMs).coerceIn(0.1, 20.0)
    val fraction = ln(e / 0.1) / ln(20.0 / 0.1)
    return (1 + fraction * (segments - 1)).roundToInt().coerceIn(1, segments)
}

/** The colour of segment [index] (0-based): green while in step, amber getting close, red audible. */
fun meterColor(
    index: Int,
    segments: Int = METER_SEGMENTS,
): Color {
    val upperMs = 0.1 * Math.pow(200.0, index.toDouble() / (segments - 1))
    return when {
        upperMs <= 2.0 -> FortissimoColors.ok
        upperMs <= 5.0 -> FortissimoColors.warn
        else -> FortissimoColors.fail
    }
}

/** A segmented LED meter for a timing error, like a VU meter on a tape deck. */
@Composable
fun SyncMeter(
    errorMs: Double?,
    label: String,
    modifier: Modifier = Modifier,
    legend: String? = null,
) {
    val lit = meterLevel(errorMs)
    val reading = errorMs?.let { String.format(Locale.ROOT, "%.2f ms", abs(it)) } ?: "—"
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
        modifier = modifier.fillMaxWidth().semantics { contentDescription = "$label: $reading" },
    ) {
        legend?.let { Text(it.uppercase(Locale.ROOT), style = LegendStyle, modifier = Modifier.width(52.dp)) }
        Row(horizontalArrangement = Arrangement.spacedBy(3.dp), modifier = Modifier.weight(1f)) {
            for (i in 0 until METER_SEGMENTS) {
                Box(
                    Modifier
                        .weight(1f)
                        .height(10.dp)
                        .clip(RoundedCornerShape(2.dp))
                        .background(if (i < lit) meterColor(i) else FortissimoColors.ledOff),
                )
            }
        }
        Text(reading, fontFamily = ReadoutFamily, fontSize = 13.sp, color = FortissimoColors.foreground)
    }
}

/** Sliders in the panel palette: amber fill on an unlit-LED track. */
@Composable
fun studioSliderColors(): SliderColors =
    SliderDefaults.colors(
        thumbColor = FortissimoColors.accent,
        activeTrackColor = FortissimoColors.accent,
        inactiveTrackColor = FortissimoColors.ledOff,
        activeTickColor = Color.Transparent,
        inactiveTickColor = Color.Transparent,
        disabledThumbColor = FortissimoColors.muted,
        disabledActiveTrackColor = FortissimoColors.accentDim,
        disabledInactiveTrackColor = FortissimoColors.ledOff,
    )

/** The big round transport control: amber, glowing, with the word under the symbol. */
@Composable
fun PlayButton(
    playing: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
) {
    val label = if (playing) "Pause" else "Play"
    Column(
        horizontalAlignment = Alignment.CenterHorizontally,
        modifier =
            modifier
                .clip(RoundedCornerShape(24.dp))
                .clickable(enabled = enabled, role = Role.Button, onClick = onClick)
                .semantics(mergeDescendants = true) { contentDescription = label }
                .padding(8.dp),
    ) {
        Box(contentAlignment = Alignment.Center, modifier = Modifier.size(FortissimoSizes.playButton + 24.dp)) {
            if (enabled) {
                Box(
                    Modifier
                        .size(
                            FortissimoSizes.playButton + 24.dp,
                        ).background(FortissimoColors.accentGlow, CircleShape),
                )
            }
            Canvas(Modifier.size(FortissimoSizes.playButton)) {
                drawCircle(if (enabled) FortissimoColors.accent else FortissimoColors.accentDim)
                drawCircle(Color.Black.copy(alpha = 0.18f), radius = size.minDimension / 2 - 6.dp.toPx())
                val s = size.minDimension
                val ink = FortissimoColors.onAccent
                if (playing) {
                    val w = s * 0.09f
                    val h = s * 0.34f
                    drawRect(
                        ink,
                        Offset(s / 2 - w * 1.6f, s / 2 - h / 2),
                        androidx.compose.ui.geometry
                            .Size(w, h),
                    )
                    drawRect(
                        ink,
                        Offset(s / 2 + w * 0.6f, s / 2 - h / 2),
                        androidx.compose.ui.geometry
                            .Size(w, h),
                    )
                } else {
                    val path =
                        Path().apply {
                            moveTo(s * 0.41f, s * 0.31f)
                            lineTo(s * 0.71f, s * 0.5f)
                            lineTo(s * 0.41f, s * 0.69f)
                            close()
                        }
                    drawPath(path, ink)
                }
            }
        }
        Text(label.uppercase(Locale.ROOT), style = LegendStyle.copy(color = FortissimoColors.foreground))
    }
}

/** The name, set like a model badge, with the dynamics mark. */
@Composable
fun Wordmark(modifier: Modifier = Modifier) {
    Column(horizontalAlignment = Alignment.CenterHorizontally, modifier = modifier) {
        Text(
            "ff",
            fontFamily = FontFamily.Serif,
            fontStyle = FontStyle.Italic,
            fontWeight = FontWeight.Bold,
            fontSize = 64.sp,
            color = FortissimoColors.accent,
        )
        Text("FORTISSIMO", fontSize = 28.sp, fontWeight = FontWeight.Light, letterSpacing = 8.sp)
        Spacer(Modifier.height(6.dp))
        Box(Modifier.width(48.dp).height(2.dp).background(FortissimoColors.accent))
    }
}
