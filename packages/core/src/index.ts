/** Version of the WebSocket protocol; every message carries it as `v` (ARCHITECTURE §5). */
export const PROTOCOL_VERSION = 1 as const;

export { SECURITY_HEADERS } from './http/security-headers.ts';
export { clamp } from './math/clamp.ts';
export { createRng, type Rng } from './rng/rng.ts';
export {
  mean,
  median,
  medianAbsoluteDeviation,
  quantile,
  rms,
  stddev,
  summarize,
  type Summary,
} from './stats/stats.ts';
export {
  decodeWav,
  encodeWav,
  type DecodedWav,
  type PcmAudio,
  type WavEncodeFormat,
  type WavFormat,
} from './audio/wav.ts';
export {
  chirp,
  clickStartIndices,
  clickTrack,
  logSweep,
  logSweepFrequencyHz,
  type ChirpParams,
  type ClickTrackParams,
  type LogSweepParams,
} from './dsp/signals.ts';
export { tukeyWindow } from './dsp/windows.ts';
