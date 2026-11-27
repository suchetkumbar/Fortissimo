import { performance } from 'node:perf_hooks';

/**
 * Authoritative server time in milliseconds (D-007): monotonic within the process, microsecond
 * resolution, and anchored near Unix time so a restart only jumps by the host's wall-clock error.
 */
export function serverNowMs(): number {
  return performance.timeOrigin + performance.now();
}
