import {
  ClockSyncEstimator,
  isTerminalClose,
  ntpSample,
  parseServerMessage,
  perfMs,
  PingScheduler,
  PROTOCOL_VERSION,
  reconnectDelayMs,
  serverMs,
  STALE_CONNECTION_MS,
  type Capabilities,
  type ClientMessage,
  type ClockEstimate,
  type ErrorCode,
  type RoomSnapshot,
  type ServerMessage,
  type TimelineEpoch,
} from '@fortissimo/core';
import type { PreparedTrack } from '../audio/prepare.ts';

type Of<T extends ServerMessage['type']> = Extract<ServerMessage, { type: T }>;
type AudioState = Extract<ClientMessage, { type: 'deviceReport' }>['audioState'];

/** The subset of WebSocket the client uses, so tests can substitute a fake. */
export interface SocketLike {
  readonly readyState: number;
  send(text: string): void;
  close(code?: number, reason?: string): void;
  onopen: (() => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: ((event: { code: number; reason: string }) => void) | null;
}

export interface SyncClientDeps {
  readonly url: string;
  readonly createSocket: (url: string) => SocketLike;
  /** performance.now() in the window (ARCHITECTURE §4.1: clock P). */
  readonly now: () => number;
  readonly setTimer: (fn: () => void, ms: number) => number;
  readonly clearTimer: (id: number) => void;
  /** Where resume secrets live (sessionStorage in the browser). */
  readonly storage: {
    getItem(key: string): string | null;
    setItem(key: string, value: string): void;
  };
  readonly audioState: () => AudioState;
  readonly visible: () => boolean;
  readonly onChange: () => void;
  /** Downloads, verifies, decodes and aligns a track (audio/prepare.ts); omit to ignore prepares. */
  readonly prepare?: (message: Of<'prepare'>) => Promise<PreparedTrack>;
  /** What the player reports about itself (ARCHITECTURE §4.3, §4.6); omit before playback exists. */
  readonly playbackReport?: () => PlaybackReport;
  /** Uniform [0, 1) for reconnect jitter; Math.random by default. */
  readonly random?: () => number;
}

export interface PlaybackReport {
  readonly presentSource: 'outputTimestamp' | 'pairedSamples' | 'none';
  readonly outputLatencyMs: number | null;
  readonly positionErrorMs: number | null;
}

export type DeviceParams = Omit<Of<'setDeviceParams'>, 'v' | 'type'>;

export type TrackPreparation =
  | { readonly state: 'preparing' }
  | { readonly state: 'ready'; readonly track: Extract<PreparedTrack, { ok: true }> }
  | { readonly state: 'failed'; readonly reason: string };

export interface JoinParams {
  readonly roomToken: string;
  readonly deviceName: string;
  readonly capabilities: Capabilities;
}

export type SyncStatus =
  | { readonly phase: 'connecting' }
  | { readonly phase: 'joined'; readonly welcome: Of<'welcome'> }
  /** The connection dropped after joining; retrying with backoff (playback carries on meanwhile). */
  | { readonly phase: 'reconnecting'; readonly attempt: number }
  | { readonly phase: 'error'; readonly code: ErrorCode; readonly message: string }
  | { readonly phase: 'closed'; readonly code: number; readonly reason: string };

const REPORT_INTERVAL_MS = 2_000;
const OPEN = 1;
/** Close code this client uses when it abandons a socket that went silent. */
const STALE_CLOSE = 4100;

/**
 * The web guest's connection: join, clock sync with the core cadence and estimator, periodic
 * device reports. All environment access is injected (D-005), so it runs under test with fakes.
 */
export class SyncClient {
  readonly #deps: SyncClientDeps;
  readonly #join: JoinParams;
  readonly #scheduler = new PingScheduler();
  readonly #estimator = new ClockSyncEstimator();
  #socket: SocketLike | null = null;
  #status: SyncStatus = { phase: 'connecting' };
  #room: RoomSnapshot | null = null;
  #pingTimer: number | null = null;
  #reportTimer: number | null = null;
  #invalidFrames = 0;
  #stopped = false;
  readonly #tracks = new Map<string, TrackPreparation>();
  #timeline: TimelineEpoch | null = null;
  #params: DeviceParams = { gain: 1, muted: false, correctionMs: 0 };
  #lastServerMessageMs = 0;
  #joinedOnce = false;
  #attempt = 0;
  #reconnectTimer: number | null = null;

  constructor(deps: SyncClientDeps, join: JoinParams) {
    this.#deps = deps;
    this.#join = join;
  }

  get status(): SyncStatus {
    return this.#status;
  }

  get room(): RoomSnapshot | null {
    return this.#room;
  }

  get estimate(): ClockEstimate | null {
    return this.#estimator.estimate(perfMs(this.#deps.now()));
  }

  get jumpResets(): number {
    return this.#estimator.resets;
  }

  /** Every track the server asked this device to prepare, by track id. */
  get tracks(): ReadonlyMap<string, TrackPreparation> {
    return this.#tracks;
  }

