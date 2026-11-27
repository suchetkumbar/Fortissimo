import fastifyStatic from '@fastify/static';
import { PROTOCOL_VERSION } from '@fortissimo/core';
import fastify, { type FastifyInstance } from 'fastify';
import { existsSync } from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { extname } from 'node:path';
import { serverNowMs } from './clock.ts';
import type { LogLevel } from './config.ts';
import { registerSecurityHeaders } from './http/headers.ts';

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
}

/** Builds the HTTP app without listening, so tests can use `inject`. */
export async function buildApp(options: AppOptions): Promise<FastifyInstance> {
  const now = options.now ?? serverNowMs;
  const tls = options.https;
  const app = fastify({
    logger: options.logger,
    serverFactory: (handler) =>
      tls === undefined ? createHttpServer(handler) : createHttpsServer(tls, handler),
  });

  registerSecurityHeaders(app);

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
