import {
  analyzeClickRecording,
  decodeWav,
  type ClickAnalysis,
  type DecodedWav,
} from '@fortissimo/core';

/** Mixes every channel into one. */
export function toMono(wav: DecodedWav): Float32Array {
  const channels = wav.channels;
  const first = channels[0];
  if (first === undefined) return new Float32Array(0);
  if (channels.length === 1) return first;
  const out = new Float32Array(first.length);
  for (const channel of channels) {
    for (let i = 0; i < out.length; i += 1)
      out[i] = (out[i] ?? 0) + (channel[i] ?? 0) / channels.length;
  }
  return out;
}

const ms = (v: number | null) => (v === null ? '—' : `${v.toFixed(2)} ms`);

/** The human-readable report `pnpm analyze:clicks` prints. */
export function formatClickReport(name: string, result: ClickAnalysis): string {
  const both = result.beats.filter((b) => b.clicks === 2).length;
  const merged = result.beats.length - both;
  const lines = [
    `Click analysis: ${name}`,
    `Beats found: ${String(result.beats.length)} of ${String(result.expectedBeats)} expected ` +
      `(${String(both)} with two clicks, ${String(merged)} too close to separate)`,
    '',
    'Minute   beats   median gap   largest gap',
  ];
  for (const m of result.minutes) {
    const minute = String(Math.round(m.startSec / 60) + 1).padStart(6);
    lines.push(
      `${minute}   ${String(m.beats).padStart(5)}   ${ms(m.medianOffsetMs).padStart(10)}   ${ms(m.maxOffsetMs).padStart(11)}`,
    );
  }
  lines.push(
    '',
    `Gap over the last minute: ${ms(result.finalOffsetMs)} (limit ${String(result.passMs)} ms)`,
    result.pass
      ? 'PASS: the two phones stayed within the limit.'
      : result.finalOffsetMs === null
        ? 'FAIL: no clicks found. Is this a recording of the sync test?'
        : 'FAIL: the phones were further apart than the limit (or too few clicks were found).',
  );
  return `${lines.join('\n')}\n`;
}

export interface AnalyzeIo {
  readonly readFile: (path: string) => Uint8Array;
  /** Converts any audio file to a 48 kHz mono WAV; returns its path. */
  readonly convert: (path: string) => string;
  readonly write: (text: string) => void;
}

/** `pnpm analyze:clicks <recording> [--json]`; returns the exit code (0 pass, 1 fail, 2 usage). */
export function runAnalyzeClicks(args: readonly string[], io: AnalyzeIo): number {
  const json = args.includes('--json');
  const files = args.filter((a) => !a.startsWith('--'));
  const input = files[0];
  if (input === undefined || files.length > 1) {
    io.write('Usage: pnpm analyze:clicks <recording.wav|.m4a|...> [--json]\n');
    return 2;
  }
  const wavPath = /\.wav$/i.test(input) ? input : io.convert(input);
  const wav = decodeWav(io.readFile(wavPath));
  const result = analyzeClickRecording(toMono(wav), wav.sampleRateHz);
  io.write(json ? `${JSON.stringify(result, null, 1)}\n` : formatClickReport(input, result));
  return result.pass ? 0 : 1;
}