  /** The shared timeline's current epoch (from the welcome, then each `timeline` message). */
  get timeline(): TimelineEpoch | null {
    return this.#timeline;
  }

  /** The player's latest report (presentation source, position error), if there is a player. */
  get playback(): PlaybackReport | null {
    return this.#deps.playbackReport?.() ?? null;
  }

  /** Volume, mute and acoustic correction the host set for this device. */
  get params(): DeviceParams {
    return this.#params;
  }

  get invalidFrames(): number {
    return this.#invalidFrames;
  }

  start(): void {
    this.#connect();
  }

  /** Call after a discontinuity (page shown again after suspension) to re-converge fast. */
  resync(): void {
    if (this.#status.phase === 'reconnecting') {
      this.reconnectNow();
      return;
    }
    this.#scheduler.burst(this.#deps.now());
    this.#armPing();
  }

  /**
   * The network changed or the page came back: if a retry is pending, try now; if the socket has
   * gone quiet, drop it and reconnect.
   */
  reconnectNow(): void {
    if (this.#stopped) return;
    if (this.#status.phase === 'reconnecting') {
      if (this.#reconnectTimer !== null) this.#deps.clearTimer(this.#reconnectTimer);
      this.#reconnectTimer = null;
      this.#connect();
    } else if (this.#status.phase === 'joined' && this.#isStale()) {
      this.#abandonSocket();
    }
  }

  stop(): void {
    this.#stopped = true;
    this.#stopTimers();
    if (this.#reconnectTimer !== null) this.#deps.clearTimer(this.#reconnectTimer);
    this.#reconnectTimer = null;
    this.#socket?.close(1000, 'left');
  }

  #connect(): void {
    const socket = this.#deps.createSocket(this.#deps.url);
    this.#socket = socket;
    socket.onopen = () => {
      if (socket !== this.#socket) return;
      this.#lastServerMessageMs = this.#deps.now();
      this.#send(this.#joinMessage());
      this.#scheduler.start(this.#deps.now());
      this.#armPing();
    };
    socket.onmessage = (event) => {
      if (socket !== this.#socket) return;
      const t4 = this.#deps.now();
      this.#lastServerMessageMs = t4;
      if (typeof event.data !== 'string') return;
      const parsed = parseServerMessage(event.data);
      if (!parsed.ok) {
        this.#invalidFrames += 1;
        return;
      }
      this.#onMessage(parsed.message, t4);
    };
    socket.onclose = (event) => {
      if (socket !== this.#socket) return;
      this.#onSocketClosed(event.code, event.reason);
    };
  }

  #onSocketClosed(code: number, reason: string): void {
    this.#stopTimers();
    if (this.#stopped || this.#status.phase === 'error') return;
    if (!this.#joinedOnce || isTerminalClose(code)) {
      this.#setStatus({ phase: 'closed', code, reason });
      return;
    }
    const delay = reconnectDelayMs(this.#attempt, (this.#deps.random ?? Math.random)());
    this.#setStatus({ phase: 'reconnecting', attempt: this.#attempt + 1 });
    this.#attempt += 1;
    this.#reconnectTimer = this.#deps.setTimer(() => {
      this.#reconnectTimer = null;
      if (!this.#stopped) this.#connect();
    }, delay);
  }

  #isStale(): boolean {
    return this.#deps.now() - this.#lastServerMessageMs > STALE_CONNECTION_MS;
  }

  /** The socket went silent: stop listening to it and treat it as dropped. */
  #abandonSocket(): void {
    const socket = this.#socket;
    if (socket === null) return;
    this.#socket = null;
    socket.onopen = null;
    socket.onmessage = null;
    socket.onclose = null;
    socket.close(STALE_CLOSE, 'no messages from the server');
    this.#onSocketClosed(1006, 'no messages from the server');
  }

  #joinMessage(): ClientMessage {
    const saved = this.#deps.storage.getItem(resumeKey(this.#join.roomToken));
    const resume = saved === null ? undefined : parseResume(saved);
    return {
      v: PROTOCOL_VERSION,
      type: 'join',
      roomToken: this.#join.roomToken,
      deviceName: this.#join.deviceName,
      capabilities: this.#join.capabilities,
      ...(resume === undefined ? {} : { resume }),
    };
  }

  #onMessage(message: ServerMessage, t4: number): void {
    switch (message.type) {
      case 'pong':
        if (this.#scheduler.onPong(message.seq, t4)) {
          this.#estimator.addSample(
            ntpSample(
              perfMs(message.t1PerfMs),
              serverMs(message.t2ServerMs),
              serverMs(message.t3ServerMs),
              perfMs(t4),
            ),
          );
          this.#deps.onChange();
        }
        this.#armPing();
        return;
      case 'welcome':
        this.#deps.storage.setItem(
          resumeKey(this.#join.roomToken),
          JSON.stringify({ deviceId: message.deviceId, resumeSecret: message.resumeSecret }),
        );
        this.#room = message.room;
        if (message.timeline !== null) this.#timeline = message.timeline;
        this.#joinedOnce = true;
        this.#attempt = 0;
        this.#setStatus({ phase: 'joined', welcome: message });
        this.#armReport();
        return;
      case 'roomState':
        this.#room = message.room;
        this.#deps.onChange();
        return;
      case 'error':
        if (this.#status.phase !== 'joined') {
          this.#setStatus({ phase: 'error', code: message.code, message: message.message });
        }
        return;
      case 'prepare':
        this.#prepare(message);
        return;
      case 'timeline':
        if (this.#timeline === null || message.epoch.epochId > this.#timeline.epochId) {
          this.#timeline = message.epoch;
          this.#deps.onChange();
        }
        return;
      case 'setDeviceParams':
        this.#params = {
          gain: message.gain,
          muted: message.muted,
          correctionMs: message.correctionMs,
        };
        this.#deps.onChange();
        return;
    }
  }

