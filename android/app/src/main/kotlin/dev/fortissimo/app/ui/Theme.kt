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
 * "Hi-fi studio": matte black chassis, brushed-metal panels, warm off-white legends, amber
 * indicators, and LED greens and reds only where they mean something (in step, trouble).
 */
object FortissimoColors {
    /** The chassis. */
    val background = Color(0xFF0B0B0C)

    /** Panels sit slightly lighter, with a brushed gradient (see [panelBrush]). */
    val surface = Color(0xFF16161A)
    val surfaceHigh = Color(0xFF1E1E23)

    /** Hairline panel edges. */
    val border = Color(0xFF2C2C32)

    /** Warm white legends, like screen-printed text on gear. */
    val foreground = Color(0xFFEDE6DA)
    val muted = Color(0xFF8E877C)

    /** Amber: the brand colour, active controls, the play button. */
    val accent = Color(0xFFFFB238)
    val accentDim = Color(0xFF6B4A17)
    val onAccent = Color(0xFF1A1206)

    /** LED colours. */
    val ok = Color(0xFF7BD88F)
    val warn = Color(0xFFFFB238)
    val fail = Color(0xFFFF5A4E)
    val ledOff = Color(0xFF2A2A2F)

    /** Brushed aluminium, top-lit. */
    val panelBrush =
        Brush.verticalGradient(listOf(Color(0xFF1C1C21), Color(0xFF141417), Color(0xFF111114)))

    /** The glow behind the play control. */
    val accentGlow = Brush.radialGradient(listOf(Color(0x66FFB238), Color(0x00FFB238)))
}

/** Party-proof sizes (BRIEF §6): touch targets well above the 48 dp minimum. */
object FortissimoSizes {
    val touchTarget = 56.dp
    val screenPadding = 20.dp
    val panelRadius = 14.dp
    val playButton = 96.dp
}

/** Readouts (ms, ppm, codes) in a monospaced face so digits don't jump as they change. */
val ReadoutFamily = FontFamily.Monospace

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
        displaySmall = base.displaySmall.copy(fontWeight = FontWeight.Light, letterSpacing = 6.sp),
        headlineMedium = base.headlineMedium.copy(fontWeight = FontWeight.Light, letterSpacing = 1.sp),
        headlineSmall = base.headlineSmall.copy(fontWeight = FontWeight.Medium, letterSpacing = 2.sp),
        titleMedium = base.titleMedium.copy(fontWeight = FontWeight.Medium),
        labelLarge = base.labelLarge.copy(fontWeight = FontWeight.SemiBold, letterSpacing = 1.5.sp),
    )

/** Engraved panel legends: small, spaced capitals. */
val LegendStyle =
    TextStyle(
        fontSize = 11.sp,
        fontWeight = FontWeight.SemiBold,
        letterSpacing = 2.4.sp,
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
