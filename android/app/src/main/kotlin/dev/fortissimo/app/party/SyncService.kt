package dev.fortissimo.app.party

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.wifi.WifiManager
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import dev.fortissimo.app.MainActivity
import dev.fortissimo.app.R

/**
 * Keeps a joined phone in the party while its screen is off: a foreground service (media playback,
 * since the phone is a speaker), a partial wake lock so the sync thread keeps running, and a Wi-Fi
 * low-latency lock against power-save latency spikes (pitfall 11).
 */
class SyncService : Service() {
    private var wakeLock: PowerManager.WakeLock? = null
    private var wifiLock: WifiManager.WifiLock? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(
        intent: Intent?,
        flags: Int,
        startId: Int,
    ): Int {
        val notification = notification()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK)
        } else {
            startForeground(NOTIFICATION_ID, notification)
        }
        acquireLocks()
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        wakeLock?.takeIf { it.isHeld }?.release()
        wifiLock?.takeIf { it.isHeld }?.release()
        super.onDestroy()
    }

    private fun acquireLocks() {
        if (wakeLock == null) {
            wakeLock =
                getSystemService(PowerManager::class.java)
                    .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "fortissimo:sync")
                    .apply { acquire(MAX_LOCK_MS) }
        }
        if (wifiLock == null) {
            val mode =
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    WifiManager.WIFI_MODE_FULL_LOW_LATENCY
                } else {
                    @Suppress("DEPRECATION")
                    WifiManager.WIFI_MODE_FULL_HIGH_PERF
                }
            wifiLock =
                getSystemService(WifiManager::class.java).createWifiLock(mode, "fortissimo:sync").apply { acquire() }
        }
    }

    private fun notification(): Notification {
        val manager = getSystemService(NotificationManager::class.java)
        manager.createNotificationChannel(
            NotificationChannel(CHANNEL_ID, "Party", NotificationManager.IMPORTANCE_LOW).apply {
                description = "Shown while this phone is part of a Fortissimo party"
            },
        )
        val open =
            PendingIntent.getActivity(
                this,
                0,
                Intent(this, MainActivity::class.java),
                PendingIntent.FLAG_IMMUTABLE,
            )
        return Notification
            .Builder(this, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_launcher_foreground)
            .setContentTitle("In a Fortissimo party")
            .setContentText("Keeping this phone in sync. Leave the party in the app to stop.")
            .setContentIntent(open)
            .setOngoing(true)
            .build()
    }

    private companion object {
        const val CHANNEL_ID = "party"
        const val NOTIFICATION_ID = 1

        /** Safety net: a party longer than 6 hours re-acquires on the next start. */
        const val MAX_LOCK_MS = 6 * 60 * 60 * 1000L
    }
}
