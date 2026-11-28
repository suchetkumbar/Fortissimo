import { decodeWav } from '@fortissimo/core';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ingestTrack, IngestError, probe, toolPaths } from './ingest.ts';

const tools = toolPaths(process.env);
const available = spawnSync(tools.ffprobe, ['-version']).status === 0;
if (!available) {
  // CI installs ffmpeg; locally: winget install Gyan.FFmpeg (README).
  console.warn(`ffmpeg not found (${tools.ffmpeg}); skipping ingest tests`);
}

describe.skipIf(!available)('ingest (needs ffmpeg)', () => {
  let dir: string;
  let mp3: string;
  let monoWav: string;

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'fortissimo-ingest-'));
    mp3 = join(dir, 'tone.mp3');
    monoWav = join(dir, 'mono-44k1.wav');
    const make = (args: string[]) => {
      const r = spawnSync(tools.ffmpeg, ['-nostdin', '-v', 'error', '-y', ...args]);
      if (r.status !== 0) throw new Error(r.stderr.toString());
    };
    make([
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:duration=3',
      '-metadata',
      'title=Test Tone',
      '-c:a',
      'libmp3lame',
      mp3,
    ]);
    make([
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=1000:sample_rate=44100:duration=2',
      '-ac',
      '1',
      monoWav,
    ]);
    writeFileSync(join(dir, 'notes.txt'), 'this is not audio');
  });

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('probes audio and refuses files without an audio stream', async () => {
    const info = await probe(tools, mp3);
    expect(info.durationSec).toBeGreaterThan(2.9);
    expect(info.title).toBe('Test Tone');
    await expect(probe(tools, join(dir, 'notes.txt'))).rejects.toBeInstanceOf(IngestError);
  });

  it('produces 48 kHz 16-bit stereo WAV and a FLAC that decodes to the same samples', async () => {
    const out = join(dir, 'out-mp3');
    const track = await ingestTrack(tools, mp3, out, 'fallback name');
    expect(track.title).toBe('Test Tone');
    expect(track.durationSec).toBeGreaterThan(2.9);
    expect(track.durationSec).toBeLessThan(3.2);

    const wav = decodeWav(readFileSync(track.files.wav.path));
    expect(wav.sampleRateHz).toBe(48_000);
    expect(wav.channels).toHaveLength(2);
    expect(wav.format).toBe('pcm16');

    const decoded = spawnSync(tools.ffmpeg, [
      '-nostdin',
      '-v',
      'error',
      '-i',
      track.files.flac.path,
      '-f',
      's16le',
      '-',
    ]);
    expect(decoded.status).toBe(0);
    const pcmFromWav = readFileSync(track.files.wav.path).subarray(track.pcmByteOffset);
    expect(Buffer.compare(decoded.stdout, pcmFromWav)).toBe(0);
    expect(track.trackId).toBe(createHash('sha256').update(pcmFromWav).digest('hex'));
    expect(track.files.flac.bytes).toBeLessThan(track.files.wav.bytes);
  });

  it('hashes deterministically: the same audio gives the same ids', async () => {
    const a = await ingestTrack(tools, mp3, join(dir, 'a'), 'x');
    const b = await ingestTrack(tools, mp3, join(dir, 'b'), 'x');
    expect(a.trackId).toBe(b.trackId);
    expect(a.files.wav.sha256).toBe(b.files.wav.sha256);
    expect(a.files.flac.sha256).toBe(b.files.flac.sha256);
    expect(a.trackId).toMatch(/^[0-9a-f]{64}$/);
  });

  it('upmixes mono and resamples 44.1 kHz, falling back to the file name for the title', async () => {
    const track = await ingestTrack(tools, monoWav, join(dir, 'mono'), 'mono-44k1');
    const wav = decodeWav(readFileSync(track.files.wav.path));
    expect(wav.sampleRateHz).toBe(48_000);
    expect(wav.channels).toHaveLength(2);
    expect(track.title).toBe('mono-44k1');
    expect(Math.abs(track.durationSec - 2)).toBeLessThan(0.01);
  });

  it('cuts the alignment excerpt from the same PCM, at the stated offset', async () => {
    const track = await ingestTrack(tools, mp3, join(dir, 'excerpt'), 'x');
    const full = decodeWav(readFileSync(track.files.wav.path));
    const excerpt = decodeWav(readFileSync(track.excerpt.path));
    const start = Math.round(track.excerpt.offsetSec * 48_000);
    expect(excerpt.channels[0]?.length).toBe(Math.round(track.excerpt.durationSec * 48_000));
    expect(Array.from(excerpt.channels[0]?.subarray(0, 100) ?? [])).toEqual(
      Array.from(full.channels[0]?.subarray(start, start + 100) ?? []),
    );
  });

  it('rejects non-audio input', async () => {
    await expect(
      ingestTrack(tools, join(dir, 'notes.txt'), join(dir, 'bad'), 'x'),
    ).rejects.toBeInstanceOf(IngestError);
  });
});
