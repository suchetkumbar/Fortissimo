import { useEffect, useMemo, useReducer } from 'react';
import { browserWakeLockEnv, ScreenWakeLock } from '../app/wake-lock.ts';
import { audioState, currentAudioContext } from '../audio/context.ts';
import { WebPlayer, type PlayerStatus } from '../audio/player.ts';
import { browserPrepareDeps, prepareTrack } from '../audio/prepare.ts';
import {
  SyncClient,
  type JoinParams,
  type SocketLike,
  type SyncClientDeps,
} from './sync-client.ts';

/** Adapts a browser WebSocket to the small interface SyncClient uses. */
function browserSocket(url: string): SocketLike {
  const ws = new WebSocket(url);
  const adapter: SocketLike = {
    get readyState() {
      return ws.readyState;
    },
    send: (text) => {
      ws.send(text);
    },
    close: (code, reason) => {
      ws.close(code, reason);
    },
    onopen: null,
    onmessage: null,
    onclose: null,
  };
  ws.onopen = () => adapter.onopen?.();
  ws.onmessage = (event: MessageEvent) => adapter.onmessage?.({ data: event.data as unknown });
  ws.onclose = (event: CloseEvent) => adapter.onclose?.({ code: event.code, reason: event.reason });
  return adapter;
}

/** Real browser environment for a SyncClient. */
function browserDeps(onChange: () => void, player: { current: WebPlayer | null }): SyncClientDeps {
  return {
    url: wsUrl(window.location),
    createSocket: browserSocket,
    now: () => performance.now(),
    setTimer: (fn, ms) => window.setTimeout(fn, ms),
    clearTimer: (id) => {
      window.clearTimeout(id);
    },
    storage: window.sessionStorage,
    audioState,
    visible: () => document.visibilityState === 'visible',
    onChange,
    prepare: (message) => {
      const context = currentAudioContext();
      if (context === null) return Promise.reject(new Error('Web Audio is not available'));
      return prepareTrack(message, browserPrepareDeps(context));
    },
    playbackReport: () => {
      const p = player.current;
      const context = currentAudioContext();
      return {
        presentSource: p?.presentSource ?? 'none',
        outputLatencyMs:
          context !== null && 'outputLatency' in context ? context.outputLatency * 1000 : null,
        positionErrorMs: p?.positionErrorMs ?? null,
      };
    },
  };
}

const PLAYER_TICK_MS = 250;

/** Feeds the player the current epoch and lets it correct; creates it once audio is unlocked. */
function tickPlayer(client: SyncClient, player: { current: WebPlayer | null }): void {
  const context = currentAudioContext();
  if (context === null) return;
  player.current ??= new WebPlayer(context, {
    perfNow: () => performance.now(),
    syncMap: () => client.estimate?.map ?? null,
    correctionMs: () => client.params.correctionMs,
    gain: () => (client.params.muted ? 0 : client.params.gain),
    track: (trackId) => {
      const prepared = client.tracks.get(trackId);
      if (prepared?.state !== 'ready') return null;
      const audio = prepared.track.audio;
      return {
        buffer: audio.buffer,
        decodeOffsetSec: prepared.track.decodeOffsetSec,
        durationSec: (audio.channels[0]?.length ?? 0) / audio.sampleRateHz,
      };
    },
  });
  const epoch = client.timeline;
  if (epoch !== null) player.current.setEpoch(epoch);
  player.current.tick();
}

export function wsUrl(location: Location): string {
  return `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`;
}

export interface SyncSession {
  readonly client: SyncClient | null;
  readonly wakeLock: ScreenWakeLock | null;
  /** What this device's player is doing (is it making sound?). */
  readonly playerStatus: PlayerStatus;
}

/**
 * Runs a SyncClient while `join` is set; re-renders on every change. Keeps the screen on, and
 * recovers from suspension (pitfall 3): when the page is shown again it re-syncs the clock (or
 * reconnects), and when the AudioContext runs again after being stopped the player starts over.
 */
export function useSyncClient(join: JoinParams | null): SyncSession {
  const [, rerender] = useReducer((n: number) => n + 1, 0);

  // Constructing these has no side effects; the effect below starts and stops them.
  const player = useMemo(() => ({ current: null as WebPlayer | null }), []);
  const client = useMemo(
    () => (join === null ? null : new SyncClient(browserDeps(rerender, player), join)),
    [join, player],
  );
  const wakeLock = useMemo(
    () => (join === null ? null : new ScreenWakeLock(browserWakeLockEnv(), rerender)),
    [join],
  );

  useEffect(() => {
    if (client === null) return undefined;
    client.start();
    wakeLock?.start();
    const context = currentAudioContext();
    let wasRunning = context?.state === 'running';
    const onAudioState = () => {
      const running = context?.state === 'running';
      if (running && !wasRunning) player.current?.restart();
      wasRunning = running;
      rerender();
    };
    context?.addEventListener('statechange', onAudioState);
    const onVisibility = () => {
      if (document.visibilityState !== 'visible') return;
      client.resync();
      // allowed without a gesture on most browsers once the page has had one
      if (context !== null && context.state !== 'running')
        void context.resume().catch(() => undefined);
    };
    document.addEventListener('visibilitychange', onVisibility);
    let lastStatus: PlayerStatus = 'idle';
    const ticker = window.setInterval(() => {
      tickPlayer(client, player);
      const status = player.current?.status ?? 'idle';
      if (status !== lastStatus) {
        lastStatus = status;
        rerender();
      }
    }, PLAYER_TICK_MS);
    return () => {
      window.clearInterval(ticker);
      player.current?.stop();
      player.current = null;
      context?.removeEventListener('statechange', onAudioState);
      document.removeEventListener('visibilitychange', onVisibility);
      wakeLock?.stop();
      client.stop();
    };
  }, [client, player, wakeLock]);

  return { client, wakeLock, playerStatus: player.current?.status ?? 'idle' };
}
