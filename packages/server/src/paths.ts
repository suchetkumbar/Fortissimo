import { resolve } from 'node:path';

/** Repository root, derived from this file's location (packages/server/src). */
export const REPO_ROOT = resolve(import.meta.dirname, '../../..');

/** Default directory for development TLS material (gitignored). */
export const DEFAULT_CERT_DIR = resolve(REPO_ROOT, '.certs');

/** Default directory for uploads and transcodes (gitignored, wiped at startup). */
export const DEFAULT_DATA_DIR = resolve(REPO_ROOT, '.data');

/** Default location of the production web build served by the server. */
export const DEFAULT_WEB_DIST_DIR = resolve(REPO_ROOT, 'packages/web/dist');

export const certFiles = (certDir: string) => ({
  caCert: resolve(certDir, 'ca.crt'),
  caKey: resolve(certDir, 'ca.key'),
  cert: resolve(certDir, 'dev.crt'),
  key: resolve(certDir, 'dev.key'),
});
