package dev.fortissimo.app.party

import android.net.ConnectivityManager
import android.net.Network

/**
 * Tells the session when the default network goes away or a new one arrives (Wi-Fi handover,
 * Wi-Fi ↔ mobile), so it reconnects at once instead of waiting for TCP to notice.
 */
class NetworkWatcher(
    private val connectivity: ConnectivityManager,
    private val onLost: () -> Unit,
    private val onAvailable: () -> Unit,
) {
    private var registered = false

    private val callback =
        object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: Network) = onAvailable()

            override fun onLost(network: Network) = onLost()
        }

    fun start() {
        if (registered) return
        connectivity.registerDefaultNetworkCallback(callback)
        registered = true
    }

    fun stop() {
        if (!registered) return
        runCatching { connectivity.unregisterNetworkCallback(callback) }
        registered = false
    }
}
