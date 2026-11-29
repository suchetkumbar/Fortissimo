package dev.fortissimo.app.ui

import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Shapes
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

/**
 * A speaker cabinet at night: warm walnut-black, cream type, valve-amber for what's playing and
 * what you can press, and green or red only where they mean something (in sync, trouble).
 */
object FortissimoColors {
    /** The chassis. */
    val background = Color(0xFF15110D)

    /** Panels sit slightly lighter, with a brushed gradient (see [panelBrush]). */
    val surface = Color(0xFF1F1A14)
    val surfaceHigh = Color(0xFF2A231B)

    /** Hairline panel edges. */
    val border = Color(0xFF3A3027)

    /** Cream type. */
    val foreground = Color(0xFFF3E8D5)
    val muted = Color(0xFFA6977F)

    /** Amber: the brand colour, active controls, the play button. */
    val accent = Color(0xFFFFAA2E)
    val accentDim = Color(0xFF6E4815)
    val onAccent = Color(0xFF1C1206)

    /** LED colours. */
    val ok = Color(0xFF8FD694)
    val warn = Color(0xFFFFAA2E)
    val fail = Color(0xFFFF6B57)
    val ledOff = Color(0xFF332A21)

    /** Cards are lit faintly from above. */
    val panelBrush = Brush.verticalGradient(listOf(Color(0xFF231D16), Color(0xFF1C1712)))

    /** The glow behind the play control. */
    val accentGlow = Brush.radialGradient(listOf(Color(0x55FFAA2E), Color(0x00FFAA2E)))
}

/** Party-proof sizes (BRIEF §6): touch targets well above the 48 dp minimum. */
object FortissimoSizes {
    val touchTarget = 56.dp
    val screenPadding = 20.dp
    val panelRadius = 14.dp
    val playButton = 96.dp
}

/** Readouts (ms, ppm) in sync details: monospaced so digits don't jump as they change. */
val ReadoutFamily = FontFamily.Monospace

/** Track titles and the party name, set like a record sleeve. */
val SleeveFamily = FontFamily.Serif

private val colorScheme =
    darkColorScheme(
        primary = FortissimoColors.accent,
        onPrimary = FortissimoColors.onAccent,
        primaryContainer = FortissimoColors.accentDim,
        onPrimaryContainer = FortissimoColors.foreground,
        secondary = FortissimoColors.ok,
        background = FortissimoColors.background,
        onBackground = FortissimoColors.foreground,
        surface = FortissimoColors.surface,
        onSurface = FortissimoColors.foreground,
        surfaceVariant = FortissimoColors.surfaceHigh,
        onSurfaceVariant = FortissimoColors.muted,
        surfaceContainer = FortissimoColors.surface,
        surfaceContainerHigh = FortissimoColors.surfaceHigh,
        outline = FortissimoColors.border,
        outlineVariant = FortissimoColors.border,
        error = FortissimoColors.fail,
    )

private val base = Typography()

private val typography =
    base.copy(
        headlineMedium = base.headlineMedium.copy(fontFamily = SleeveFamily),
        headlineSmall = base.headlineSmall.copy(fontFamily = SleeveFamily),
        titleMedium = base.titleMedium.copy(fontWeight = FontWeight.Medium),
        labelLarge = base.labelLarge.copy(fontWeight = FontWeight.SemiBold, letterSpacing = 0.3.sp),
    )

/** Section titles and small labels: quiet, sentence case. */
val LegendStyle =
    TextStyle(
        fontSize = 13.sp,
        fontWeight = FontWeight.Medium,
        letterSpacing = 0.2.sp,
        color = FortissimoColors.muted,
    )

private val shapes =
    Shapes(
        small = RoundedCornerShape(8.dp),
        medium = RoundedCornerShape(FortissimoSizes.panelRadius),
        large = RoundedCornerShape(20.dp),
    )

@Composable
fun FortissimoTheme(content: @Composable () -> Unit) {
    MaterialTheme(colorScheme = colorScheme, typography = typography, shapes = shapes, content = content)
}
