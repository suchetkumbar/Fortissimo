import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../app.ts';
import { toolPaths } from '../ingest/ingest.ts';
import { caps, RawClient } from '../testing/raw-client.ts';

const tools = toolPaths(process.env);
const available = spawnSync(tools.ffmpeg, ['-version']).status === 0;

function multipart(filename: string, content: Buffer) {
  const boundary = '----fortissimo-test-boundary';
  const payload = Buffer.concat([
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\n` +
        'Content-Type: application/octet-stream\r\n\r\n',
    ),
    content,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);
  return { payload, headers: { 'content-type': `multipart/form-data; boundary=${boundary}` } };
}

describe.skipIf(!available)('track upload and delivery (needs ffmpeg)', () => {
  let fixtures: string;
  let tone: Buffer;
  let otherTone: Buffer;
  let app: FastifyInstance | undefined;
  let dataDir: string;
  const clients: RawClient[] = [];

  beforeAll(() => {
    fixtures = mkdtempSync(join(tmpdir(), 'fortissimo-upload-'));
    const make = (name: string, freq: number) => {
      const path = join(fixtures, name);
      const r = spawnSync(tools.ffmpeg, [
        '-nostdin',
        '-v',
        'error',
        '-y',
        '-f',
        'lavfi',
        '-i',
        `sine=frequency=${String(freq)}:duration=2`,
        '-c:a',
        'libmp3lame',
        path,
      ]);
      if (r.status !== 0) throw new Error(r.stderr.toString());
      return readFileSync(path);
    };
    tone = make('tone.mp3', 440);
    otherTone = make('other.mp3', 660);
  });

  afterAll(() => {
    rmSync(fixtures, { recursive: true, force: true });
  });

  afterEach(async () => {
    for (const c of clients.splice(0)) c.close();
    await app?.close();
    app = undefined;
    rmSync(dataDir, { recursive: true, force: true });
  });

  async function start(maxUploadBytes = 10 * 1024 * 1024) {
    dataDir = mkdtempSync(join(tmpdir(), 'fortissimo-data-'));
    app = await buildApp({
      logger: false,
      gateway: { roomStateThrottleMs: 20 },
      tracks: { dataDir, tools, maxUploadBytes },
    });
    await app.listen({ host: '127.0.0.1', port: 0 });
    const address = app.server.address();
    if (address === null || typeof address === 'string') throw new Error('no port');
    const server = app;
    const room = (await server.inject({ method: 'POST', url: '/api/rooms' })).json<{
      roomToken: string;
      hostToken: string;
    }>();
    const upload = (content: Buffer, filename = 'Song.mp3', hostToken = room.hostToken) =>
      server.inject({
        method: 'POST',
        url: `/api/rooms/${room.roomToken}/tracks`,
        ...multipart(filename, content),
        headers: { ...multipart(filename, content).headers, authorization: `Bearer ${hostToken}` },
      });
    const connect = async (asHost = false) => {
      const client = new RawClient(`ws://127.0.0.1:${String(address.port)}/ws`);
      clients.push(client);
      await client.opened();
      client.send({
        v: 1,
        type: 'join',
        roomToken: room.roomToken,
        deviceName: asHost ? 'Host' : 'Phone',
        capabilities: caps,
        ...(asHost ? { hostToken: room.hostToken } : {}),
      });
      await client.waitFor('welcome');
      return client;
    };
    return { server, room, upload, connect };
  }

  it('only the host may upload', async () => {
    const { server, room, upload } = await start();
    expect((await upload(tone, 'x.mp3', 'w'.repeat(22))).statusCode).toBe(403);
    const noAuth = await server.inject({
      method: 'POST',
      url: `/api/rooms/${room.roomToken}/tracks`,
      ...multipart('x.mp3', tone),
    });
    expect(noAuth.statusCode).toBe(403);
    const noRoom = await server.inject({
      method: 'POST',
      url: '/api/rooms/NoSuchRoomTokenAtAll1/tracks',
      ...multipart('x.mp3', tone),
    });
    expect(noRoom.statusCode).toBe(404);
  });

  it('transcodes an upload, tells every device to prepare it, and serves the files', async () => {
    const { server, room, upload, connect } = await start();
    const guest = await connect();

    const response = await upload(tone, 'My Song.mp3');
    expect(response.statusCode).toBe(201);
    const created = response.json<{ trackId: string; title: string; durationSec: number }>();
    expect(created.title).toBe('My Song');
    expect(created.trackId).toMatch(/^[0-9a-f]{64}$/);

    const prepare = await guest.waitFor('prepare');
    expect(prepare.trackId).toBe(created.trackId);
    expect(prepare.variants.map((v) => v.format)).toEqual(['flac', 'wav']);
    const state = await guest.waitFor('roomState', (m) => m.room.queue.length === 1);
    expect(state.room.queue[0]?.title).toBe('My Song');

    for (const variant of prepare.variants) {
      const file = await server.inject({ method: 'GET', url: variant.url });
      expect(file.statusCode).toBe(200);
      expect(file.headers['content-type']).toBe(
        variant.format === 'flac' ? 'audio/flac' : 'audio/wav',
      );
      expect(file.rawPayload.length).toBe(variant.bytes);
      expect(createHash('sha256').update(file.rawPayload).digest('hex')).toBe(variant.sha256);
    }
    const excerpt = await server.inject({ method: 'GET', url: prepare.excerpt.url });
    expect(excerpt.statusCode).toBe(200);

    const partial = await server.inject({
      method: 'GET',
      url: prepare.variants[0]?.url ?? '',
      headers: { range: 'bytes=0-99' },
    });
    expect(partial.statusCode).toBe(206);
    expect(partial.rawPayload.length).toBe(100);

    expect(
      (
        await server.inject({
          method: 'GET',
          url: `/api/rooms/${room.roomToken}/tracks/${created.trackId}/upload`,
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (
        await server.inject({
          method: 'GET',
          url: `/api/rooms/${room.roomToken}/tracks/${'0'.repeat(64)}/track.wav`,
        })
      ).statusCode,
    ).toBe(404);
  });

  it('sends prepares for queued tracks to devices that join later', async () => {
    const { upload, connect } = await start();
    const first = (await upload(tone)).json<{ trackId: string }>();
    const second = (await upload(otherTone, 'Other.mp3')).json<{ trackId: string }>();
    const late = await connect();
    await late.waitFor('prepare', (m) => m.trackId === second.trackId);
    expect(late.messages.flatMap((m) => (m.type === 'prepare' ? [m.trackId] : []))).toEqual([
      first.trackId,
      second.trackId,
    ]);
  });

  it('treats the same audio uploaded twice as one track', async () => {
    const { server, room, upload } = await start();
    const a = await upload(tone, 'a.mp3');
    const b = await upload(tone, 'b.mp3');
    expect(a.statusCode).toBe(201);
    expect(b.statusCode).toBe(200);
    expect(b.json<{ trackId: string }>().trackId).toBe(a.json<{ trackId: string }>().trackId);
    expect(server).toBeDefined();
    expect(readdirSync(join(dataDir, 'rooms', room.roomToken, 'tracks'))).toHaveLength(1);
  });

  it('rejects files that are not audio, and files over the size limit', async () => {
    const { upload } = await start(64 * 1024);
    const notAudio = await upload(Buffer.from('definitely not audio'), 'notes.txt');
    expect(notAudio.statusCode).toBe(415);
    const tooBig = await upload(Buffer.alloc(200 * 1024, 1), 'huge.mp3');
    expect(tooBig.statusCode).toBe(413);
    expect(readdirSync(join(dataDir, 'tmp'))).toEqual([]);
  });

  it('deletes a room’s files when the room closes', async () => {
    const { server, room, upload } = await start();
    await upload(tone);
    const roomDir = join(dataDir, 'rooms', room.roomToken);
    expect(existsSync(roomDir)).toBe(true);
    await server.close();
    app = undefined;
    expect(existsSync(roomDir)).toBe(false);
  });

  it('sync-test mode adds the 10-minute click track once and plays it from the start', async () => {
    const { connect } = await start();
    const host = await connect(true);
    const guest = await connect();

    host.send({ v: 1, type: 'hostAction', action: { kind: 'syncTest', on: true } });
    const prepare = await guest.waitFor('prepare', () => true, 60_000);
    expect(prepare.durationSec).toBeCloseTo(600, 3);
    const playing = await guest.waitFor('timeline', (m) => m.epoch.state === 'playing', 10_000);
    expect(playing.epoch).toMatchObject({ trackId: prepare.trackId, anchorPositionSec: 0 });
    const state = await guest.waitFor('roomState', (m) => m.room.queue.length === 1, 5_000);
    expect(state.room.queue[0]?.title).toBe('Sync test (clicks)');

    host.send({ v: 1, type: 'hostAction', action: { kind: 'syncTest', on: false } });
    await guest.waitFor('timeline', (m) => m.epoch.state === 'paused', 5_000);

    // on again: the same track (not a second copy), from the start
    host.send({ v: 1, type: 'hostAction', action: { kind: 'syncTest', on: true } });
    const again = await guest.waitFor(
      'timeline',
      (m) => m.epoch.state === 'playing' && m.epoch.epochId > playing.epoch.epochId,
      60_000,
    );
    expect(again.epoch).toMatchObject({ trackId: prepare.trackId, anchorPositionSec: 0 });
    expect(guest.messages.filter((m) => m.type === 'prepare')).toHaveLength(1);
    // the generated source is cached for the next room
    expect(readdirSync(join(dataDir, 'cache'))).toEqual(['clicks-600s-48000.wav']);
  }, 120_000);
});
