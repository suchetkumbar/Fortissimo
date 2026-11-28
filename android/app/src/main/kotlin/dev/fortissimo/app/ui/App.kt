package dev.fortissimo.app.ui

import android.content.Context
import android.os.Build
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.core.content.edit
import dev.fortissimo.app.devicecheck.AndroidDeviceCheckProbes
import dev.fortissimo.app.devicecheck.ClockProbe
import dev.fortissimo.app.devicecheck.DeviceCheckProbes
import dev.fortissimo.app.party.AndroidPartySession
import dev.fortissimo.app.party.PartySession

/** The app's screens. A handful, so plain state replaces a navigation library (as on the web, D-008). */
enum class Screen(
    val title: String,
) {
    Home("Fortissimo"),
    Host("Host a party"),
    Join("Join a party"),
    DeviceCheck("Device check"),
}

@Composable
fun FortissimoApp(
    probes: (Context) -> DeviceCheckProbes = { AndroidDeviceCheckProbes(it) },
    clockProbe: ClockProbe = ClockProbe.shared,
    session: (Context) -> PartySession = { AndroidPartySession.get(it) },
    /** A join link the app was opened with (deep link); shows the join screen when set. */
    joinLink: String? = null,
) {
    val context = LocalContext.current
    val deviceProbes = remember(context) { probes(context) }
    val party = remember(context) { session(context) }
    val prefs = remember(context) { context.getSharedPreferences("fortissimo.app", Context.MODE_PRIVATE) }
    var screen by rememberSaveable { mutableStateOf(Screen.Home) }
    LaunchedEffect(joinLink) { if (joinLink != null) screen = Screen.Join }
    BackHandler(enabled = screen != Screen.Home) { screen = Screen.Home }

    FortissimoTheme {
        Surface(modifier = Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
            val current = screen
            when (current) {
                Screen.Home -> {
                    HomeScreen(onNavigate = { screen = it })
                }

                Screen.DeviceCheck -> {
                    DeviceCheckScreen(deviceProbes, clockProbe, onBack = { screen = Screen.Home })
                }

                Screen.Join -> {
                    JoinScreen(
                        party,
                        clockProbe,
                        initialLink = joinLink.orEmpty(),
                        defaultName = Build.MODEL,
                        onBack = { screen = Screen.Home },
                    )
                }

                Screen.Host -> {
                    HostScreen(
                        party,
                        clockProbe,
                        initialServer = prefs.getString("server", "").orEmpty(),
                        onServerChosen = { prefs.edit { putString("server", it) } },
                        defaultName = Build.MODEL,
                        onBack = { screen = Screen.Home },
                    )
                }
            }
        }
    }
}

@Composable
private fun HomeScreen(onNavigate: (Screen) -> Unit) {
    Column(
        modifier =
            Modifier
                .fillMaxSize()
                .safeDrawingPadding()
                .padding(FortissimoSizes.screenPadding),
        verticalArrangement = Arrangement.spacedBy(16.dp, Alignment.CenterVertically),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Text(Screen.Home.title, style = MaterialTheme.typography.displaySmall)
        Text(
            "Every device in the room, one sound system.",
            style = MaterialTheme.typography.bodyLarge,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            textAlign = TextAlign.Center,
        )
        Spacer(Modifier.heightIn(min = 8.dp))
        Button(
            onClick = { onNavigate(Screen.Host) },
            modifier = Modifier.fillMaxWidth().heightIn(min = FortissimoSizes.touchTarget),
        ) { Text(Screen.Host.title) }
        OutlinedButton(
            onClick = { onNavigate(Screen.Join) },
            modifier = Modifier.fillMaxWidth().heightIn(min = FortissimoSizes.touchTarget),
        ) { Text(Screen.Join.title) }
        TextButton(
            onClick = { onNavigate(Screen.DeviceCheck) },
            modifier = Modifier.heightIn(min = FortissimoSizes.touchTarget),
        ) { Text("Check this device") }
    }
}
