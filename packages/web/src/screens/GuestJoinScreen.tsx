import { useState } from 'react';
import { androidAppIntentUrl, isAndroid } from '../app/app-link.ts';
import { defaultDeviceName } from '../app/device-name.ts';
import { unlockAudio } from '../audio/context.ts';
import { DebugOverlay } from '../debug/DebugOverlay.tsx';
import { readFeatureEnv } from '../features/probes.ts';
import type { JoinParams, SyncClient } from '../net/sync-client.ts';
import { useSyncClient } from '../net/use-sync-client.ts';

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
        : 'Connection lost. Reload to rejoin.';
    case 'joined': {
      const estimate = client.estimate;
      if (estimate === null) return 'Joined · syncing clock…';
      // ±2σ, rounded up to 0.1 ms
      const spread = Math.max(0.1, Math.ceil(estimate.offsetUncertaintyMs * 20) / 10);
      return `In sync · ±${spread.toFixed(1)} ms`;
    }
  }
}

export function GuestJoinScreen(props: { roomToken: string }) {
  const [name, setName] = useState(() => defaultDeviceName(navigator.userAgent));
  const [join, setJoin] = useState<JoinParams | null>(null);
  const [showDebug, setShowDebug] = useState(false);
  const client = useSyncClient(join);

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
        <p className="muted">Your device becomes one of the speakers.</p>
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

  return (
    <main className="screen screen--center">
      <h1>{client?.room?.code === undefined ? 'Joining…' : `Party ${client.room.code}`}</h1>
      <p className="status" role="status" data-testid="sync-status">
        {statusText(client)}
      </p>
      <button
        type="button"
        className="button"
        onClick={() => {
          setShowDebug((v) => !v);
        }}
      >
        {showDebug ? 'Hide details' : 'Show details'}
      </button>
      {showDebug && client !== null && <DebugOverlay client={client} />}
    </main>
  );
}
