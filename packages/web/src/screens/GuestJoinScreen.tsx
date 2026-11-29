import { applyMap, type PerfMs } from '@fortissimo/core';
import { useState } from 'react';
import { androidAppIntentUrl, isAndroid } from '../app/app-link.ts';
import { defaultDeviceName } from '../app/device-name.ts';
import { audioState, currentAudioContext, unlockAudio } from '../audio/context.ts';
import type { PlayerStatus } from '../audio/player.ts';
import { DebugOverlay } from '../debug/DebugOverlay.tsx';
import { readFeatureEnv } from '../features/probes.ts';
import type { JoinParams, SyncClient } from '../net/sync-client.ts';
import { useSyncClient } from '../net/use-sync-client.ts';
import { PulseStage, type StageSpeaker } from './PulseStage.tsx';

/** e.g. "2 tracks ready", "Getting a track ready…"; null before the first track. */
export function tracksText(client: SyncClient | null): string | null {
  const tracks = [...(client?.tracks.values() ?? [])];
  if (tracks.length === 0) return null;
  const ready = tracks.filter((t) => t.state === 'ready').length;
  const failed = tracks.filter((t) => t.state === 'failed').length;
  const parts: string[] = [];
  if (tracks.some((t) => t.state === 'preparing')) parts.push('Getting a track ready…');
  if (ready > 0) parts.push(`${String(ready)} ${ready === 1 ? 'track' : 'tracks'} ready`);
  if (failed > 0) parts.push(`${String(failed)} couldn’t load`);
  return parts.join(' · ');
}

/** The current track's title, or null when nothing has played yet. */
export function trackTitle(client: SyncClient | null): string | null {
  const epoch = client?.timeline ?? null;
  if (epoch === null) return null;
  return client?.room?.queue.find((q) => q.trackId === epoch.trackId)?.title ?? 'A track';
}

/** e.g. "Playing on 3 speakers" (same wording as the Android app). */
export function playStateText(client: SyncClient | null): string {
  const epoch = client?.timeline ?? null;
  if (epoch === null) return 'Waiting for the host to play something';
  if (epoch.state === 'paused') return 'Paused';
  const n = Math.max(1, client?.room?.devices.filter((d) => d.connected).length ?? 0);
  return `Playing on ${String(n)} ${n === 1 ? 'speaker' : 'speakers'}`;
}

/** Whether this device is making sound while the room plays; null when the room isn't playing. */
export function playerStatusText(status: PlayerStatus, roomPlaying: boolean): string | null {
  if (!roomPlaying) return null;
  switch (status) {
    case 'playing':
      return 'This device is playing';
    case 'scheduled':
      return 'Starting…';
    case 'waitingForTrack':
      return 'Getting the song…';
    case 'waitingForClock':
      return 'Syncing the clock…';
    case 'pastEnd':
      return 'The song has ended';
    case 'idle':
      return 'Not playing on this device';
  }
}

/** Plain status text (BRIEF §6), e.g. "In sync · ±0.2 ms". */
export function statusText(client: SyncClient | null): string {
  if (client === null) return '';
  const status = client.status;
  switch (status.phase) {
    case 'connecting':
      return 'Connecting…';
    case 'error':
      return status.code === 'room_not_found'
        ? 'This party link doesn’t work any more. Ask the host for a new one.'
        : `Couldn’t join: ${status.message}`;
    case 'closed':
      return status.code === 4001
        ? 'The host ended the party.'
        : status.code === 4000
          ? 'This device joined again in another tab.'
          : 'Connection lost. Reload to rejoin.';
    case 'reconnecting':
      return 'Connection dropped · reconnecting…';
    case 'joined': {
      const estimate = client.estimate;
      if (estimate === null) return 'Joined · syncing clock…';
      // ±2σ, rounded up to 0.1 ms
      const spread = Math.max(0.1, Math.ceil(estimate.offsetUncertaintyMs * 20) / 10);
      return `In sync · ±${spread.toFixed(1)} ms`;
    }
  }
}

/**
 * What to tell the user when the browser has stopped audio (screen lock, backgrounding, a call:
 * pitfall 3); null while audio runs.
 */
export function audioNotice(
  state: ReturnType<typeof audioState> | null,
  wakeLock: 'unsupported' | 'held' | 'released' | 'denied' | null,
): string | null {
  if (state === 'suspended' || state === 'interrupted') {
    return 'The browser paused audio on this device. Tap Resume audio to play along again.';
  }
  if (state === null) return 'This browser can’t play audio, so this device won’t play music.';
  if (state === 'closed') return 'Audio stopped on this device. Reload to rejoin.';
  if (wakeLock === 'unsupported' || wakeLock === 'denied') {
    return 'Keep this screen on: if it locks, the browser may pause the music.';
  }
  return null;
}

/**
 * The dots on the stage: this device from what it knows first-hand; the others only as in the
 * room or away, since device health goes to the host alone.
 */
