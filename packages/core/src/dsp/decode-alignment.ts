import { alignByCorrelation } from './fft.ts';

/**
 * Decode-alignment check (BRIEF Phase 1, pitfall 6). The server sends a short excerpt cut from the
 * canonical PCM at a known offset. Each device decodes the track and the excerpt with the same
 * decoder and finds where the excerpt lands; the difference is the leading padding (or trim) this
 * decoder introduced. Playback then reads the decoded buffer at trackSec + decodeOffsetSec.
 */

/** Below this normalized correlation the excerpt isn't reliably found: refuse the track. */
export const MIN_ALIGNMENT_CONFIDENCE = 0.9;
/** Encoder delays are a few thousand samples at most; ±100 ms is generous. */
export const DEFAULT_ALIGNMENT_SEARCH_SEC = 0.1;

export interface DecodeAlignmentInput {
  /** One channel of the decoded track, at sampleRateHz. */
  readonly decoded: Float32Array;
  /** The same channel of the decoded excerpt, at the same rate. */
  readonly excerpt: Float32Array;
  readonly sampleRateHz: number;
  /** Where the excerpt starts in the canonical track. */
  readonly excerptOffsetSec: number;
  readonly searchRadiusSec?: number;
}

export interface DecodeAlignment {
  readonly ok: boolean;
  /** decodedPositionSec − canonicalPositionSec: > 0 means the decoder added leading padding. */
  readonly decodeOffsetSec: number;
  readonly confidence: number;
}

export function checkDecodeAlignment(input: DecodeAlignmentInput): DecodeAlignment {
  const { decoded, excerpt, sampleRateHz, excerptOffsetSec } = input;
  const radius = (input.searchRadiusSec ?? DEFAULT_ALIGNMENT_SEARCH_SEC) * sampleRateHz;
  const expected = excerptOffsetSec * sampleRateHz;
  const first = Math.max(0, Math.floor(expected - radius));
  if (excerpt.length === 0 || decoded.length < first + excerpt.length) {
    return { ok: false, decodeOffsetSec: 0, confidence: 0 };
  }
  const found = alignByCorrelation(decoded, excerpt, expected, radius);
  const confidence = Number.isFinite(found.confidence) ? found.confidence : 0;
  return {
    ok: confidence >= MIN_ALIGNMENT_CONFIDENCE,
    decodeOffsetSec: (found.offsetSamples - expected) / sampleRateHz,
    confidence,
  };
}
