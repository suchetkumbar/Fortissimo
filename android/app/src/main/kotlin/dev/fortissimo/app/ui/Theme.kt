package dev.fortissimo.app.ui

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp

/** Same palette as the web client (packages/web/src/styles.css). */
object FortissimoColors {
    val background = Color(0xFF0D0F14)
    val surface = Color(0xFF161A22)
    val border = Color(0xFF262C38)
    val foreground = Color(0xFFEEF1F6)
    val muted = Color(0xFF8B93A7)
    val accent = Color(0xFF7C9CFF)
    val ok = Color(0xFF4ADE80)
    val warn = Color(0xFFFBBF24)
    val fail = Color(0xFFF87171)
}

/** Party-proof sizes (BRIEF §6): touch targets well above the 48 dp minimum. */
object FortissimoSizes {
    val touchTarget = 56.dp
    val screenPadding = 20.dp
}

private val colorScheme =
    darkColorScheme(
        primary = FortissimoColors.accent,
        onPrimary = Color(0xFF0B0D12),
        background = FortissimoColors.background,
        onBackground = FortissimoColors.foreground,
        surface = FortissimoColors.surface,
        onSurface = FortissimoColors.foreground,
        surfaceVariant = FortissimoColors.surface,
        onSurfaceVariant = FortissimoColors.muted,
        outline = FortissimoColors.border,
        error = FortissimoColors.fail,
    )

@Composable
fun FortissimoTheme(content: @Composable () -> Unit) {
    MaterialTheme(colorScheme = colorScheme, content = content)
}