export function stageSpeakers(
  client: SyncClient | null,
  status: PlayerStatus,
  audio: ReturnType<typeof audioState> | null,
): StageSpeaker[] {
  const roomPlaying = client?.timeline?.state === 'playing';
  const silent = audio === 'suspended' || audio === 'interrupted' || status === 'idle';
  const self: StageSpeaker['state'] =
    roomPlaying && silent
      ? 'trouble'
      : status === 'playing' || (!roomPlaying && (client?.estimate ?? null) !== null)
        ? 'ok'
        : 'pending';
  const selfId = client?.status.phase === 'joined' ? client.status.welcome.deviceId : null;
  const devices = client?.room?.devices ?? [];
  if (devices.length === 0) return [{ self: true, state: self }];
  return devices.map((d) =>
    d.deviceId === selfId
      ? { self: true, state: self }
      : { self: false, state: d.connected ? 'known' : 'away' },
  );
}

export function GuestJoinScreen(props: { roomToken: string }) {
  const [name, setName] = useState(() => defaultDeviceName(navigator.userAgent));
  const [join, setJoin] = useState<JoinParams | null>(null);
  const [showDebug, setShowDebug] = useState(false);
  const { client, wakeLock, playerStatus } = useSyncClient(join);
  const liveAudioState = currentAudioContext() === null ? null : audioState();

  const onJoin = (event: { preventDefault(): void }) => {
    event.preventDefault();
    // The tap is the user gesture that lets audio start (pitfall 2).
    const context = unlockAudio();
    const env = readFeatureEnv();
    setJoin({
      roomToken: props.roomToken,
      deviceName:
        name.trim() === '' ? defaultDeviceName(navigator.userAgent) : name.trim().slice(0, 40),
      capabilities: {
        audioWorklet: env.hasAudioWorklet,
        wakeLock: env.hasWakeLock,
        getOutputTimestamp: env.hasGetOutputTimestamp,
        outputLatency: env.hasOutputLatency,
        crossOriginIsolated: env.crossOriginIsolated,
        sampleRateHz: context?.sampleRate ?? null,
        userAgent: navigator.userAgent.slice(0, 512),
      },
    });
  };

  if (join === null) {
    return (
      <main className="screen screen--center">
        <h1>Join the party</h1>
        <p className="muted">
          This device becomes one of the speakers and plays the music in sync with the others.
        </p>
        <form className="join" onSubmit={onJoin}>
          <label className="field">
            <span>Name for this device</span>
            <input
              value={name}
              maxLength={40}
              onChange={(e) => {
                setName(e.target.value);
              }}
            />
          </label>
          <button type="submit" className="button button--primary button--huge">
            Join
          </button>
        </form>
        {isAndroid(navigator.userAgent) && (
          <a
            className="button"
            href={androidAppIntentUrl(
              window.location.origin,
              props.roomToken,
              window.location.href,
            )}
          >
            Open in the Fortissimo app
          </a>
        )}
      </main>
    );
  }

  const title = trackTitle(client);
  const roomPlaying = client?.timeline?.state === 'playing';
  const deviceText = playerStatusText(playerStatus, roomPlaying);
  const notice = audioNotice(liveAudioState, wakeLock?.state ?? null);
  const tracks = tracksText(client);
  return (
    <main className="screen screen--center">
      <div className="party">
        <h1 className="party__code">
          {client?.room?.code === undefined ? 'Joining…' : `Party ${client.room.code}`}
        </h1>
        <PulseStage
          speakers={stageSpeakers(client, playerStatus, liveAudioState)}
          playing={roomPlaying}
          serverNowMs={() => {
            const map = client?.estimate?.map;
            return map === undefined ? null : applyMap(map, performance.now() as PerfMs);
          }}
        />
        <p
          className={title === null ? 'track-title track-title--empty' : 'track-title'}
          data-testid="now-playing"
          data-epoch={JSON.stringify(client?.timeline ?? null)}
        >
          {title ?? 'Nothing playing'}
        </p>
        <p
          className={roomPlaying ? 'status status--accent' : 'status muted'}
          data-testid="play-state"
        >
          {playStateText(client)}
        </p>
        {deviceText !== null && (
          <p
            className={playerStatus === 'playing' ? 'status status--ok' : 'status status--warn'}
            data-testid="device-status"
          >
            {deviceText}
          </p>
        )}
        <p
          className={
            (client?.estimate ?? null) === null ? 'status muted small' : 'status status--ok small'
          }
          role="status"
          data-testid="sync-status"
        >
          {statusText(client)}
        </p>
        {tracks !== null && (
          <p className="status muted small" data-testid="tracks-status">
            {tracks}
          </p>
        )}
        {notice !== null && (
          <p className="status status--warn" role="alert" data-testid="audio-notice">
            {notice}
          </p>
        )}
        {(liveAudioState === 'suspended' || liveAudioState === 'interrupted') && (
          <button
            type="button"
            className="button button--primary"
            onClick={() => {
              void currentAudioContext()?.resume();
            }}
          >
            Resume audio
          </button>
        )}
        <button
          type="button"
          className="link-button"
          onClick={() => {
            setShowDebug((v) => !v);
          }}
        >
          {showDebug ? 'Hide sync details' : 'Sync details'}
        </button>
        {showDebug && client !== null && <DebugOverlay client={client} />}
      </div>
    </main>
  );
}
