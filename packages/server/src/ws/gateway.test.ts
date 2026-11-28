import { parseServerMessage, type ClientMessage, type ServerMessage } from '@fortissimo/core';
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { buildApp } from '../app.ts';

type Of<T extends ServerMessage['type']> = Extract<ServerMessage, { type: T }>;

const caps = {
  audioWorklet: true,
  wakeLock: true,
  getOutputTimestamp: true,
  outputLatency: true,
  crossOriginIsolated: true,
  sampleRateHz: 48_000,
  userAgent: 'test',
};

/** Minimal raw client: collects validated server messages and close events. */
class RawClient {
  readonly messages: ServerMessage[] = [];
  readonly invalid: string[] = [];
  closed: { code: number; reason: string } | null = null;
  readonly #socket: WebSocket;
  readonly #waiters: (() => void)[] = [];

  constructor(url: string) {
    this.#socket = new WebSocket(url);
    this.#socket.on('message', (data: Buffer) => {
      const parsed = parseServerMessage(data.toString('utf8'));
      if (parsed.ok) this.messages.push(parsed.message);
      else this.invalid.push(parsed.message);
      this.#notify();
    });
    this.#socket.on('close', (code, reason) => {
      this.closed = { code, reason: reason.toString() };
      this.#notify();
    });
  }

  opened(): Promise<void> {
    return new Promise((resolve, reject) => {
      this.#socket.once('open', () => {
        resolve();
      });
      this.#socket.once('error', reject);
    });
  }

  send(message: ClientMessage | Record<string, unknown>): void {
    this.#socket.send(JSON.stringify(message));
  }

  sendRaw(text: string): void {
    this.#socket.send(text);
  }

  close(): void {
    this.#socket.close();
  }

  async waitFor<T extends ServerMessage['type']>(
    type: T,
    predicate: (m: Of<T>) => boolean = () => true,
    timeoutMs = 2_000,
  ): Promise<Of<T>> {
    const find = () =>
      this.messages.find((m): m is Of<T> => m.type === type && predicate(m as Of<T>));
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const found = find();
      if (found !== undefined) return found;
      if (Date.now() > deadline) throw new Error(`timed out waiting for ${type}`);
      await new Promise<void>((resolve) => {
        this.#waiters.push(resolve);
        setTimeout(resolve, 50);
      });
    }
  }

  async waitClosed(timeoutMs = 2_000): Promise<{ code: number; reason: string }> {
    const deadline = Date.now() + timeoutMs;
    while (this.closed === null) {
      if (Date.now() > deadline) throw new Error('timed out waiting for close');
      await new Promise<void>((resolve) => {
        this.#waiters.push(resolve);
        setTimeout(resolve, 50);
      });
    }
    return this.closed;
  }

  #notify(): void {
    for (const waiter of this.#waiters.splice(0)) waiter();
  }
}

let app: FastifyInstance | undefined;
const clients: RawClient[] = [];

afterEach(async () => {
  for (const c of clients.splice(0)) c.close();
  await app?.close();
  app = undefined;
});

async function startServer(gateway: Record<string, number> = {}) {
  app = await buildApp({ logger: false, gateway: { roomStateThrottleMs: 20, ...gateway } });
  await app.listen({ host: '127.0.0.1', port: 0 });
  const address = app.server.address();
  if (address === null || typeof address === 'string') throw new Error('no port');
  const base = `127.0.0.1:${String(address.port)}`;
  const server = app;
  const createRoom = async () =>
    (await server.inject({ method: 'POST', url: '/api/rooms' })).json<{
      roomToken: string;
      hostToken: string;
      code: string;
    }>();
  const connect = async (path = '/ws') => {
    const client = new RawClient(`ws://${base}${path}`);
    clients.push(client);
    await client.opened();
    return client;
  };
  return { createRoom, connect, server };
}

const join = (
  roomToken: string,
  extra: Partial<Extract<ClientMessage, { type: 'join' }>> = {},
) => ({
  v: 1 as const,
  type: 'join' as const,
  roomToken,
  deviceName: 'Phone',
  capabilities: caps,
  ...extra,
});

