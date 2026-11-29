import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_RECONNECT,
  isTerminalClose,
  reconnectDelayMs,
  STALE_CONNECTION_MS,
} from './reconnect.ts';

describe('isTerminalClose', () => {
  it('gives up when the room is gone, the token is wrong, the device was replaced or left', () => {
    for (const code of [1000, 4000, 4001, 4403, 4404, 4409, 4429]) {
      expect(isTerminalClose(code)).toBe(true);
    }
  });

  it('retries network failures, server restarts and unknown codes', () => {
    for (const code of [1001, 1005, 1006, 1011, 1012, 1013, 4500]) {
      expect(isTerminalClose(code)).toBe(false);
    }
  });
});

describe('reconnectDelayMs', () => {
  it('backs off exponentially from the base, with jitter scaling it to 50–100 %', () => {
    expect(reconnectDelayMs(0, 1)).toBe(DEFAULT_RECONNECT.baseMs);
    expect(reconnectDelayMs(1, 1)).toBe(2 * DEFAULT_RECONNECT.baseMs);
    expect(reconnectDelayMs(2, 0)).toBe(2 * DEFAULT_RECONNECT.baseMs);
    expect(reconnectDelayMs(3, 0.5)).toBe(6 * DEFAULT_RECONNECT.baseMs);
  });

  it('is capped, and never negative or NaN for any attempt and jitter', () => {
    fc.assert(
      fc.property(fc.nat(10_000), fc.double({ min: 0, max: 1, noNaN: true }), (attempt, jitter) => {
        const delay = reconnectDelayMs(attempt, jitter);
        expect(delay).toBeGreaterThanOrEqual(DEFAULT_RECONNECT.baseMs / 2);
        expect(delay).toBeLessThanOrEqual(DEFAULT_RECONNECT.maxMs);
        expect(Number.isFinite(delay)).toBe(true);
      }),
    );
  });

  it('clamps out-of-range jitter and negative attempts', () => {
    expect(reconnectDelayMs(-3, 5)).toBe(DEFAULT_RECONNECT.baseMs);
    expect(reconnectDelayMs(0, -1)).toBe(DEFAULT_RECONNECT.baseMs / 2);
    expect(reconnectDelayMs(0, Number.NaN)).toBe(DEFAULT_RECONNECT.baseMs / 2);
  });

  it('declares a connection stale well after a few missed pongs at the steady cadence', () => {
    expect(STALE_CONNECTION_MS).toBeGreaterThanOrEqual(3 * 500);
  });
});
