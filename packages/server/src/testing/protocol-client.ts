import {
  ClockSyncEstimator,
  ntpSample,
  parseServerMessage,
  perfMs,
  PingScheduler,
  PROTOCOL_VERSION,
  serverMs,
  type Capabilities,
  type ClientMessage,
  type ClockEstimate,
  type HostAction,
  type ServerMessage,
} from '@fortissimo/core';
import { performance } from 'node:perf_hooks';
import { WebSocket } from 'ws';

type Of<T extends ServerMessage['type']> = Extract<ServerMessage, { type: T }>;

export const TEST_CAPABILITIES: Capabilities = {
  audioWorklet: false,
  wakeLock: false,
  getOutputTimestamp: false,
  outputLatency: false,
  crossOriginIsolated: false,
  sampleRateHz: null,
  userAgent: 'fortissimo-test-client',
};

/**
 * A scripted protocol client for integration and e2e tests. It runs the real core clock sync, so
 * it doubles as the host in automated tests (D-027). Every inbound frame is validated.
 */
export class ProtocolClient {
  readonly messages: ServerMessage[] = [];
  /** Frames that failed validation; tests should expect this to stay empty. */
  readonly invalidFrames: string[] = [];
  closeEvent: { code: number; reason: string } | null = null;
  welcome: Of<'welcome'> | null = null;

  readonly #socket: WebSocket;
  readonly #listeners = new Set<() => void>();
  readonly #scheduler = new PingScheduler();
  readonly #estimator = new ClockSyncEstimator();
  #syncTimer: NodeJS.Timeout | null = null;

  private constructor(socket: WebSocket) {
    this.#socket = socket;
    socket.on('message', (data: Buffer) => {
      const t4 = performance.now();
      const text = data.toString('utf8');
      const parsed = parseServerMessage(text);
      if (!parsed.ok) {
        this.invalidFrames.push(`${parsed.code}: ${parsed.message}`);
      } else {
        const message = parsed.message;
        if (message.type === 'pong') this.#onPong(message, t4);
        if (message.type === 'welcome') this.welcome = message;
        this.messages.push(message);
      }
      this.#notify();
    });
    socket.on('close', (code, reason) => {
      this.closeEvent = { code, reason: reason.toString() };
      this.stopSync();
      this.#notify();
    });
  }

  /** Connects to a ws:// or wss:// URL; `ca` trusts a dev CA for wss. */
  static connect(url: string, options: { ca?: string } = {}): Promise<ProtocolClient> {
    const socket = new WebSocket(url, options.ca === undefined ? {} : { ca: options.ca });
    return new Promise((resolve, reject) => {
      socket.once('open', () => {
        resolve(new ProtocolClient(socket));
      });
      socket.once('error', reject);
    });
  }

  send(message: ClientMessage): void {
    this.#socket.send(JSON.stringify(message));
  }

  async join(options: {
    roomToken: string;
    deviceName: string;
    hostToken?: string;
    resume?: { deviceId: string; resumeSecret: string };
  }): Promise<Of<'welcome'>> {
    this.send({
      v: PROTOCOL_VERSION,
      type: 'join',
      roomToken: options.roomToken,
      deviceName: options.deviceName,
      capabilities: TEST_CAPABILITIES,
      ...(options.hostToken === undefined ? {} : { hostToken: options.hostToken }),
      ...(options.resume === undefined ? {} : { resume: options.resume }),
    });
    return this.waitFor('welcome');
  }

  hostAction(action: HostAction): void {
    this.send({ v: PROTOCOL_VERSION, type: 'hostAction', action });
  }

  /** Starts the ping cadence (burst, then 2 Hz) feeding the clock-sync estimator. */
  startSync(): void {
    if (this.#syncTimer !== null) return;
    this.#scheduler.start(performance.now());
    this.#arm();
  }

  stopSync(): void {
    if (this.#syncTimer !== null) clearTimeout(this.#syncTimer);
    this.#syncTimer = null;
  }

  estimate(): ClockEstimate | null {
    return this.#estimator.estimate(perfMs(performance.now()));
  }

  /** Sends a deviceReport from the current estimate. */
  report(): void {
    const e = this.estimate();
    if (e === null) return;
    this.send({
      v: PROTOCOL_VERSION,
      type: 'deviceReport',
      offsetMs: e.offsetMs,
      offsetUncertaintyMs: e.offsetUncertaintyMs,
      rttMs: e.rttFloorMs,
      driftPpm: e.driftPpm,
      presentSource: 'none',
      outputLatencyMs: null,
      positionErrorMs: null,
      audioState: 'running',
      visible: true,
    });
  }

  count(type: ServerMessage['type']): number {
    return this.messages.filter((m) => m.type === type).length;
  }

  /** Resolves with the first message (already received or future) of that type matching the predicate. */
  waitFor<T extends ServerMessage['type']>(
    type: T,
    predicate: (message: Of<T>) => boolean = () => true,
    timeoutMs = 3_000,
  ): Promise<Of<T>> {
    return this.#waitUntil(
      () => this.messages.find((m): m is Of<T> => m.type === type && predicate(m as Of<T>)),
      timeoutMs,
      type,
    );
  }

  waitClosed(timeoutMs = 3_000): Promise<{ code: number; reason: string }> {
    return this.#waitUntil(() => this.closeEvent ?? undefined, timeoutMs, 'close');
  }

  close(): void {
    this.stopSync();
    this.#socket.close();
  }

  #arm(): void {
    const due = this.#scheduler.nextDueMs();
    if (due === null) return;
    this.#syncTimer = setTimeout(
      () => {
        this.#syncTimer = null;
        const now = performance.now();
        if (this.#scheduler.isDue(now) && this.#socket.readyState === WebSocket.OPEN) {
          const seq = this.#scheduler.onSent(now);
          this.send({ v: PROTOCOL_VERSION, type: 'ping', seq, t1PerfMs: performance.now() });
        }
        this.#arm();
      },
      Math.max(0, due - performance.now()),
    );
  }

  #onPong(pong: Of<'pong'>, t4: number): void {
    if (!this.#scheduler.onPong(pong.seq, t4)) return;
    this.#estimator.addSample(
      ntpSample(
        perfMs(pong.t1PerfMs),
        serverMs(pong.t2ServerMs),
        serverMs(pong.t3ServerMs),
        perfMs(t4),
      ),
    );
  }

  #waitUntil<R>(find: () => R | undefined, timeoutMs: number, what: string): Promise<R> {
    return new Promise((resolve, reject) => {
      const check = () => {
        const found = find();
        if (found === undefined) return false;
        cleanup();
        resolve(found);
        return true;
      };
      const timer = setTimeout(() => {
        cleanup();
        reject(new Error(`timed out after ${String(timeoutMs)} ms waiting for ${what}`));
      }, timeoutMs);
      const cleanup = () => {
        clearTimeout(timer);
        this.#listeners.delete(listener);
      };
      const listener = () => {
        check();
      };
      this.#listeners.add(listener);
      check();
    });
  }

  #notify(): void {
    for (const listener of [...this.#listeners]) listener();
  }
}
