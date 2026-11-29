package dev.fortissimo.app.party

import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager

/**
 * Holds media audio focus while this phone is a speaker and reports who has it. The player keeps
 * running when focus goes (so it stays on the shared timeline); the session only silences it.
 */
class AudioFocusKeeper(
    private val audio: AudioManager,
    private val onChange: (AudioFocus) -> Unit,
) {
    private val request =
        AudioFocusRequest
            .Builder(AudioManager.AUDIOFOCUS_GAIN)
            .setAudioAttributes(
                AudioAttributes
                    .Builder()
                    .setUsage(AudioAttributes.USAGE_MEDIA)
                    .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)
                    .build(),
            )
            // we lower our own volume when asked to duck, so it applies to the native stream too
            .setWillPauseWhenDucked(true)
            .setOnAudioFocusChangeListener { change -> onChange(focusFor(change)) }
            .build()

    /** Asks for focus; reports [AudioFocus.Full] or [AudioFocus.Lost] at once. */
    fun request() {
        val granted = audio.requestAudioFocus(request) == AudioManager.AUDIOFOCUS_REQUEST_GRANTED
        onChange(if (granted) AudioFocus.Full else AudioFocus.Lost)
    }

    fun abandon() {
        audio.abandonAudioFocusRequest(request)
    }

    companion object {
        fun focusFor(change: Int): AudioFocus =
            when (change) {
                AudioManager.AUDIOFOCUS_GAIN -> AudioFocus.Full
                AudioManager.AUDIOFOCUS_LOSS_TRANSIENT_CAN_DUCK -> AudioFocus.Ducked
                AudioManager.AUDIOFOCUS_LOSS_TRANSIENT -> AudioFocus.TransientLoss
                else -> AudioFocus.Lost
            }
    }
}
