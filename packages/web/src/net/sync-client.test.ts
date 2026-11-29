import { parseClientMessage, type ClientMessage, type ServerMessage } from '@fortissimo/core';
import { describe, expect, it } from 'vitest';
import type { PreparedTrack } from '../audio/prepare.ts';
import { SyncClient, type SocketLike, type SyncClientDeps } from './sync-client.ts';

class FakeSocket implements SocketLike {
  readyState = 0;
  readonly sent: ClientMessage[] = [];
  closedWith: { code: number; reason: string } | null = null;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: ((event: { code: number; reason: string }) => void) | null = null;

  send(text: string): void {
    const parsed = parseClientMessage(text);
    if (!parsed.ok) throw new Error(`client sent an invalid message: ${parsed.message}`);
    this.sent.push(parsed.message);
  }
  close(code = 1000, reason = ''): void {
    this.closedWith = { code, reason };
  }
  open(): void {
    this.readyState = 1;
    this.onopen?.();
  }
  receive(message: ServerMessage): void {
    this.onmessage?.({ data: JSON.stringify(message) });
  }
  drop(code: number, reason: string): void {
    this.readyState = 3;
    this.onclose?.({ code, reason });
  }
}

/** A manual clock and timer queue so tests control time exactly. */
function harness(storage = new Map<string, string>()) {
  let nowMs = 1_000;
  let timers: { at: number; fn: () => void; id: number }[] = [];
  let nextId = 1;
  const sockets: FakeSocket[] = [];
  let changes = 0;
  const deps: SyncClientDeps = {
    url: 'wss://example.test/ws',
    createSocket: () => {
      const s = new FakeSocket();
      sockets.push(s);
      return s;
    },
    now: () => nowMs,
    setTimer: (fn, ms) => {
      const id = nextId++;
      timers.push({ at: nowMs + ms, fn, id });
      return id;
    },
    clearTimer: (id) => {
      timers = timers.filter((t) => t.id !== id);
    },
    storage: {
      getItem: (k) => storage.get(k) ?? null,
      setItem: (k, v) => {
        storage.set(k, v);
      },
    },
    audioState: () => 'running',
    visible: () => true,
    onChange: () => {
      changes += 1;
    },
  };
  const advance = (ms: number) => {
    const end = nowMs + ms;
    for (;;) {
      const next = timers.filter((t) => t.at <= end).sort((a, b) => a.at - b.at)[0];
      if (next === undefined) break;
      nowMs = next.at;
      timers = timers.filter((t) => t !== next);
      next.fn();
    }
    nowMs = end;
  };
  return { deps, sockets, advance, storage, changes: () => changes, now: () => nowMs };
}

const caps = {
  audioWorklet: true,
  wakeLock: true,
  getOutputTimestamp: true,
  outputLatency: true,
  crossOriginIsolated: true,
  sampleRateHz: 48_000,
  userAgent: 'test',
};
const ROOM = 'r'.repeat(22);
const room = { code: 'K7QX2', hostDeviceId: null, devices: [], queue: [] };
const welcome = (deviceId = 'dev_00000001'): ServerMessage => ({
  v: 1,
  type: 'welcome',
  deviceId,
  resumeSecret: 's'.repeat(22),
  role: 'guest',
  room,
  timeline: null,
  serverNowMs: 1.8e12,
});

const TRACK = 'a'.repeat(64);
const prepare: ServerMessage = {
  v: 1,
  type: 'prepare',
  trackId: TRACK,
  durationSec: 2,
  variants: [{ format: 'wav', url: '/api/t/track.wav', sha256: 'e'.repeat(64), bytes: 5 }],
  excerpt: { url: '/api/t/excerpt.wav', offsetSec: 0.5, durationSec: 0.25 },
};

