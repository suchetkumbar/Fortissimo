import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { buildApp } from '../app.ts';
import { RoomRegistry } from '../rooms/registry.ts';

let app: FastifyInstance | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

async function start(
  options: { maxRooms?: number; resolvePerMinute?: number; createPerMinute?: number } = {},
) {
  const registry = new RoomRegistry({ now: () => 0, maxRooms: options.maxRooms ?? 100 });
  app = await buildApp({
    logger: false,
    registry,
    rateLimits: {
      resolvePerMinute: options.resolvePerMinute ?? 20,
      createPerMinute: options.createPerMinute ?? 10,
    },
  });
  return { app, registry };
}

interface CreatedRoom {
  roomToken: string;
  code: string;
  hostToken: string;
  joinPath: string;
}

describe('POST /api/rooms', () => {
  it('creates a room and returns its token, code, host token and join path', async () => {
    const { app, registry } = await start();
    const res = await app.inject({ method: 'POST', url: '/api/rooms' });
    expect(res.statusCode).toBe(201);
    const body = res.json<CreatedRoom>();
    expect(body.roomToken).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(body.code).toMatch(/^[A-Z2-9]{5}$/);
    expect(body.hostToken).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(body.joinPath).toBe(`/r/${body.roomToken}`);
    expect(registry.byToken(body.roomToken)?.isHostToken(body.hostToken)).toBe(true);
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('accepts the Android app’s request shape (an empty JSON object), not an empty JSON body', async () => {
    const { app } = await start();
    const json = { 'content-type': 'application/json' };
    expect(
      (await app.inject({ method: 'POST', url: '/api/rooms', headers: json, payload: '{}' }))
        .statusCode,
    ).toBe(201);
    // what the app used to send: Fastify refuses it, so clients must not
    expect(
      (await app.inject({ method: 'POST', url: '/api/rooms', headers: json, payload: '' }))
        .statusCode,
    ).toBe(400);
  });

  it('answers 503 when the server holds as many rooms as it allows', async () => {
    const { app } = await start({ maxRooms: 1 });
    expect((await app.inject({ method: 'POST', url: '/api/rooms' })).statusCode).toBe(201);
    const full = await app.inject({ method: 'POST', url: '/api/rooms' });
    expect(full.statusCode).toBe(503);
    expect(full.json()).toEqual({ error: 'room_limit' });
  });

  it('rate-limits room creation per client', async () => {
    const { app } = await start({ createPerMinute: 2 });
    for (let i = 0; i < 2; i += 1) {
      expect((await app.inject({ method: 'POST', url: '/api/rooms' })).statusCode).toBe(201);
    }
    const limited = await app.inject({ method: 'POST', url: '/api/rooms' });
    expect(limited.statusCode).toBe(429);
    expect(limited.headers['cross-origin-embedder-policy']).toBe('require-corp');
  });
});

describe('GET /api/rooms/resolve', () => {
  it('resolves a short code to the room token, forgiving how it was typed', async () => {
    const { app } = await start();
    const created = (await app.inject({ method: 'POST', url: '/api/rooms' })).json<CreatedRoom>();
    const typed = `${created.code.slice(0, 2).toLowerCase()}-${created.code.slice(2)}`;
    const res = await app.inject({ method: 'GET', url: `/api/rooms/resolve?code=${typed}` });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ roomToken: created.roomToken });
  });

  it('answers 404 for unknown codes without leaking anything', async () => {
    const { app } = await start();
    const res = await app.inject({ method: 'GET', url: '/api/rooms/resolve?code=ZZZZZ' });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: 'room_not_found' });
  });

  it.each(['', 'AB', 'ABCDEFGHIJK', '!!!!!'])(
    'answers 400 for a malformed code %j',
    async (code) => {
      const { app } = await start();
      const res = await app.inject({
        method: 'GET',
        url: `/api/rooms/resolve?code=${encodeURIComponent(code)}`,
      });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toEqual({ error: 'invalid_code' });
    },
  );

  it('rate-limits lookups per client, so codes cannot be guessed quickly', async () => {
    const { app } = await start({ resolvePerMinute: 3 });
    for (let i = 0; i < 3; i += 1) {
      expect(
        (await app.inject({ method: 'GET', url: '/api/rooms/resolve?code=ZZZZZ' })).statusCode,
      ).toBe(404);
    }
    const limited = await app.inject({ method: 'GET', url: '/api/rooms/resolve?code=ZZZZZ' });
    expect(limited.statusCode).toBe(429);
    expect(limited.json()).toMatchObject({ error: 'rate_limited' });
  });
});

describe('rate limits behind a tunnel', () => {
  const lookup = (server: FastifyInstance, forwardedFor: string) =>
    server.inject({
      method: 'GET',
      url: '/api/rooms/resolve?code=ZZZZZ',
      headers: { 'x-forwarded-for': forwardedFor },
    });

  it('ignores X-Forwarded-For by default, so clients cannot dodge the limit', async () => {
    app = await buildApp({
      logger: false,
      rateLimits: { resolvePerMinute: 1, createPerMinute: 10 },
    });
    expect((await lookup(app, '10.0.0.1')).statusCode).toBe(404);
    expect((await lookup(app, '10.0.0.2')).statusCode).toBe(429);
  });

  it('keys the limit by the forwarded client address when the proxy is trusted', async () => {
    app = await buildApp({
      logger: false,
      trustProxy: true,
      rateLimits: { resolvePerMinute: 1, createPerMinute: 10 },
    });
    expect((await lookup(app, '10.0.0.1')).statusCode).toBe(404);
    expect((await lookup(app, '10.0.0.2')).statusCode).toBe(404);
    expect((await lookup(app, '10.0.0.1')).statusCode).toBe(429);
  });
});
