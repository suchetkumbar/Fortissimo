import { clickTrack, encodeWav } from '@fortissimo/core';
import { describe, expect, it } from 'vitest';
import { runAnalyzeClicks } from './clicks.ts';

const FS = 48_000;

/** Two phones' click tracks, the second late by `gapMs`, as one stereo recording. */
function recording(gapMs: number, durationSec = 70): Uint8Array {
  const a = clickTrack({ sampleRateHz: FS, durationSec, firstClickSec: 0.2, amplitude: 0.4 });
  const b = clickTrack({
    sampleRateHz: FS,
    durationSec,
    firstClickSec: 0.2 + gapMs / 1000,
    amplitude: 0.35,
  });
  const mix = a.map((v, i) => v + (b[i] ?? 0));
  return encodeWav({ sampleRateHz: FS, channels: [mix, mix] });
}

function run(args: string[], files: Record<string, Uint8Array>) {
  let out = '';
  const converted: string[] = [];
  const code = runAnalyzeClicks(args, {
    readFile: (path) => {
      const f = files[path];
      if (f === undefined) throw new Error(`no ${path}`);
      return f;
    },
    convert: (path) => {
      converted.push(path);
      return `${path}.wav`;
    },
    write: (text) => {
      out += text;
    },
  });
  return { code, out, converted };
}

describe('pnpm analyze:clicks', () => {
  it('prints minutes, the final gap and a verdict, and exits 0 on a pass', () => {
    const { code, out } = run(['take1.wav'], { 'take1.wav': recording(1.5) });
    expect(code).toBe(0);
    expect(out).toContain(
      'Beats found: 140 of 140 expected (140 with two clicks, 0 too close to separate)',
    );
    expect(out).toMatch(/Gap over the last minute: 1\.(4|5)\d ms \(limit 5 ms\)/);
    expect(out).toContain('PASS');
  });

  it('exits 1 when the phones were too far apart', () => {
    const { code, out } = run(['take2.wav'], { 'take2.wav': recording(8, 20) });
    expect(code).toBe(1);
    expect(out).toContain('FAIL: the phones were further apart');
  });

  it('converts other formats first and can print JSON', () => {
    const { code, out, converted } = run(['take3.m4a', '--json'], {
      'take3.m4a.wav': recording(0, 10),
    });
    expect(converted).toEqual(['take3.m4a']);
    expect(code).toBe(0);
    expect(JSON.parse(out)).toMatchObject({ pass: true, finalOffsetMs: 0 });
  });

  it('explains its usage', () => {
    expect(run([], {}).code).toBe(2);
    expect(run(['a.wav', 'b.wav'], {}).out).toContain('Usage');
  });
});