describe('SyncClient', () => {
  it('joins on open with the device name and capabilities', () => {
    const h = harness();
    new SyncClient(h.deps, { roomToken: ROOM, deviceName: 'Kitchen', capabilities: caps }).start();
    const socket = h.sockets[0];
    if (socket === undefined) throw new Error('no socket');
    socket.open();
    expect(socket.sent[0]).toMatchObject({ type: 'join', roomToken: ROOM, deviceName: 'Kitchen' });
  });

  it('becomes joined on welcome and remembers how to resume', () => {
    const h = harness();
    const client = new SyncClient(h.deps, {
      roomToken: ROOM,
      deviceName: 'Kitchen',
      capabilities: caps,
    });
    client.start();
    h.sockets[0]?.open();
    h.sockets[0]?.receive(welcome());
    expect(client.status).toMatchObject({ phase: 'joined' });
    expect(h.changes()).toBeGreaterThan(0);

    // a new client for the same room resumes the same device
    const again = new SyncClient(h.deps, {
      roomToken: ROOM,
      deviceName: 'Kitchen',
      capabilities: caps,
    });
    again.start();
    h.sockets[1]?.open();
    expect(h.sockets[1]?.sent[0]).toMatchObject({
      type: 'join',
      resume: { deviceId: 'dev_00000001', resumeSecret: 's'.repeat(22) },
    });
  });

  it('pings with the core cadence and estimates the offset from pongs', () => {
    const h = harness();
    const client = new SyncClient(h.deps, { roomToken: ROOM, deviceName: 'K', capabilities: caps });
    client.start();
    const socket = h.sockets[0];
    if (socket === undefined) throw new Error('no socket');
    socket.open();
    socket.receive(welcome());
    // answer each ping with the server 5000 ms ahead; t2 sits exactly mid-way between t1 and t4,
    // i.e. a perfectly symmetric path, so the estimate must be exact
    for (let step = 0; step < 100; step += 1) {
      h.advance(10);
      for (const m of socket.sent.splice(0)) {
        if (m.type !== 'ping') continue;
        h.advance(2);
        const t2 = (m.t1PerfMs + h.now()) / 2 + 5_000;
        socket.receive({
          v: 1,
          type: 'pong',
          seq: m.seq,
          t1PerfMs: m.t1PerfMs,
          t2ServerMs: t2,
          t3ServerMs: t2,
        });
      }
    }
    const estimate = client.estimate;
    expect(estimate).not.toBeNull();
    expect(estimate?.offsetMs).toBeCloseTo(5_000, 6);
  });

  it('reports device health every 2 s once it has an estimate', () => {
    const h = harness();
    const client = new SyncClient(h.deps, { roomToken: ROOM, deviceName: 'K', capabilities: caps });
    client.start();
    const socket = h.sockets[0];
    if (socket === undefined) throw new Error('no socket');
    socket.open();
    socket.receive(welcome());
    const reports = () => socket.sent.filter((m) => m.type === 'deviceReport').length;
    for (let step = 0; step < 500; step += 1) {
      h.advance(10);
      for (const m of socket.sent) {
        if (m.type === 'ping' && !('answered' in m)) {
          Object.assign(m, { answered: true });
          socket.receive({
            v: 1,
            type: 'pong',
            seq: m.seq,
            t1PerfMs: m.t1PerfMs,
            t2ServerMs: m.t1PerfMs + 1,
            t3ServerMs: m.t1PerfMs + 1,
          });
        }
      }
    }
    // 5 s of joined time → 2 reports
    expect(reports()).toBeGreaterThanOrEqual(2);
    expect(reports()).toBeLessThanOrEqual(3);
    expect(socket.sent.find((m) => m.type === 'deviceReport')).toMatchObject({
      audioState: 'running',
      visible: true,
    });
  });

  it('turns protocol errors and closes into a status people can read', () => {
    const h = harness();
    const client = new SyncClient(h.deps, { roomToken: ROOM, deviceName: 'K', capabilities: caps });
    client.start();
    h.sockets[0]?.open();
    h.sockets[0]?.receive({
      v: 1,
      type: 'error',
      code: 'room_not_found',
      message: 'no such room',
      refType: 'join',
    });
    expect(client.status).toEqual({
      phase: 'error',
      code: 'room_not_found',
      message: 'no such room',
    });
    h.sockets[0]?.drop(4404, 'room not found');
    expect(client.status).toEqual({
      phase: 'error',
      code: 'room_not_found',
      message: 'no such room',
    });

    const other = new SyncClient(h.deps, { roomToken: ROOM, deviceName: 'K', capabilities: caps });
    other.start();
    h.sockets[1]?.open();
    h.sockets[1]?.receive(welcome());
    h.sockets[1]?.drop(4001, 'room closed');
    expect(other.status).toEqual({ phase: 'closed', code: 4001, reason: 'room closed' });
  });

  it('ignores frames that fail validation instead of acting on them', () => {
    const h = harness();
    const client = new SyncClient(h.deps, { roomToken: ROOM, deviceName: 'K', capabilities: caps });
    client.start();
    h.sockets[0]?.open();
    h.sockets[0]?.onmessage?.({ data: '{"v":1,"type":"welcome"}' });
    expect(client.status).toEqual({ phase: 'connecting' });
    expect(client.invalidFrames).toBe(1);
  });

  it('stops timers and closes the socket on stop', () => {
    const h = harness();
    const client = new SyncClient(h.deps, { roomToken: ROOM, deviceName: 'K', capabilities: caps });
    client.start();
    h.sockets[0]?.open();
    client.stop();
    expect(h.sockets[0]?.closedWith?.code).toBe(1000);
    const sentBefore = h.sockets[0]?.sent.length ?? 0;
    h.advance(5_000);
    expect(h.sockets[0]?.sent.length).toBe(sentBefore);
  });

  it('prepares each track once, then reports ready with the decode offset', async () => {
    const h = harness();
    const calls: string[] = [];
    let finish: ((value: PreparedTrack) => void) | null = null;
    const client = new SyncClient(
      {
        ...h.deps,
        prepare: (m) => {
          calls.push(m.trackId);
          return new Promise((resolve) => (finish = resolve));
        },
      },
      { roomToken: ROOM, deviceName: 'Kitchen', capabilities: caps },
    );
    client.start();
    const socket = h.sockets[0];
    if (socket === undefined) throw new Error('no socket');
    socket.open();
    socket.receive(welcome());
    socket.receive(prepare);
    socket.receive(prepare);
    expect(calls).toEqual([TRACK]);
    expect(client.tracks.get(TRACK)).toEqual({ state: 'preparing' });

    (finish as ((value: PreparedTrack) => void) | null)?.({
      ok: true,
      trackId: TRACK,
      format: 'flac',
      audio: { sampleRateHz: 48_000, channels: [] },
      decodeOffsetSec: 0.023,
      confidence: 0.99,
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(client.tracks.get(TRACK)?.state).toBe('ready');
    expect(socket.sent.filter((m) => m.type === 'ready')).toEqual([
      { v: 1, type: 'ready', trackId: TRACK, decodeOffsetSec: 0.023 },
    ]);

    // asked again (e.g. after a resume): answers from the cache
    socket.receive(prepare);
    expect(calls).toEqual([TRACK]);
    expect(socket.sent.filter((m) => m.type === 'ready')).toHaveLength(2);
  });

  it('reports prepareFailed with a reason when preparing fails or throws', async () => {
    const h = harness();
    const client = new SyncClient(
      { ...h.deps, prepare: () => Promise.reject(new Error('network down')) },
      { roomToken: ROOM, deviceName: 'Kitchen', capabilities: caps },
    );
    client.start();
    const socket = h.sockets[0];
    if (socket === undefined) throw new Error('no socket');
    socket.open();
    socket.receive(welcome());
    socket.receive(prepare);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(client.tracks.get(TRACK)).toEqual({ state: 'failed', reason: 'network down' });
    expect(socket.sent.filter((m) => m.type === 'prepareFailed')).toEqual([
      { v: 1, type: 'prepareFailed', trackId: TRACK, reason: 'network down' },
    ]);
  });

  it('keeps the latest timeline epoch and the host-set device params', () => {
    const h = harness();
    const client = new SyncClient(h.deps, { roomToken: ROOM, deviceName: 'K', capabilities: caps });
    client.start();
    const socket = h.sockets[0];
    if (socket === undefined) throw new Error('no socket');
    socket.open();
    const epoch = (epochId: number) => ({
      state: 'playing' as const,
      epochId,
      trackId: TRACK,
      anchorServerMs: 1.8e12,
      anchorPositionSec: epochId,
    });
    socket.receive({ ...welcome(), type: 'welcome', timeline: epoch(3) } as ServerMessage);
    expect(client.timeline).toEqual(epoch(3));
    socket.receive({ v: 1, type: 'timeline', epoch: epoch(5) });
    socket.receive({ v: 1, type: 'timeline', epoch: epoch(4) }); // stale: ignored
    expect(client.timeline).toEqual(epoch(5));
    expect(client.params).toEqual({ gain: 1, muted: false, correctionMs: 0 });
    socket.receive({ v: 1, type: 'setDeviceParams', gain: 0.5, muted: true, correctionMs: 120 });
    expect(client.params).toEqual({ gain: 0.5, muted: true, correctionMs: 120 });
  });

  it('puts the player report into device reports', () => {
    const h = harness();
    const client = new SyncClient(
      {
        ...h.deps,
        playbackReport: () => ({
          presentSource: 'outputTimestamp',
          outputLatencyMs: 12.5,
          positionErrorMs: -0.4,
        }),
      },
      { roomToken: ROOM, deviceName: 'K', capabilities: caps },
    );
    client.start();
    const socket = h.sockets[0];
    if (socket === undefined) throw new Error('no socket');
    socket.open();
    socket.receive(welcome());
    for (let step = 0; step < 300; step += 1) {
      h.advance(10);
      for (const m of socket.sent) {
        if (m.type === 'ping' && !('answered' in m)) {
          Object.assign(m, { answered: true });
          socket.receive({
            v: 1,
            type: 'pong',
            seq: m.seq,
            t1PerfMs: m.t1PerfMs,
            t2ServerMs: m.t1PerfMs + 1,
            t3ServerMs: m.t1PerfMs + 1,
          });
        }
      }
    }
    expect(socket.sent.find((m) => m.type === 'deviceReport')).toMatchObject({
      presentSource: 'outputTimestamp',
      outputLatencyMs: 12.5,
      positionErrorMs: -0.4,
    });
  });

  it('reconnects with backoff after an unexpected drop, resuming the same device', () => {
    const h = harness();
    const client = new SyncClient(
      { ...h.deps, random: () => 1 },
      { roomToken: ROOM, deviceName: 'K', capabilities: caps },
    );
    client.start();
    h.sockets[0]?.open();
    h.sockets[0]?.receive(welcome());
    h.sockets[0]?.drop(1006, '');
    expect(client.status).toEqual({ phase: 'reconnecting', attempt: 1 });
    h.advance(499);
    expect(h.sockets).toHaveLength(1);
    h.advance(1);
    expect(h.sockets).toHaveLength(2);
    h.sockets[1]?.drop(1006, ''); // the retry fails too: wait twice as long
    expect(client.status).toEqual({ phase: 'reconnecting', attempt: 2 });
    h.advance(999);
    expect(h.sockets).toHaveLength(2);
    h.advance(1);
    const third = h.sockets[2];
    third?.open();
    expect(third?.sent[0]).toMatchObject({
      type: 'join',
      resume: { deviceId: 'dev_00000001', resumeSecret: 's'.repeat(22) },
    });
    third?.receive(welcome());
    expect(client.status.phase).toBe('joined');
    third?.drop(1012, 'restart'); // a successful join reset the backoff
    h.advance(500);
    expect(h.sockets).toHaveLength(4);
  });

  it('does not retry when retrying cannot help, or before it ever joined', () => {
    for (const code of [1000, 4000, 4001, 4403, 4404, 4409]) {
      const h = harness();
      const client = new SyncClient(h.deps, {
        roomToken: ROOM,
        deviceName: 'K',
        capabilities: caps,
      });
      client.start();
      h.sockets[0]?.open();
      h.sockets[0]?.receive(welcome());
      h.sockets[0]?.drop(code, 'x');
      expect(client.status).toEqual({ phase: 'closed', code, reason: 'x' });
      h.advance(60_000);
      expect(h.sockets).toHaveLength(1);
    }
    const h = harness();
    const client = new SyncClient(h.deps, { roomToken: ROOM, deviceName: 'K', capabilities: caps });
    client.start();
    h.sockets[0]?.drop(1006, '');
    expect(client.status.phase).toBe('closed');
  });

  it('stops retrying when the room has gone by the time it reconnects', () => {
    const h = harness();
    const client = new SyncClient(
      { ...h.deps, random: () => 0 },
      { roomToken: ROOM, deviceName: 'K', capabilities: caps },
    );
    client.start();
    h.sockets[0]?.open();
    h.sockets[0]?.receive(welcome());
    h.sockets[0]?.drop(1006, '');
    h.advance(250);
    h.sockets[1]?.open();
    h.sockets[1]?.receive({
      v: 1,
      type: 'error',
      code: 'room_not_found',
      message: 'no such room',
      refType: 'join',
    });
    h.sockets[1]?.drop(4404, 'room not found');
    expect(client.status).toMatchObject({ phase: 'error', code: 'room_not_found' });
    h.advance(60_000);
    expect(h.sockets).toHaveLength(2);
  });

  it('drops a socket that went silent and reconnects, ignoring the dead socket afterwards', () => {
    const h = harness();
    const client = new SyncClient(
      { ...h.deps, random: () => 0 },
      { roomToken: ROOM, deviceName: 'K', capabilities: caps },
    );
    client.start();
    const first = h.sockets[0];
    first?.open();
    first?.receive(welcome());
    h.advance(5_200); // pings go out, no pongs come back
    expect(first?.closedWith?.code).toBe(4100);
    expect(client.status).toEqual({ phase: 'reconnecting', attempt: 1 });
    first?.receive(welcome('dev_99999999')); // late frames from the dead socket are ignored
    first?.drop(1006, '');
    expect(client.status).toEqual({ phase: 'reconnecting', attempt: 1 });
    h.advance(250);
    expect(h.sockets).toHaveLength(2);
  });

  it('tries at once when told the network or page came back', () => {
    const h = harness();
    const client = new SyncClient(
      { ...h.deps, random: () => 1 },
      { roomToken: ROOM, deviceName: 'K', capabilities: caps },
    );
    client.start();
    h.sockets[0]?.open();
    h.sockets[0]?.receive(welcome());
    client.reconnectNow(); // healthy: nothing to do
    expect(h.sockets).toHaveLength(1);
    h.sockets[0]?.drop(1006, '');
    client.resync();
    expect(h.sockets).toHaveLength(2);
    h.advance(10_000); // the cancelled backoff timer does not open a third
    expect(h.sockets).toHaveLength(2);
    client.stop();
  });
});
