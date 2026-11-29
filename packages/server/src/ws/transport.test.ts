import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { buildApp } from '../app.ts';
import { serverNowMs } from '../clock.ts';
import { RoomRegistry } from '../rooms/registry.ts';
import type { RoomTrack } from '../rooms/room.ts';
import { caps, RawClient } from '../testing/raw-client.ts';

const A = 'a'.repeat(64);
const B = 'b'.repeat(64);

const track = (trackId: string, title: string, durationSec: number): RoomTrack => ({
  trackId,
  title,
  durationSec,
  dir: '/nonexistent',
  files: { wav: { sha256: 'e'.repeat(64), bytes: 1 }, flac: { sha256: 'f'.repeat(64), bytes: 1 } },
  excerpt: { offsetSec: 0, durationSec: 0.5 },
});

let app: FastifyInstance | undefined;
const clients: RawClient[] = [];

afterEach(async () => {
  for (const c of clients.splice(0)) c.close();
  await app?.close();
  app = undefined;
});

async function start(tracks: RoomTrack[]) {
  const registry = new RoomRegistry({ now: serverNowMs });
  app = await buildApp({ logger: false, registry, gateway: { roomStateThrottleMs: 20 } });
  await app.listen({ host: '127.0.0.1', port: 0 });
  const address = app.server.address();
  if (address === null || typeof address === 'string') throw new Error('no port');
  const { room, hostToken } = registry.create();
  for (const t of tracks) room.addTrack(t);
  const connect = async (name: string, asHost = false) => {
    const client = new RawClient(`ws://127.0.0.1:${String(address.port)}/ws`);
    clients.push(client);
    await client.opened();
    client.send({
      v: 1,
      type: 'join',
      roomToken: room.token,
      deviceName: name,
      capabilities: caps,
      ...(asHost ? { hostToken } : {}),
    });
    const welcome = await client.waitFor('welcome');
    return { client, welcome };
  };
  return { room, connect };
}

const hostAction = (action: Record<string, unknown>) => ({ v: 1, type: 'hostAction', action });

describe('transport (shared timeline)', () => {
  it('turns host actions into epochs that every device receives identically', async () => {
    const { connect } = await start([track(A, 'One', 120), track(B, 'Two', 60)]);
    const host = await connect('Host', true);
    const guest1 = await connect('Guest 1');
    const guest2 = await connect('Guest 2');

    const before = serverNowMs();
    host.client.send(hostAction({ kind: 'play' }));
    const epochs = await Promise.all(
      [host, guest1, guest2].map((d) => d.client.waitFor('timeline')),
    );
    const [first] = epochs;
    if (first === undefined) throw new Error('no epoch');
    for (const e of epochs) expect(e.epoch).toEqual(first.epoch);
    expect(first.epoch).toMatchObject({
      state: 'playing',
      epochId: 1,
      trackId: A,
      anchorPositionSec: 0,
    });
    if (first.epoch.state !== 'playing') return;
    // effective one lead (600 ms on a quiet LAN) after the action
    expect(first.epoch.anchorServerMs - before).toBeGreaterThanOrEqual(600);
    expect(first.epoch.anchorServerMs - before).toBeLessThan(900);

    host.client.send(hostAction({ kind: 'pause' }));
    const paused = await guest1.client.waitFor('timeline', (m) => m.epoch.epochId === 2);
    expect(paused.epoch.state).toBe('paused');
    host.client.send(hostAction({ kind: 'skip' }));
    expect(
      (await guest2.client.waitFor('timeline', (m) => m.epoch.epochId === 3)).epoch,
    ).toMatchObject({
      state: 'paused',
      trackId: B,
      positionSec: 0,
    });
    host.client.send(hostAction({ kind: 'seek', positionSec: 30 }));
    expect(
      (await guest1.client.waitFor('timeline', (m) => m.epoch.epochId === 4)).epoch,
    ).toMatchObject({
      positionSec: 30,
    });
  });

  it('gives a late joiner the current epoch in its welcome', async () => {
    const { connect, room } = await start([track(A, 'One', 120)]);
    const host = await connect('Host', true);
    host.client.send(hostAction({ kind: 'play', positionSec: 42 }));
    const live = await host.client.waitFor('timeline');
    const late = await connect('Late');
    expect(late.welcome.timeline).toEqual(live.epoch);
    expect(room.timeline).toEqual(live.epoch);
  });

  it('only lets the host control playback, and says when there is nothing to play', async () => {
    const { connect } = await start([]);
    const host = await connect('Host', true);
    const guest = await connect('Guest');
    guest.client.send(hostAction({ kind: 'play' }));
    expect((await guest.client.waitFor('error')).code).toBe('not_host');
    host.client.send(hostAction({ kind: 'play' }));
    expect((await host.client.waitFor('error')).message).toBe('add a track first');
  });

  it('starts the next track exactly when the current one ends (gapless)', async () => {
    const { connect } = await start([track(A, 'Short', 0.3), track(B, 'Next', 60)]);
    const host = await connect('Host', true);
    host.client.send(hostAction({ kind: 'play' }));
    const first = await host.client.waitFor('timeline', (m) => m.epoch.epochId === 1);
    const next = await host.client.waitFor('timeline', (m) => m.epoch.epochId === 2, 5_000);
    if (first.epoch.state !== 'playing' || next.epoch.state !== 'playing')
      throw new Error('not playing');
    expect(next.epoch.trackId).toBe(B);
    expect(next.epoch.anchorServerMs).toBeCloseTo(first.epoch.anchorServerMs + 300, 6);
    const stop = await host.client
      .waitFor('timeline', (m) => m.epoch.epochId === 3, 500)
      .catch(() => null);
    expect(stop).toBeNull(); // the 60 s track is still playing
  });
});
