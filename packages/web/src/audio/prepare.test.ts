import { createRng, PROTOCOL_VERSION, type ServerMessage } from '@fortissimo/core';
import { describe, expect, it } from 'vitest';
import { prepareTrack, type DecodedAudio, type PrepareDeps } from './prepare.ts';

const RATE = 48_000;
const TRACK = 'a'.repeat(64);

function music(seconds: number): Float32Array {
  const rng = createRng(11);
  let a = 0;
  return Float32Array.from({ length: seconds * RATE }, () => (a = 0.95 * a + rng.normal(0, 0.1)));
}

const canonical = music(2);
const EXCERPT_OFFSET_SEC = 0.5;
const excerpt = canonical.slice(EXCERPT_OFFSET_SEC * RATE, (EXCERPT_OFFSET_SEC + 0.25) * RATE);

const message: Extract<ServerMessage, { type: 'prepare' }> = {
  v: PROTOCOL_VERSION,
  type: 'prepare',
  trackId: TRACK,
  durationSec: 2,
  variants: [
    { format: 'flac', url: '/api/t/track.flac', sha256: 'f'.repeat(64), bytes: 4 },
    { format: 'wav', url: '/api/t/track.wav', sha256: 'e'.repeat(64), bytes: 5 },
  ],
  excerpt: { url: '/api/t/excerpt.wav', offsetSec: EXCERPT_OFFSET_SEC, durationSec: 0.25 },
};

const padded = (padding: number): DecodedAudio => {
  const out = new Float32Array(canonical.length + padding);
  out.set(canonical, padding);
  return { sampleRateHz: RATE, channels: [out, out] };
};

/** Files are tiny byte strings; "decoding" looks the name up in a table. */
function fakeDeps(
  decoded: Record<string, DecodedAudio | Error>,
  hashes: Record<string, string> = {},
) {
  const fetched: string[] = [];
  const files: Record<string, string> = {
    '/api/t/track.flac': 'flac',
    '/api/t/track.wav': 'wav..',
    '/api/t/excerpt.wav': 'exc',
  };
  const deps: PrepareDeps = {
    fetchBytes: (url) => {
      fetched.push(url);
      const text = files[url];
      if (text === undefined) return Promise.reject(new Error('HTTP 404'));
      return Promise.resolve(new TextEncoder().encode(text).buffer);
    },
    sha256Hex: (bytes) => {
      const name = new TextDecoder().decode(bytes);
      return Promise.resolve(hashes[name] ?? (name === 'flac' ? 'f'.repeat(64) : 'e'.repeat(64)));
    },
    decode: (bytes) => {
      const result = decoded[new TextDecoder().decode(bytes)];
      if (result === undefined || result instanceof Error)
        return Promise.reject(result ?? new Error('?'));
      return Promise.resolve(result);
    },
  };
  return { deps, fetched };
}

const excerptAudio: DecodedAudio = { sampleRateHz: RATE, channels: [excerpt, excerpt] };

describe('prepareTrack', () => {
  it('prefers FLAC and reports the decoder offset', async () => {
    const { deps, fetched } = fakeDeps({ flac: padded(1105), exc: excerptAudio });
    const result = await prepareTrack(message, deps);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.format).toBe('flac');
    expect(Math.abs(result.decodeOffsetSec * RATE - 1105)).toBeLessThan(0.05);
    expect(fetched).toEqual(['/api/t/excerpt.wav', '/api/t/track.flac']);
  });

  it('falls back to WAV when FLAC does not decode', async () => {
    const { deps } = fakeDeps({
      flac: new Error('EncodingError'),
      'wav..': padded(0),
      exc: excerptAudio,
    });
    const result = await prepareTrack(message, deps);
    expect(result).toMatchObject({ ok: true, format: 'wav' });
  });

  it('refuses a file whose hash does not match', async () => {
    const { deps } = fakeDeps(
      { flac: padded(0), 'wav..': padded(0), exc: excerptAudio },
      { flac: '0'.repeat(64), 'wav..': '1'.repeat(64) },
    );
    const result = await prepareTrack(message, deps);
    expect(result).toMatchObject({ ok: false, reason: 'flac: hash mismatch; wav: hash mismatch' });
  });

  it('fails when the excerpt cannot be found in the decoded audio', async () => {
    const other: DecodedAudio = { sampleRateHz: RATE, channels: [music(2).reverse()] };
    const { deps } = fakeDeps({ flac: other, 'wav..': other, exc: excerptAudio });
    const result = await prepareTrack(message, deps);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toMatch(/^flac: alignment confidence 0\.\d\d; wav: alignment confidence/);
  });

  it('fails when the excerpt cannot be fetched', async () => {
    const { deps } = fakeDeps({});
    const result = await prepareTrack(
      { ...message, excerpt: { ...message.excerpt, url: '/api/t/missing.wav' } },
      deps,
    );
    expect(result).toMatchObject({ ok: false, reason: 'excerpt: HTTP 404' });
  });
});
