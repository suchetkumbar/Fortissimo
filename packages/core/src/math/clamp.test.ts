import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { clamp } from './clamp.ts';

describe('clamp', () => {
  it('returns the value when it is inside the range', () => {
    expect(clamp(0.5, 0, 1)).toBe(0.5);
  });

  it('returns the bound when the value is outside the range', () => {
    expect(clamp(-3, -1, 1)).toBe(-1);
    expect(clamp(7, -1, 1)).toBe(1);
  });

  it('rejects an inverted or NaN range', () => {
    expect(() => clamp(0, 1, -1)).toThrow(RangeError);
    expect(() => clamp(0, Number.NaN, 1)).toThrow(RangeError);
  });

  it('propagates NaN values instead of hiding them', () => {
    expect(clamp(Number.NaN, 0, 1)).toBeNaN();
  });

  it('always lands in [min, max] and is idempotent', () => {
    fc.assert(
      fc.property(
        fc.double({ noNaN: true }),
        fc.double({ noNaN: true }),
        fc.double({ noNaN: true }),
        (value, a, b) => {
          const min = Math.min(a, b);
          const max = Math.max(a, b);
          const once = clamp(value, min, max);
          expect(once).toBeGreaterThanOrEqual(min);
          expect(once).toBeLessThanOrEqual(max);
          expect(clamp(once, min, max)).toBe(once);
        },
      ),
    );
  });
});