  #prepare(message: Of<'prepare'>): void {
    const prepare = this.#deps.prepare;
    if (prepare === undefined) return;
    const existing = this.#tracks.get(message.trackId);
    if (existing?.state === 'preparing') return;
    if (existing?.state === 'ready') {
      this.#sendReady(existing.track);
      return;
    }
    this.#tracks.set(message.trackId, { state: 'preparing' });
    this.#deps.onChange();
    void prepare(message)
      .catch((error: unknown): PreparedTrack => ({
        ok: false,
        trackId: message.trackId,
        reason: error instanceof Error ? error.message : String(error),
      }))
      .then((result) => {
        if (this.#stopped) return;
        if (result.ok) {
          this.#tracks.set(message.trackId, { state: 'ready', track: result });
          this.#sendReady(result);
        } else {
          this.#tracks.set(message.trackId, { state: 'failed', reason: result.reason });
          this.#send({
            v: PROTOCOL_VERSION,
            type: 'prepareFailed',
            trackId: message.trackId,
            reason: result.reason.slice(0, 200),
          });
        }
        this.#deps.onChange();
      });
  }

  #sendReady(track: Extract<PreparedTrack, { ok: true }>): void {
    this.#send({
      v: PROTOCOL_VERSION,
      type: 'ready',
      trackId: track.trackId,
      decodeOffsetSec: track.decodeOffsetSec,
    });
  }

  #armPing(): void {
    if (this.#pingTimer !== null) this.#deps.clearTimer(this.#pingTimer);
    this.#pingTimer = null;
    const due = this.#scheduler.nextDueMs();
    if (due === null) return;
    this.#pingTimer = this.#deps.setTimer(
      () => {
        this.#pingTimer = null;
        const now = this.#deps.now();
        if (this.#socket?.readyState === OPEN && this.#isStale()) {
          this.#abandonSocket();
          return;
        }
        if (this.#scheduler.isDue(now) && this.#socket?.readyState === OPEN) {
          const seq = this.#scheduler.onSent(now);
          this.#send({ v: PROTOCOL_VERSION, type: 'ping', seq, t1PerfMs: this.#deps.now() });
        }
        this.#armPing();
      },
      Math.max(0, due - this.#deps.now()),
    );
  }

  #armReport(): void {
    this.#reportTimer = this.#deps.setTimer(() => {
      this.#reportTimer = null;
      this.#sendReport();
      this.#armReport();
    }, REPORT_INTERVAL_MS);
  }

  #sendReport(): void {
    const e = this.estimate;
    if (e === null) return;
    this.#send({
      v: PROTOCOL_VERSION,
      type: 'deviceReport',
      offsetMs: e.offsetMs,
      offsetUncertaintyMs: e.offsetUncertaintyMs,
      rttMs: e.rttFloorMs,
      driftPpm: e.driftPpm,
      ...(this.#deps.playbackReport?.() ?? {
        presentSource: 'none',
        outputLatencyMs: null,
        positionErrorMs: null,
      }),
      audioState: this.#deps.audioState(),
      visible: this.#deps.visible(),
    });
  }

  #send(message: ClientMessage): void {
    if (this.#socket?.readyState === OPEN) this.#socket.send(JSON.stringify(message));
  }

  #setStatus(status: SyncStatus): void {
    this.#status = status;
    this.#deps.onChange();
  }

  #stopTimers(): void {
    if (this.#pingTimer !== null) this.#deps.clearTimer(this.#pingTimer);
    if (this.#reportTimer !== null) this.#deps.clearTimer(this.#reportTimer);
    this.#pingTimer = null;
    this.#reportTimer = null;
  }
}

const resumeKey = (roomToken: string) => `fortissimo.resume.${roomToken}`;

function parseResume(saved: string): { deviceId: string; resumeSecret: string } | undefined {
  try {
    const value = JSON.parse(saved) as { deviceId?: unknown; resumeSecret?: unknown };
    return typeof value.deviceId === 'string' && typeof value.resumeSecret === 'string'
      ? { deviceId: value.deviceId, resumeSecret: value.resumeSecret }
      : undefined;
  } catch {
    return undefined;
  }
}
