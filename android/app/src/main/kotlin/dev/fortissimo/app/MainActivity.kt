package dev.fortissimo.app

import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import dev.fortissimo.app.devicecheck.ClockProbe
import dev.fortissimo.app.party.AndroidPartySession
import dev.fortissimo.app.ui.FortissimoApp

class MainActivity : ComponentActivity() {
    /** fortissimo://join?... from the web join page ("Open in the Fortissimo app"). */
    private var joinLink by mutableStateOf<String?>(null)

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        joinLink = intent?.dataString
        setContent { FortissimoApp(joinLink = joinLink) }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        intent.dataString?.let { joinLink = it }
    }

    override fun onStart() {
        super.onStart()
        // Back from the background: the clock may have paused in sleep (M7.3), so re-converge fast.
        ClockProbe.shared.onStart()
        AndroidPartySession.get(this).apply {
            visible = true
            resync()
        }
    }

    override fun onStop() {
        ClockProbe.shared.onStop()
        AndroidPartySession.get(this).visible = false
        super.onStop()
    }
}
