import {
  chirp,
  clickTrack,
  encodeWav,
  logSweep,
  type PcmAudio,
  type WavEncodeFormat,
} from '@fortissimo/core';
import { createHash } from 'node:crypto';

/**
 * Generated test audio. Everything is synthesized from parameters, so the repo holds no audio
 * files (D-011) and every run produces byte-identical output.
 */
export interface FixtureDef {
  readonly name: string;
  readonly description: string;
  readonly sampleRateHz: number;
  readonly durationSec: number;
  readonly format: WavEncodeFormat;
  readonly params: Readonly<Record<string, unknown>>;
  readonly render: () => Float32Array;
}

export interface FixtureEntry {
  readonly name: string;
  readonly file: string;
  readonly description: string;
  readonly sampleRateHz: number;
  readonly channelCount: number;
  readonly durationSec: number;
  readonly format: WavEncodeFormat;
  readonly params: Readonly<Record<string, unknown>>;
  readonly bytes: number;
  readonly sha256: string;
}

const clicks = (
  name: string,
  sampleRateHz: number,
  durationSec: number,
  description: string,
): FixtureDef => {
  const params = { intervalSec: 0.5, clickDurationSec: 0.001, amplitude: 0.9 };
  return {
    name,
    description,
    sampleRateHz,
    durationSec,
    format: 'pcm16',
    params,
    render: () => clickTrack({ sampleRateHz, durationSec, ...params }),
  };
};

export const FIXTURES: readonly FixtureDef[] = [
  clicks('click-track-10s-48k', 48_000, 10, '1 ms clicks every 500 ms; short, for automated tests'),
  clicks(
    'click-track-10s-44k1',
    44_100,
    10,
    'as above at 44.1 kHz, for resampling and decode tests',
  ),
  clicks(
    'click-track-10min-48k',
    48_000,
    600,
    '1 ms clicks every 500 ms for the 10-minute manual sync test',
  ),
  {
    name: 'log-sweep-20-20k-10s-48k',
    description: 'exponential sine sweep 20 Hz–20 kHz with 50 ms fades, for speaker profiling',
    sampleRateHz: 48_000,
    durationSec: 10,
    format: 'pcm16',
    params: { startHz: 20, endHz: 20_000, amplitude: 0.7, fadeSec: 0.05 },
    render: () =>
      logSweep({
        sampleRateHz: 48_000,
        durationSec: 10,
        startHz: 20,
        endHz: 20_000,
        amplitude: 0.7,
        fadeSec: 0.05,
      }),
  },
  {
    name: 'chirp-1500-7000-60ms-48k',
    description: 'default calibration chirp: 60 ms log sweep 1.5–7 kHz, Tukey-windowed',
    sampleRateHz: 48_000,
    durationSec: 0.06,
    format: 'pcm16',
    params: { startHz: 1_500, endHz: 7_000, amplitude: 0.9, tukeyAlpha: 0.5 },
    render: () =>
      chirp({
        sampleRateHz: 48_000,
        durationSec: 0.06,
        startHz: 1_500,
        endHz: 7_000,
        amplitude: 0.9,
        tukeyAlpha: 0.5,
      }),
  },
];

export function renderFixture(def: FixtureDef): { bytes: Uint8Array; entry: FixtureEntry } {
  const audio: PcmAudio = { sampleRateHz: def.sampleRateHz, channels: [def.render()] };
  const bytes = encodeWav(audio, def.format);
  return {
    bytes,
    entry: {
      name: def.name,
      file: `${def.name}.wav`,
      description: def.description,
      sampleRateHz: def.sampleRateHz,
      channelCount: audio.channels.length,
      durationSec: def.durationSec,
      format: def.format,
      params: def.params,
      bytes: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex'),
    },
  };
}
