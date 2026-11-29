import { clamp } from '../math/clamp.ts';

/**
 * When a client's connection drops: whether to try again and how long to wait. Pure, so both
 * clients (web and Android) share it through golden vectors.
 */
export interface ReconnectConfig {
  /** First retry delay at full jitter. */
  readonly baseMs: number;
  /** Ceiling for any delay. */
  readonly maxMs: number;
}

export const DEFAULT_RECONNECT: ReconnectConfig = { baseMs: 500, maxMs: 10_000 };

/**
 * No message from the server for this long while connected means the socket is dead, even if
 * the browser or OS has not noticed (Wi-Fi handover, NAT timeout): close it and reconnect.
 * Pings run at ~2/s in steady state, so this is several missed pongs.
 */
export const STALE_CONNECTION_MS = 5_000;

/**
 * Close codes after which retrying cannot help: 1000 left on purpose, 4000 replaced by a newer
 * connection of the same device, 4001 room closed, 4403 wrong host token, 4404 no such room,
 * 4409 room full, 4429 dropped for flooding.
 */
const TERMINAL_CLOSE_CODES: ReadonlySet<number> = new Set([
  1000, 4000, 4001, 4403, 4404, 4409, 4429,
]);

export function isTerminalClose(code: number): boolean {
  return TERMINAL_CLOSE_CODES.has(code);
}

/**
 * Delay before reconnect attempt `attempt` (0 = the first retry): exponential from `baseMs`,
 * capped at `maxMs`, scaled by `0.5 + 0.5 · jitter01` so a room of devices that lost the same
 * Wi-Fi does not reconnect in lockstep.
 */
export function reconnectDelayMs(
  attempt: number,
  jitter01: number,
  config: ReconnectConfig = DEFAULT_RECONNECT,
): number {
  const n = clamp(Math.floor(Number.isFinite(attempt) ? attempt : 0), 0, 30);
  const jitter = Number.isNaN(jitter01) ? 0 : clamp(jitter01, 0, 1);
  const full = Math.min(config.maxMs, config.baseMs * 2 ** n);
  return full * (0.5 + 0.5 * jitter);
}
