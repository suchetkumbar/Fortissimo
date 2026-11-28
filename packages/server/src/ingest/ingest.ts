import { decodeWav, encodeWav } from '@fortissimo/core';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Track ingest (ARCHITECTURE §6, D-014): any audio file → 48 kHz 16-bit stereo WAV, then FLAC encoded
 * from that WAV (so both decode to identical samples), a SHA-256 per file, the track id (SHA-256 of
 * the PCM) and a short excerpt for the decode-alignment check. ffmpeg/ffprobe are spawned directly.
 */

export interface ToolPaths {
  readonly ffmpeg: string;
  readonly ffprobe: string;
}

export function toolPaths(env: Readonly<Partial<Record<string, string>>>): ToolPaths {
  return {
    ffmpeg: env['FORTISSIMO_FFMPEG'] ?? 'ffmpeg',
    ffprobe: env['FORTISSIMO_FFPROBE'] ?? 'ffprobe',
  };
}

/** Bad input (not audio, unreadable), as opposed to a server fault. */
export class IngestError extends Error {}

export const SAMPLE_RATE_HZ = 48_000;
const CHANNELS = 2;
const EXCERPT_SEC = 0.5;
const STEP_TIMEOUT_MS = 180_000;

export interface StoredFile {
  readonly path: string;
  readonly sha256: string;
  readonly bytes: number;
}

export interface IngestedTrack {
  /** SHA-256 of the canonical PCM (the WAV's data chunk). */
  readonly trackId: string;
  readonly title: string;
  readonly durationSec: number;
  readonly files: { readonly wav: StoredFile; readonly flac: StoredFile };
  readonly excerpt: {
    readonly path: string;
    readonly offsetSec: number;
    readonly durationSec: number;
  };
  /** Where the PCM starts inside the WAV file. */
  readonly pcmByteOffset: number;
}

function run(
  command: string,
  args: readonly string[],
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString()));
    child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`${command} timed out after ${String(STEP_TIMEOUT_MS)} ms`));
    }, STEP_TIMEOUT_MS);
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve({ stdout, stderr });
      else
        reject(
          new IngestError(
            `${command} failed (${String(code)}): ${stderr.trim().split('\n').slice(-3).join(' ')}`,
          ),
        );
    });
  });
}

export interface ProbeResult {
  readonly durationSec: number;
  readonly title: string | null;
}

/** ffprobe: the file must contain an audio stream. */
export async function probe(tools: ToolPaths, input: string): Promise<ProbeResult> {
  let stdout: string;
  try {
    ({ stdout } = await run(tools.ffprobe, [
      '-v',
      'error',
      '-show_entries',
      'format=duration:format_tags=title:stream=codec_type',
      '-of',
      'json',
      input,
    ]));
  } catch (error) {
    if (error instanceof IngestError) throw new IngestError('not a readable media file');
    throw error;
  }
  const info = JSON.parse(stdout) as {
    streams?: { codec_type?: string }[];
    format?: { duration?: string; tags?: { title?: string } };
  };
  if (!(info.streams ?? []).some((s) => s.codec_type === 'audio'))
    throw new IngestError('the file has no audio');
  const durationSec = Number(info.format?.duration);
  if (!Number.isFinite(durationSec) || durationSec <= 0)
    throw new IngestError('the audio has no duration');
  const title = info.format?.tags?.title?.trim();
  return { durationSec, title: title === undefined || title === '' ? null : title.slice(0, 200) };
}

function storeFile(path: string): StoredFile {
  const bytes = readFileSync(path);
  return {
    path,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    bytes: statSync(path).size,
  };
}

/** Byte offset of the data chunk's payload in a WAV file. */
function dataOffset(wav: Uint8Array): number {
  const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
  for (let offset = 12; offset + 8 <= wav.length;) {
    const id = String.fromCharCode(...wav.subarray(offset, offset + 4));
    const size = view.getUint32(offset + 4, true);
    if (id === 'data') return offset + 8;
    offset += 8 + size + (size % 2);
  }
  throw new Error('WAV without a data chunk');
}

export async function ingestTrack(
  tools: ToolPaths,
  input: string,
  outDir: string,
  fallbackTitle: string,
): Promise<IngestedTrack> {
  const info = await probe(tools, input);
  mkdirSync(outDir, { recursive: true });
  const wavPath = join(outDir, 'track.wav');
  const flacPath = join(outDir, 'track.flac');
  const excerptPath = join(outDir, 'excerpt.wav');
  const common = ['-nostdin', '-v', 'error', '-y'];

  await run(tools.ffmpeg, [
    ...common,
    '-i',
    input,
    '-map',
    '0:a:0',
    '-vn',
    '-map_metadata',
    '-1',
    '-ac',
    String(CHANNELS),
    '-ar',
    String(SAMPLE_RATE_HZ),
    '-c:a',
    'pcm_s16le',
    '-fflags',
    '+bitexact',
    '-flags:a',
    '+bitexact',
    wavPath,
  ]);
  // From the WAV, not the original, so FLAC and WAV hold exactly the same samples.
  await run(tools.ffmpeg, [
    ...common,
    '-i',
    wavPath,
    '-c:a',
    'flac',
    '-compression_level',
    '5',
    '-fflags',
    '+bitexact',
    flacPath,
  ]);

  const wavBytes = readFileSync(wavPath);
  const pcmByteOffset = dataOffset(wavBytes);
  const trackId = createHash('sha256').update(wavBytes.subarray(pcmByteOffset)).digest('hex');

  const pcm = decodeWav(wavBytes);
  const frames = pcm.channels[0]?.length ?? 0;
  const durationSec = frames / SAMPLE_RATE_HZ;
  const excerptFrames = Math.min(Math.round(EXCERPT_SEC * SAMPLE_RATE_HZ), frames);
  const excerptStart = Math.max(
    0,
    Math.min(Math.round(Math.min(5, durationSec * 0.25) * SAMPLE_RATE_HZ), frames - excerptFrames),
  );
  writeFileSync(
    excerptPath,
    encodeWav({
      sampleRateHz: SAMPLE_RATE_HZ,
      channels: pcm.channels.map((c) => c.slice(excerptStart, excerptStart + excerptFrames)),
    }),
  );

  return {
    trackId,
    title: info.title ?? fallbackTitle.slice(0, 200),
    durationSec,
    files: { wav: storeFile(wavPath), flac: storeFile(flacPath) },
    excerpt: {
      path: excerptPath,
      offsetSec: excerptStart / SAMPLE_RATE_HZ,
      durationSec: excerptFrames / SAMPLE_RATE_HZ,
    },
    pcmByteOffset,
  };
}
