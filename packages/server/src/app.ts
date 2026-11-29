import rateLimit from '@fastify/rate-limit';
import multipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import { PROTOCOL_VERSION } from '@fortissimo/core';
import fastify, { type FastifyInstance } from 'fastify';
import { existsSync } from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { extname, join } from 'node:path';
import { serverNowMs } from './clock.ts';
import type { LogLevel } from './config.ts';
import { registerSecurityHeaders } from './http/headers.ts';
import {
  DEFAULT_ROOM_RATE_LIMITS,
  registerRoomRoutes,
  type RoomRateLimits,
} from './http/rooms-routes.ts';
import { registerTrackRoutes } from './http/tracks-routes.ts';
import type { ToolPaths } from './ingest/ingest.ts';
import { TrackIngester } from './ingest/track-ingester.ts';
import { TrackStore } from './ingest/track-store.ts';
import { RoomRegistry } from './rooms/registry.ts';
import { attachGateway, type GatewayOptions } from './ws/gateway.ts';

export interface AppOptions {
  readonly logger: false | { readonly level: LogLevel };
  /** TLS material; omit for plain HTTP (tests, or behind a TLS-terminating tunnel). */
  readonly https?: { readonly cert: string; readonly key: string };
  /** Production web build. Not served if missing (in dev, Vite serves the web app). */
  readonly webDistDir?: string;
  /**
   * Public certificate of the local dev CA, offered for download so phones can trust it once.
   * Only the certificate: the CA key never leaves the cert directory.
   */
  readonly devCaCertPem?: string;
  readonly now?: () => number;
  /** Room state; a fresh registry by default. */
  readonly registry?: RoomRegistry;
  readonly rateLimits?: RoomRateLimits;
  /** How often idle and expired rooms are swept. */
  readonly sweepIntervalMs?: number;
  readonly gateway?: Partial<GatewayOptions>;
  /** See ServerConfig.trustProxy. */
  readonly trustProxy?: boolean;
  /** Uploaded tracks and transcodes; omit to disable uploads. Wiped at startup. */
  readonly tracks?: {
    readonly dataDir: string;
    readonly tools: ToolPaths;
    readonly maxUploadBytes: number;
  };
}

/** Builds the HTTP app without listening, so tests can use `inject`. */
export async function buildApp(options: AppOptions): Promise<FastifyInstance> {
  const now = options.now ?? serverNowMs;
  const tls = options.https;
  const app = fastify({
    logger: options.logger,
    trustProxy: options.trustProxy ?? false,
    serverFactory: (handler) =>
      tls === undefined ? createHttpServer(handler) : createHttpsServer(tls, handler),
  });

  registerSecurityHeaders(app);
  await app.register(rateLimit, {
    global: false,
    errorResponseBuilder: (_request, context) => ({
      statusCode: 429,
      error: 'rate_limited',
      retryAfterMs: context.ttl,
    }),
  });

  const registry = options.registry ?? new RoomRegistry({ now });
  registerRoomRoutes(app, { registry, rateLimits: options.rateLimits ?? DEFAULT_ROOM_RATE_LIMITS });
  let ingester: TrackIngester | null = null;
  const gateway = attachGateway(app, {
    registry,
    now,
    gateway: options.gateway,
    syncTest: (room) => {
      if (ingester === null) return Promise.resolve(null);
      return ingester.ingestSyncTest(room);
    },
  });
  if (options.tracks !== undefined) {
    const store = new TrackStore(options.tracks.dataDir);
    ingester = new TrackIngester({
      store,
      tools: options.tracks.tools,
      cacheDir: join(options.tracks.dataDir, 'cache'),
      announce: (room, track) => {
        gateway.announceTrack(room, track);
      },
    });
    registry.onClose((room) => {
      store.removeRoom(room.token);
    });
    // static plugin without a root: only for reply.sendFile(name, dir) on track files
    if (options.webDistDir === undefined || !existsSync(options.webDistDir)) {
      await app.register(fastifyStatic, { root: options.tracks.dataDir, serve: false });
    }
    await app.register(multipart);
    registerTrackRoutes(app, {
      registry,
      store,
      ingester,
      maxUploadBytes: options.tracks.maxUploadBytes,
    });
  }
  const sweeper = setInterval(() => registry.sweep(), options.sweepIntervalMs ?? 60_000);
  sweeper.unref();
  app.addHook('onClose', () => {
    clearInterval(sweeper);
    registry.closeAll();
  });

  app.get('/api/health', () => ({
    ok: true,
    protocolVersion: PROTOCOL_VERSION,
    serverNowMs: now(),
  }));

  const caPem = options.devCaCertPem;
  if (caPem !== undefined) {
    app.get('/api/dev/ca.crt', (_request, reply) =>
      reply
        .type('application/x-x509-ca-cert')
        .header('content-disposition', 'attachment; filename="fortissimo-dev-ca.crt"')
        .send(caPem),
    );
  }

  const webDistDir = options.webDistDir;
  const serveWeb = webDistDir !== undefined && existsSync(webDistDir);
  if (serveWeb) {
    await app.register(fastifyStatic, {
      root: webDistDir,
      index: ['index.html'],
      setHeaders: (reply, path) => {
        // Vite fingerprints everything under assets/; the HTML shell must always revalidate.
        const immutable = /[\\/]assets[\\/]/.test(path);
        void reply.header(
          'cache-control',
          immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
        );
      },
    });
  }

  app.setNotFoundHandler(async (request, reply) => {
    const path = request.url.split('?')[0] ?? '';
    const isAppRoute =
      serveWeb &&
      (request.method === 'GET' || request.method === 'HEAD') &&
      !path.startsWith('/api/') &&
      !path.startsWith('/ws') &&
      extname(path) === '';
    if (isAppRoute) {
      return reply.header('cache-control', 'no-cache').sendFile('index.html');
    }
    return reply.code(404).send({ error: 'not_found', path });
  });

  return app;
}
