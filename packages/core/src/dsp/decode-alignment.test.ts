import { describe, expect, it } from 'vitest';
import { createRng } from '../rng/rng.ts';
import { checkDecodeAlignment, MIN_ALIGNMENT_CONFIDENCE } from './decode-alignment.ts';

const RATE = 48_000;

/** Two seconds of band-limited noise-ish music stand-in. */
function track(seed: number, seconds = 2): Float32Array {
  const rng = createRng(seed);
  const out = new Float32Array(seconds * RATE);
  let a = 0;
  let b = 0;
  for (let i = 0; i < out.length; i += 1) {
    a = 0.97 * a + rng.normal(0, 0.1);
    b = 0.6 * b + 0.4 * a;
    out[i] = b;
  }
  return out;
}

function withLeadingPadding(signal: Float32Array, padding: number): Float32Array {
  const out = new Float32Array(signal.length + padding);
  out.set(signal, padding);
  return out;
}

const EXCERPT_OFFSET_SEC = 0.5;
const excerptOf = (signal: Float32Array) =>
  signal.slice(EXCERPT_OFFSET_SEC * RATE, EXCERPT_OFFSET_SEC * RATE + 0.25 * RATE);

describe('checkDecodeAlignment', () => {
  it('reports zero offset when the decoder kept the start', () => {
    const t = track(1);
    const result = checkDecodeAlignment({
      decoded: t,
      excerpt: excerptOf(t),
      sampleRateHz: RATE,
      excerptOffsetSec: EXCERPT_OFFSET_SEC,
    });
    expect(result.ok).toBe(true);
    expect(Math.abs(result.decodeOffsetSec)).toBeLessThan(1e-6);
    expect(result.confidence).toBeGreaterThan(0.999);
  });

  it('measures leading padding added by a decoder (e.g. MP3/AAC encoder delay)', () => {
    const t = track(2);
    for (const padding of [576, 1105, 2112]) {
      const result = checkDecodeAlignment({
        decoded: withLeadingPadding(t, padding),
        excerpt: excerptOf(t),
        sampleRateHz: RATE,
        excerptOffsetSec: EXCERPT_OFFSET_SEC,
      });
      expect(result.ok).toBe(true);
      expect(Math.abs(result.decodeOffsetSec - padding / RATE)).toBeLessThan(0.05 / RATE);
    }
  });

  it('measures trimmed starts as negative offsets', () => {
    const t = track(3);
    const result = checkDecodeAlignment({
      decoded: t.slice(300),
      excerpt: excerptOf(t),
      sampleRateHz: RATE,
      excerptOffsetSec: EXCERPT_OFFSET_SEC,
    });
    expect(result.ok).toBe(true);
    expect(Math.abs(result.decodeOffsetSec * RATE + 300)).toBeLessThan(0.05);
  });

  it('fails when the excerpt is not where it should be', () => {
    const result = checkDecodeAlignment({
      decoded: track(4),
      excerpt: excerptOf(track(5)),
      sampleRateHz: RATE,
      excerptOffsetSec: EXCERPT_OFFSET_SEC,
    });
    expect(result.ok).toBe(false);
    expect(result.confidence).toBeLessThan(MIN_ALIGNMENT_CONFIDENCE);
  });

  it('fails cleanly when the decoded audio is too short or silent', () => {
    const excerpt = excerptOf(track(6));
    const short = checkDecodeAlignment({
      decoded: new Float32Array(1_000),
      excerpt,
      sampleRateHz: RATE,
      excerptOffsetSec: EXCERPT_OFFSET_SEC,
    });
    expect(short).toMatchObject({ ok: false, confidence: 0 });
    const silent = checkDecodeAlignment({
      decoded: new Float32Array(2 * RATE),
      excerpt,
      sampleRateHz: RATE,
      excerptOffsetSec: EXCERPT_OFFSET_SEC,
    });
    expect(silent).toMatchObject({ ok: false, confidence: 0 });
  });
});