describe('WebSocket gateway', () => {
  it('answers pings with server timestamps, even before joining', async () => {
    const { connect } = await startServer();
    const c = await connect();
    const before = performance.timeOrigin + performance.now();
    c.send({ v: 1, type: 'ping', seq: 7, t1PerfMs: 123.25 });
    const pong = await c.waitFor('pong');
    const after = performance.timeOrigin + performance.now();
    expect(pong.seq).toBe(7);
    expect(pong.t1PerfMs).toBe(123.25);
    expect(pong.t2ServerMs).toBeGreaterThanOrEqual(before);
    expect(pong.t3ServerMs).toBeGreaterThanOrEqual(pong.t2ServerMs);
    expect(pong.t3ServerMs).toBeLessThanOrEqual(after);
  });

  it('reports bad frames and keeps the socket open', async () => {
    const { connect } = await startServer();
    const c = await connect();
    c.sendRaw('{"v":1,');
    expect((await c.waitFor('error')).code).toBe('bad_json');
    c.send({ v: 1, type: 'ping', seq: 1 });
    expect((await c.waitFor('error', (e) => e.code === 'invalid_message')).refType).toBe('ping');
    c.send({ v: 1, type: 'ping', seq: 2, t1PerfMs: 0 });
    expect((await c.waitFor('pong')).seq).toBe(2);
    expect(c.closed).toBeNull();
  });

  it('requires a join before anything but pings', async () => {
    const { connect } = await startServer();
    const c = await connect();
    c.send({ v: 1, type: 'updateDevice', deviceName: 'X' });
    expect((await c.waitFor('error')).code).toBe('not_joined');
  });

  it('closes the socket for an unknown room', async () => {
    const { connect } = await startServer();
    const c = await connect();
    c.send(join('x'.repeat(22)));
    expect((await c.waitFor('error')).code).toBe('room_not_found');
    expect((await c.waitClosed()).code).toBe(4404);
  });

  it('welcomes guests and the host, and keeps the host informed', async () => {
    const { connect, createRoom } = await startServer();
    const room = await createRoom();
    const host = await connect();
    host.send(join(room.roomToken, { deviceName: 'Host', hostToken: room.hostToken }));
    const hostWelcome = await host.waitFor('welcome');
    expect(hostWelcome.role).toBe('host');
    expect(hostWelcome.room.code).toBe(room.code);

    const guest = await connect();
    guest.send(join(room.roomToken, { deviceName: 'Guest' }));
    const guestWelcome = await guest.waitFor('welcome');
    expect(guestWelcome.role).toBe('guest');
    expect(guestWelcome.timeline).toBeNull();

    const seen = await host.waitFor('roomState', (m) =>
      m.room.devices.some((d) => d.name === 'Guest'),
    );
    expect(seen.room.devices.find((d) => d.name === 'Guest')?.health).toBeNull();

    guest.send({
      v: 1,
      type: 'deviceReport',
      offsetMs: 1,
      offsetUncertaintyMs: 0.1,
      rttMs: 4,
      driftPpm: 3,
      presentSource: 'none',
      outputLatencyMs: null,
      positionErrorMs: null,
      audioState: 'running',
      visible: true,
    });
    const withHealth = await host.waitFor('roomState', (m) =>
      m.room.devices.some((d) => d.name === 'Guest' && d.health?.rttMs === 4),
    );
    expect(withHealth.room.hostDeviceId).toBe(hostWelcome.deviceId);
  });

  it('refuses host actions from guests and a wrong host token', async () => {
    const { connect, createRoom } = await startServer();
    const room = await createRoom();
    const guest = await connect();
    guest.send(join(room.roomToken));
    await guest.waitFor('welcome');
    guest.send({ v: 1, type: 'hostAction', action: { kind: 'closeRoom' } });
    expect((await guest.waitFor('error')).code).toBe('not_host');

    const impostor = await connect();
    impostor.send(join(room.roomToken, { hostToken: 'y'.repeat(22) }));
    expect((await impostor.waitFor('error')).code).toBe('not_host');
    expect((await impostor.waitClosed()).code).toBe(4403);
  });

  it('forwards per-device parameters from the host to that device', async () => {
    const { connect, createRoom } = await startServer();
    const room = await createRoom();
    const host = await connect();
    host.send(join(room.roomToken, { hostToken: room.hostToken }));
    await host.waitFor('welcome');
    const guest = await connect();
    guest.send(join(room.roomToken));
    const { deviceId } = await guest.waitFor('welcome');

    host.send({
      v: 1,
      type: 'hostAction',
      action: { kind: 'setDeviceParams', deviceId, gain: 0.5 },
    });
    expect(await guest.waitFor('setDeviceParams')).toMatchObject({
      gain: 0.5,
      muted: false,
      correctionMs: 0,
    });
    host.send({
      v: 1,
      type: 'hostAction',
      action: { kind: 'setDeviceParams', deviceId, muted: true },
    });
    expect(await guest.waitFor('setDeviceParams', (m) => m.muted)).toMatchObject({
      gain: 0.5,
      muted: true,
    });
  });

  it('says which host actions are not available yet', async () => {
    const { connect, createRoom } = await startServer();
    const room = await createRoom();
    const host = await connect();
    host.send(join(room.roomToken, { hostToken: room.hostToken }));
    await host.waitFor('welcome');
    host.send({ v: 1, type: 'hostAction', action: { kind: 'play' } });
    expect((await host.waitFor('error')).code).toBe('unsupported');
  });

  it('lets a device resume its identity after reconnecting', async () => {
    const { connect, createRoom } = await startServer();
    const room = await createRoom();
    const host = await connect();
    host.send(join(room.roomToken, { hostToken: room.hostToken }));
    await host.waitFor('welcome');

    const first = await connect();
    first.send(join(room.roomToken, { deviceName: 'Roamer' }));
    const welcome = await first.waitFor('welcome');
    first.close();
    await host.waitFor('roomState', (m) =>
      m.room.devices.some((d) => d.name === 'Roamer' && !d.connected),
    );

    const again = await connect();
    again.send(
      join(room.roomToken, {
        deviceName: 'Roamer',
        resume: { deviceId: welcome.deviceId, resumeSecret: welcome.resumeSecret },
      }),
    );
    expect((await again.waitFor('welcome')).deviceId).toBe(welcome.deviceId);
    await host.waitFor('roomState', (m) =>
      m.room.devices.some((d) => d.deviceId === welcome.deviceId && d.connected),
    );
  });

  it('closes every socket when the host closes the room', async () => {
    const { connect, createRoom, server } = await startServer();
    const room = await createRoom();
    const host = await connect();
    host.send(join(room.roomToken, { hostToken: room.hostToken }));
    await host.waitFor('welcome');
    const guest = await connect();
    guest.send(join(room.roomToken));
    await guest.waitFor('welcome');

    host.send({ v: 1, type: 'hostAction', action: { kind: 'closeRoom' } });
    expect((await guest.waitClosed()).code).toBe(4001);
    expect((await host.waitClosed()).code).toBe(4001);
    const res = await server.inject({ method: 'GET', url: `/api/rooms/resolve?code=${room.code}` });
    expect(res.statusCode).toBe(404);
  });

  it('drops oversized frames by closing the socket', async () => {
    const { connect } = await startServer();
    const c = await connect();
    c.sendRaw('x'.repeat(70 * 1024));
    expect((await c.waitClosed()).code).toBe(1009);
  });

  it('rate-limits a flooding client', async () => {
    const { connect } = await startServer({ messageBurst: 5, messagesPerSecond: 1 });
    const c = await connect();
    for (let i = 0; i < 10; i += 1) c.send({ v: 1, type: 'ping', seq: i, t1PerfMs: 0 });
    expect((await c.waitFor('error')).code).toBe('rate_limited');
    expect(c.messages.filter((m) => m.type === 'pong').length).toBeLessThanOrEqual(5);
  });

  it('only accepts WebSocket upgrades on /ws', async () => {
    const { connect } = await startServer();
    await expect(connect('/other')).rejects.toThrow();
  });

  it('every message the server sends passes the protocol schema', async () => {
    const { connect, createRoom } = await startServer();
    const room = await createRoom();
    const host = await connect();
    host.send(join(room.roomToken, { hostToken: room.hostToken }));
    await host.waitFor('welcome');
    host.send({ v: 1, type: 'ping', seq: 1, t1PerfMs: 5 });
    await host.waitFor('pong');
    expect(host.invalid).toEqual([]);
  });
});
