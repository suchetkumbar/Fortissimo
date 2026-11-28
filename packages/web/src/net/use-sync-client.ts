import { useEffect, useMemo, useReducer } from 'react';
import { audioState, currentAudioContext } from '../audio/context.ts';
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
function browserDeps(onChange: () => void): SyncClientDeps {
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
  };
}

export function wsUrl(location: Location): string {
  return `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`;
}

/**
 * Runs a SyncClient while `join` is set; re-renders on every change. Bursts clock sync again when
 * the page becomes visible after being hidden (it may have been suspended, pitfall 3).
 */
export function useSyncClient(join: JoinParams | null): SyncClient | null {
  const [, rerender] = useReducer((n: number) => n + 1, 0);

  // Constructing a client has no side effects; the effect below starts and stops it.
  const client = useMemo(
    () => (join === null ? null : new SyncClient(browserDeps(rerender), join)),
    [join],
  );

  useEffect(() => {
    if (client === null) return undefined;
    client.start();
    const onVisibility = () => {
      if (document.visibilityState === 'visible') client.resync();
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      client.stop();
    };
  }, [client]);

  return client;
}
