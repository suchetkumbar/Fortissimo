package dev.fortissimo.app.ui

import android.Manifest
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.OpenableColumns
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import com.google.zxing.BarcodeFormat
import com.google.zxing.EncodeHintType
import com.google.zxing.qrcode.QRCodeWriter
import dev.fortissimo.app.devicecheck.ClockProbe
import dev.fortissimo.app.party.PartyState
import dev.fortissimo.app.party.TrackUpload
import java.util.Locale

/** A QR code drawn straight from zxing's bit matrix (no bitmap, no camera dependency). */
@Composable
fun QrCode(
    text: String,
    size: Dp,
    modifier: Modifier = Modifier,
) {
    val matrix =
        remember(text) {
            QRCodeWriter().encode(text, BarcodeFormat.QR_CODE, 0, 0, mapOf(EncodeHintType.MARGIN to 2))
        }
    Canvas(
        modifier =
            modifier
                .size(size)
                .background(Color.White, RoundedCornerShape(8.dp))
                .semantics { contentDescription = "QR code for $text" },
    ) {
        val cell = this.size.width / matrix.width
        for (y in 0 until matrix.height) {
            for (x in 0 until matrix.width) {
                if (matrix[x, y]) drawRect(Color.Black, Offset(x * cell, y * cell), Size(cell, cell))
            }
        }
    }
}

/** Live sync internals for testing on real phones (BRIEF §6). */
private fun positionErrorText(state: PartyState): String =
    state.positionErrorMs?.let { String.format(Locale.ROOT, "%+.2f ms", it) }
        ?: if (state.playing) "measuring…" else "not playing"

@Composable
fun SyncOverlay(
    state: PartyState,
    clockProbe: ClockProbe,
) {
    val e = state.estimate

    fun f(
        pattern: String,
        vararg args: Any,
    ) = String.format(Locale.ROOT, pattern, *args)
    val rows =
        listOf(
            "Clock offset" to (e?.let { f("%.3f ms", it.offsetMs) } ?: "—"),
            "± uncertainty (1σ)" to (e?.let { f("%.3f ms", it.offsetUncertaintyMs) } ?: "—"),
            "RTT floor" to (e?.let { f("%.2f ms", it.rttFloorMs) } ?: "—"),
            "Drift" to (e?.let { f("%.1f ppm (%s)", it.driftPpm, it.driftSource.name.lowercase()) } ?: "—"),
            "Samples used / kept" to (e?.let { "${it.usedCount} / ${it.sampleCount}" } ?: "—"),
            "Position error" to positionErrorText(state),
            "Clock jumps" to state.jumpResets.toString(),
            "Screen-off clock gaps" to clockProbe.gaps.size.toString(),
            "Device" to (state.welcome?.let { "${it.deviceId} (${it.role.name.lowercase()})" } ?: "—"),
            "Room" to (state.room?.let { "${it.code} · ${it.devices.size} devices" } ?: "—"),
            "Volume / muted" to (state.params?.let { f("%.2f / %s", it.gain, it.muted) } ?: "default"),
            "Invalid frames" to state.invalidFrames.toString(),
        )
    Column(
        modifier =
            Modifier
                .fillMaxWidth()
                .background(MaterialTheme.colorScheme.surface, RoundedCornerShape(12.dp))
                .padding(12.dp),
    ) {
        for ((label, value) in rows) {
            Row(modifier = Modifier.fillMaxWidth().padding(vertical = 2.dp)) {
                Text(label, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.weight(1f))
                Text(value)
            }
        }
    }
}

/**
 * Android 13+ hides a foreground service's notification without POST_NOTIFICATIONS. The service runs
 * either way, so this only asks once and never blocks joining.
 */
@Composable
fun rememberNotificationPermissionAsker(): () -> Unit {
    val context = LocalContext.current
    val launcher = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { }
    return remember(context) {
        {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
                ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) !=
                PackageManager.PERMISSION_GRANTED
            ) {
                launcher.launch(Manifest.permission.POST_NOTIFICATIONS)
            }
        }
    }
}

/** The system file picker for audio (Storage Access Framework); no storage permission needed. */
@Composable
fun rememberTrackPicker(onPicked: (List<TrackUpload>) -> Unit): () -> Unit {
    val context = LocalContext.current
    val launcher =
        rememberLauncherForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { uris: List<Uri> ->
            val resolver = context.contentResolver
            onPicked(
                uris.map { uri ->
                    var name = uri.lastPathSegment ?: "track"
                    var size: Long? = null
                    resolver
                        .query(
                            uri,
                            arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE),
                            null,
                            null,
                            null,
                        )?.use { c ->
                            if (c.moveToFirst()) {
                                c.getString(0)?.let { name = it }
                                if (!c.isNull(1)) size = c.getLong(1)
                            }
                        }
                    TrackUpload(name, size) { checkNotNull(resolver.openInputStream(uri)) { "can't open $name" } }
                },
            )
        }
    return { launcher.launch(arrayOf("audio/*")) }
}
