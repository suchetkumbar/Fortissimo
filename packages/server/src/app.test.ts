import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PROTOCOL_VERSION } from '@fortissimo/core';
import { buildApp } from './app.ts';
import type { FastifyInstance } from 'fastify';

const ISOLATION_HEADERS = {
  'cross-origin-opener-policy': 'same-origin',
  'cross-origin-embedder-policy': 'require-corp',
  'cross-origin-resource-policy': 'same-origin',
};

describe('buildApp', () => {
  let webDir: string;
  let app: FastifyInstance;

  beforeAll(async () => {
    webDir = mkdtempSync(join(tmpdir(), 'fortissimo-web-'));
    writeFileSync(join(webDir, 'index.html'), '<!doctype html><title>Fortissimo</title>');
    mkdirSync(join(webDir, 'assets'));
    writeFileSync(join(webDir, 'assets', 'app-abc123.js'), 'console.log(1)');
    app = await buildApp({ logger: false, webDistDir: webDir, now: () => 1_234.5 });
  });

  afterAll(async () => {
    await app.close();
    rmSync(webDir, { recursive: true, force: true });
  });

  it('serves health with protocol version and server time', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/health' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      ok: true,
      protocolVersion: PROTOCOL_VERSION,
      serverNowMs: 1_234.5,
    });
  });

  it.each(['/api/health', '/', '/assets/app-abc123.js', '/r/some-room-token', '/api/nope'])(
    'sends cross-origin isolation headers on %s',
    async (url) => {
      const res = await app.inject({ method: 'GET', url });
      expect(res.headers).toMatchObject(ISOLATION_HEADERS);
      expect(res.headers['x-content-type-options']).toBe('nosniff');
    },
  );

  it('serves static assets from the web build', async () => {
    const res = await app.inject({ method: 'GET', url: '/assets/app-abc123.js' });
    expect(res.statusCode).toBe(200);
    expect(res.body).toBe('console.log(1)');
  });

  it('caches fingerprinted assets forever and revalidates the HTML shell', async () => {
    const asset = await app.inject({ method: 'GET', url: '/assets/app-abc123.js' });
    expect(asset.headers['cache-control']).toBe('public, max-age=31536000, immutable');
    const shell = await app.inject({ method: 'GET', url: '/' });
    expect(shell.headers['cache-control']).toBe('no-cache');
    const route = await app.inject({ method: 'GET', url: '/r/some-room-token' });
    expect(route.headers['cache-control']).toBe('no-cache');
  });

  it('does not serve the app shell for missing files', async () => {
    const res = await app.inject({ method: 'GET', url: '/assets/missing.js' });
    expect(res.statusCode).toBe(404);
  });

  it('falls back to index.html for client-side routes', async () => {
    const res = await app.inject({ method: 'GET', url: '/r/some-room-token' });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toMatch(/text\/html/);
    expect(res.body).toContain('<title>Fortissimo</title>');
  });

  it('answers unknown API routes with a JSON 404, not the app shell', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/nope' });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toMatchObject({ error: 'not_found' });
  });

  it('does not offer a CA certificate unless one is configured', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/dev/ca.crt' });
    expect(res.statusCode).toBe(404);
  });

  it('offers the public dev CA certificate for installing on phones', async () => {
    const pem = '-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----\n';
    const withCa = await buildApp({ logger: false, devCaCertPem: pem });
    const res = await withCa.inject({ method: 'GET', url: '/api/dev/ca.crt' });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('application/x-x509-ca-cert');
    expect(res.headers['content-disposition']).toBe('attachment; filename="fortissimo-dev-ca.crt"');
    expect(res.body).toBe(pem);
    await withCa.close();
  });

  it('works without a web build (API only)', async () => {
    const apiOnly = await buildApp({ logger: false, webDistDir: join(webDir, 'missing') });
    const res = await apiOnly.inject({ method: 'GET', url: '/' });
    expect(res.statusCode).toBe(404);
    expect(res.headers).toMatchObject(ISOLATION_HEADERS);
    await apiOnly.close();
  });
});
