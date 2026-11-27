import { SECURITY_HEADERS } from '@fortissimo/core';
import react from '@vitejs/plugin-react';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { env } from 'node:process';
import { defineConfig, type ProxyOptions } from 'vite';

const certDir = env['FORTISSIMO_CERT_DIR'] ?? resolve(import.meta.dirname, '../../.certs');
const certPath = resolve(certDir, 'dev.crt');
const keyPath = resolve(certDir, 'dev.key');
if (!existsSync(certPath) || !existsSync(keyPath)) {
  throw new Error(`No dev certificate in ${certDir}. Run \`pnpm cert\` first.`);
}
const https = { cert: readFileSync(certPath), key: readFileSync(keyPath) };

const apiPort = env['FORTISSIMO_PORT'] ?? '8443';
// The API server listens on loopback with our dev certificate; skipping verification here only
// affects this local hop, never what browsers see.
const proxy: Record<string, ProxyOptions> = {
  '/api': { target: `https://localhost:${apiPort}`, secure: false },
  '/ws': { target: `wss://localhost:${apiPort}`, ws: true, secure: false },
};

export default defineConfig({
  plugins: [react()],
  server: {
    host: true,
    port: 5173,
    strictPort: true,
    https,
    headers: SECURITY_HEADERS,
    proxy,
    // Cloudflare quick tunnels for testing on phones (README, "Testing on phones").
    allowedHosts: ['.trycloudflare.com'],
  },
  preview: {
    host: true,
    port: 4173,
    strictPort: true,
    https,
    headers: SECURITY_HEADERS,
    proxy,
  },
});
