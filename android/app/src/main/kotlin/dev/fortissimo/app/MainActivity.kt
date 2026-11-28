package dev.fortissimo.app

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import dev.fortissimo.app.devicecheck.ClockProbe
import dev.fortissimo.app.ui.FortissimoApp

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        setContent { FortissimoApp() }
    }

    // Each background → foreground trip tells whether the monotonic clock paused in sleep (M7.3).
    override fun onStart() {
        super.onStart()
        ClockProbe.shared.onStart()
    }

    override fun onStop() {
        ClockProbe.shared.onStop()
        super.onStop()
    }
}
