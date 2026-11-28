import type { FastifyInstance } from 'fastify';
import { performance } from 'node:perf_hooks';
import { afterEach, describe, expect, it } from 'vitest';
import { buildApp } from '../app.ts';
import { ProtocolClient } from './protocol-client.ts';

let app: FastifyInstance | undefined;
const clients: ProtocolClient[] = [];
afterEach(async () => {
  for (const c of clients.splice(0)) c.close();
  await app?.close();
  app = undefined;
});

async function start(roomStateThrottleMs = 100) {
  app = await buildApp({ logger: false, gateway: { roomStateThrottleMs } });
  await app.listen({ host: '127.0.0.1', port: 0 });
  const address = app.server.address();
  if (address === null || typeof address === 'string') throw new Error('no port');
  const url = `ws://127.0.0.1:${String(address.port)}/ws`;
  const room = (await app.inject({ method: 'POST', url: '/api/rooms' })).json<{
    roomToken: string;
    hostToken: string;
  }>();
  const connect = async () => {
    const client = await ProtocolClient.connect(url);
    clients.push(client);
    return client;
  };
  return { room, connect };
}

describe('ProtocolClient against the real server', () => {
  it('a test host and two guests join and converge on the true clock offset', async () => {
    const { room, connect } = await start();
    const host = await connect();
    await host.join({
      roomToken: room.roomToken,
      deviceName: 'Test host',
      hostToken: room.hostToken,
    });
    const guests = [await connect(), await connect()];
    for (const [i, g] of guests.entries()) {
      await g.join({ roomToken: room.roomToken, deviceName: `Guest ${String(i)}` });
    }
    for (const c of [host, ...guests]) c.startSync();
    await new Promise((resolve) => setTimeout(resolve, 1_500));

    // Same process: server time = timeOrigin + performance.now(), client time = performance.now(),
    // so the true server − client offset is exactly performance.timeOrigin.
    for (const c of [host, ...guests]) {
      const estimate = c.estimate();
      expect(estimate).not.toBeNull();
      expect(Math.abs((estimate?.offsetMs ?? 0) - performance.timeOrigin)).toBeLessThan(1);
      expect(c.invalidFrames).toEqual([]);
    }
    const state = await host.waitFor('roomState', (m) => m.room.devices.length === 3);
    expect(state.room.devices.map((d) => d.role).sort()).toEqual(['guest', 'guest', 'host']);
  });

  it('throttles roomState to the host while 30 guests report', async () => {
    const throttleMs = 100;
    const { room, connect } = await start(throttleMs);
    const host = await connect();
    await host.join({
      roomToken: room.roomToken,
      deviceName: 'Test host',
      hostToken: room.hostToken,
    });
    const guests = await Promise.all(Array.from({ length: 30 }, () => connect()));
    await Promise.all(
      guests.map((g, i) => g.join({ roomToken: room.roomToken, deviceName: `G${String(i)}` })),
    );
    for (const g of guests) g.startSync();
    await new Promise((resolve) => setTimeout(resolve, 300));

    const before = host.count('roomState');
    const startedMs = performance.now();
    const reporting = setInterval(() => {
      for (const g of guests) g.report();
    }, 50);
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    clearInterval(reporting);
    const elapsedMs = performance.now() - startedMs;
    const received = host.count('roomState') - before;

    // 30 guests × 20 reports/s would be 600 updates/s unthrottled
    expect(received).toBeGreaterThan(0);
    expect(received).toBeLessThanOrEqual(Math.ceil(elapsedMs / throttleMs) + 1);
    const last = await host.waitFor(
      'roomState',
      (m) => m.room.devices.filter((d) => d.health !== null).length === 30,
    );
    expect(last.room.devices).toHaveLength(31);
  });
});
