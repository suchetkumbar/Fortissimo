import { clickStartIndices, decodeWav } from '@fortissimo/core';
import { describe, expect, it } from 'vitest';
import { FIXTURES, renderFixture } from './catalog.ts';

const byName = (name: string) => {
  const def = FIXTURES.find((f) => f.name === name);
  if (def === undefined) throw new Error(`no fixture ${name}`);
  return def;
};

describe('fixture catalog', () => {
  it('has unique names that are safe file names', () => {
    const names = FIXTURES.map((f) => f.name);
    expect(new Set(names).size).toBe(names.length);
    for (const name of names) expect(name).toMatch(/^[a-z0-9.-]+$/);
  });

  it('includes the click tracks, sweep and chirp the brief asks for', () => {
    expect(FIXTURES.map((f) => f.name)).toEqual(
      expect.arrayContaining([
        'click-track-10s-48k',
        'click-track-10s-44k1',
        'click-track-10min-48k',
        'log-sweep-20-20k-10s-48k',
        'chirp-1500-7000-60ms-48k',
      ]),
    );
  });

  it('renders deterministic WAV bytes with a manifest entry', () => {
    const a = renderFixture(byName('click-track-10s-48k'));
    const b = renderFixture(byName('click-track-10s-48k'));
    expect(a.entry.sha256).toBe(b.entry.sha256);
    expect(a.entry.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(a.entry).toMatchObject({
      file: 'click-track-10s-48k.wav',
      sampleRateHz: 48_000,
      channelCount: 1,
      durationSec: 10,
      format: 'pcm16',
      bytes: a.bytes.length,
    });
  });

  it('decodes back to clicks every 500 ms, at 44.1 kHz too', () => {
    const { bytes } = renderFixture(byName('click-track-10s-44k1'));
    const decoded = decodeWav(bytes);
    const signal = decoded.channels[0] ?? new Float32Array();
    const starts = clickStartIndices({ sampleRateHz: 44_100, durationSec: 10 });
    expect(starts).toHaveLength(20);
    for (const start of starts) {
      expect(signal[start - 1] ?? 0).toBe(0);
      expect(Math.abs(signal[start + 22] ?? 0)).toBeGreaterThan(0.5);
    }
  });
});
