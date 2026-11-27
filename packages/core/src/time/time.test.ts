import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  applyMap,
  audioSec,
  composeMaps,
  identityMap,
  invertMap,
  linearMap,
  msToSec,
  perfMs,
  secToMs,
  serverMs,
  type AudioSec,
  type PerfMs,
  type ServerMs,
} from './time.ts';

/** Distance between adjacent float64 values near x. */
const ulp = (x: number) =>
  x === 0 ? Number.MIN_VALUE : 2 ** (Math.floor(Math.log2(Math.abs(x))) - 52);

// Realistic magnitudes: server time ~1.8e12 ms (Unix ms), performance time up to days, drift ±500 ppm.
const serverRef = fc.double({ min: 1.6e12, max: 2.1e12, noNaN: true });
const perfRef = fc.double({ min: 0, max: 1e9, noNaN: true });
const rate = fc.double({ min: 1 - 500e-6, max: 1 + 500e-6, noNaN: true });
const perfInput = fc.double({ min: 0, max: 1e9, noNaN: true });

describe('LinearMap', () => {
  it('maps the reference point exactly and scales by the rate', () => {
    const map = linearMap<PerfMs, ServerMs>(perfMs(1_000), serverMs(1.8e12), 1 + 100e-6);
    expect(applyMap(map, perfMs(1_000))).toBe(1.8e12);
    // near 1.8e12 one float64 step is ~0.24 µs, so expect agreement to that resolution
    expect(Math.abs(applyMap(map, perfMs(2_000)) - 1.8e12 - 1_000.1)).toBeLessThanOrEqual(
      ulp(1.8e12),
    );
  });

  it('round-trips through its inverse (performance ↔ server time)', () => {
    fc.assert(
      fc.property(perfRef, serverRef, rate, perfInput, (inRef, outRef, r, x) => {
        const map = linearMap<PerfMs, ServerMs>(perfMs(inRef), serverMs(outRef), r);
        const y = applyMap(map, perfMs(x));
        const back = applyMap(invertMap(map), y);
        const scale = Math.max(Math.abs(x), Math.abs(y), Math.abs(inRef), Math.abs(outRef));
        expect(Math.abs(back - x)).toBeLessThanOrEqual(8 * ulp(scale));
        expect(Math.abs(back - x)).toBeLessThan(1e-3); // < 1 µs
      }),
    );
  });

  it('round-trips server → performance → server', () => {
    fc.assert(
      fc.property(
        perfRef,
        serverRef,
        rate,
        fc.double({ min: -1e9, max: 1e9, noNaN: true }),
        (inRef, outRef, r, dt) => {
          const map = linearMap<PerfMs, ServerMs>(perfMs(inRef), serverMs(outRef), r);
          const s = serverMs(outRef + dt);
          const back = applyMap(map, applyMap(invertMap(map), s));
          expect(Math.abs(back - s)).toBeLessThan(1e-3);
        },
      ),
    );
  });

  it('composes performance → server → audio consistently with applying both maps', () => {
    fc.assert(
      fc.property(perfRef, serverRef, rate, rate, perfInput, (inRef, outRef, r1, r2, x) => {
        const toServer = linearMap<PerfMs, ServerMs>(perfMs(inRef), serverMs(outRef), r1);
        // seconds of audio per ms of server time
        const toAudio = linearMap<ServerMs, AudioSec>(serverMs(outRef), audioSec(12.5), r2 / 1000);
        const direct = applyMap(toAudio, applyMap(toServer, perfMs(x)));
        const composed = applyMap(composeMaps(toServer, toAudio), perfMs(x));
        // The direct route rounds at the intermediate server time (~1.8e12 ms); the composed map
        // skips that step, so they may differ by a few of those roundings scaled into seconds.
        const intermediate = applyMap(toServer, perfMs(x));
        const tolerance = 4 * ulp(intermediate) * (r2 / 1000) + 4 * ulp(direct);
        expect(Math.abs(composed - direct)).toBeLessThanOrEqual(tolerance);
        // and the composed map round-trips
        const back = applyMap(invertMap(composeMaps(toServer, toAudio)), composed);
        expect(Math.abs(back - x)).toBeLessThan(1e-3);
      }),
    );
  });

  it('inverts twice to the original map', () => {
    const map = linearMap<PerfMs, ServerMs>(perfMs(5), serverMs(1.8e12), 1.00002);
    const twice = invertMap(invertMap(map));
    expect(twice.inRef).toBe(map.inRef);
    expect(twice.outRef).toBe(map.outRef);
    expect(twice.rate).toBeCloseTo(map.rate, 15);
  });

  it('has an identity map', () => {
    fc.assert(
      fc.property(perfInput, (x) => {
        expect(applyMap(identityMap<PerfMs>(), perfMs(x))).toBe(x);
      }),
    );
  });

  it('rejects zero, negative or non-finite rates', () => {
    for (const bad of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => linearMap<PerfMs, ServerMs>(perfMs(0), serverMs(0), bad)).toThrow(RangeError);
    }
  });
});

describe('unit conversions', () => {
  it('round-trips seconds and milliseconds', () => {
    fc.assert(
      fc.property(fc.double({ min: -1e9, max: 1e9, noNaN: true }), (sec) => {
        // ×1000 then ÷1000 rounds twice: allow a couple of float steps at this magnitude
        expect(Math.abs(msToSec(secToMs(sec)) - sec)).toBeLessThanOrEqual(2 * ulp(sec));
      }),
    );
    expect(secToMs(1.5)).toBe(1_500);
    expect(msToSec(250)).toBe(0.25);
  });
});
