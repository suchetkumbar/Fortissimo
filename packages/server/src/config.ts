import { toolPaths, type ToolPaths } from './ingest/ingest.ts';
import { DEFAULT_CERT_DIR, DEFAULT_DATA_DIR, DEFAULT_WEB_DIST_DIR } from './paths.ts';

const LOG_LEVELS = ['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];

export interface ServerConfig {
  /** Interface to listen on; 0.0.0.0 so phones on the LAN can connect. */
  readonly host: string;
  readonly port: number;
  readonly logLevel: LogLevel;
  /** Directory holding dev.crt/dev.key (see `pnpm cert`). */
  readonly certDir: string;
  /** Production web build to serve; skipped if it doesn't exist. */
  readonly webDistDir: string;
  /**
   * Trust X-Forwarded-For from a reverse proxy or tunnel (e.g. cloudflared), so rate limits apply per
   * real client. Only enable it behind such a proxy: otherwise clients could pick their own address.
   */
  readonly trustProxy: boolean;
  /** Uploads and transcodes; emptied at every start (rooms live only in memory). */
  readonly dataDir: string;
  readonly maxUploadBytes: number;
  /** ffmpeg/ffprobe executables (FORTISSIMO_FFMPEG, FORTISSIMO_FFPROBE; default: on PATH). */
  readonly tools: ToolPaths;
}

type Env = Readonly<Partial<Record<string, string>>>;

export function loadConfig(env: Env): ServerConfig {
  return {
    host: env['FORTISSIMO_HOST'] ?? '0.0.0.0',
    port: parsePort(env['FORTISSIMO_PORT']),
    logLevel: parseLogLevel(env['FORTISSIMO_LOG_LEVEL']),
    certDir: env['FORTISSIMO_CERT_DIR'] ?? DEFAULT_CERT_DIR,
    webDistDir: env['FORTISSIMO_WEB_DIST_DIR'] ?? DEFAULT_WEB_DIST_DIR,
    trustProxy: ['1', 'true'].includes(env['FORTISSIMO_TRUST_PROXY'] ?? ''),
    dataDir: env['FORTISSIMO_DATA_DIR'] ?? DEFAULT_DATA_DIR,
    maxUploadBytes: parseUploadMb(env['FORTISSIMO_MAX_UPLOAD_MB']) * 1024 * 1024,
    tools: toolPaths(env),
  };
}

function parseUploadMb(raw: string | undefined): number {
  if (raw === undefined) return 300;
  const mb = Number(raw);
  if (raw.trim() === '' || !Number.isInteger(mb) || mb < 1 || mb > 4096) {
    throw new Error(
      `FORTISSIMO_MAX_UPLOAD_MB must be an integer in 1..4096, got ${JSON.stringify(raw)}`,
    );
  }
  return mb;
}

function parsePort(raw: string | undefined): number {
  if (raw === undefined) return 8443;
  const port = Number(raw);
  if (raw.trim() === '' || !Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error(`FORTISSIMO_PORT must be an integer in 1..65535, got ${JSON.stringify(raw)}`);
  }
  return port;
}

function parseLogLevel(raw: string | undefined): LogLevel {
  if (raw === undefined) return 'info';
  const level = LOG_LEVELS.find((candidate) => candidate === raw);
  if (level === undefined) {
    throw new Error(`FORTISSIMO_LOG_LEVEL must be one of ${LOG_LEVELS.join(', ')}, got ${raw}`);
  }
  return level;
}
