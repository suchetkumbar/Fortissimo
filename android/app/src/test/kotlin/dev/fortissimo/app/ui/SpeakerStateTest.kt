package dev.fortissimo.app.ui

import dev.fortissimo.core.protocol.AudioState
import dev.fortissimo.core.protocol.DeviceHealth
import dev.fortissimo.core.protocol.DeviceParams
import dev.fortissimo.core.protocol.Role
import dev.fortissimo.core.protocol.RoomDevice
import org.junit.Assert.assertEquals
import org.junit.Test

class SpeakerStateTest {
    private fun device(
        audio: AudioState = AudioState.Running,
        positionErrorMs: Double? = null,
        connected: Boolean = true,
        reported: Boolean = true,
    ) = RoomDevice(
        "dev_00000002",
        "Kitchen phone",
        Role.Guest,
        connected,
        emptyList(),
        if (reported) DeviceHealth(0.05, 5.2, 1.0, positionErrorMs, audio, true, 900.0) else null,
        null,
    )

    @Test
    fun idleSuspendedAudioIsFineButNotWhileTheRoomPlays() {
        val idle = device(AudioState.Suspended)
        assertEquals(SpeakerState.InSync, speakerState(idle, roomPlaying = false))
        assertEquals("In sync", speakerStatusText(idle, roomPlaying = false))
        assertEquals(SpeakerState.Trouble, speakerState(idle, roomPlaying = true))
        assertEquals("Audio paused on the device", speakerStatusText(idle, roomPlaying = true))
    }

    @Test
    fun audibleTimingErrorsAndInterruptionsAreTrouble() {
        assertEquals(SpeakerState.InSync, speakerState(device(positionErrorMs = 4.9), roomPlaying = true))
        assertEquals(SpeakerState.Trouble, speakerState(device(positionErrorMs = -5.1), roomPlaying = true))
        assertEquals("Out of step", speakerStatusText(device(positionErrorMs = 6.0), roomPlaying = true))
        assertEquals(
            "Interrupted by a call or another app",
            speakerStatusText(device(AudioState.Interrupted), roomPlaying = false),
        )
    }

    @Test
    fun aSpeakerThatReportsNoPlaybackWhileTheRoomPlaysIsSilent() {
        val track = "a".repeat(64)
        val silent = device().copy(readyTrackIds = listOf(track))
        assertEquals(SpeakerState.Trouble, speakerState(silent, roomPlaying = true, currentTrackId = track))
        assertEquals("Not playing", speakerStatusText(silent, roomPlaying = true, currentTrackId = track))
        val fetching = device()
        assertEquals(SpeakerState.Joining, speakerState(fetching, roomPlaying = true, currentTrackId = track))
        assertEquals("Getting the song…", speakerStatusText(fetching, roomPlaying = true, currentTrackId = track))
        val playing = device(positionErrorMs = 0.3).copy(readyTrackIds = listOf(track))
        assertEquals("In sync", speakerStatusText(playing, roomPlaying = true, currentTrackId = track))
    }

    @Test
    fun aMutedSpeakerSaysSo() {
        val muted = device().copy(params = DeviceParams(0.8, true, 0.0))
        assertEquals("Muted", speakerStatusText(muted, roomPlaying = true))
    }

    @Test
    fun awayAndJoiningSpeakers() {
        assertEquals(SpeakerState.Away, speakerState(device(connected = false), roomPlaying = true))
        assertEquals("Away", speakerStatusText(device(connected = false), roomPlaying = true))
        assertEquals(SpeakerState.Joining, speakerState(device(reported = false), roomPlaying = true))
        assertEquals("Joining…", speakerStatusText(device(reported = false), roomPlaying = true))
    }

    @Test
    fun describesTheStageForScreenReaders() {
        val stage = listOf(StageSpeaker(true, SpeakerState.InSync), StageSpeaker(false, SpeakerState.Away))
        assertEquals("2 speakers, 1 in sync", stageDescription(stage))
        assertEquals("1 speaker, 1 in sync", stageDescription(stage.take(1)))
    }
}
