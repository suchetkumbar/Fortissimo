import { checkDecodeAlignment, type ServerMessage } from '@fortissimo/core';

type Prepare = Extract<ServerMessage, { type: 'prepare' }>;

export interface DecodedAudio {
  readonly sampleRateHz: number;
  readonly channels: readonly Float32Array[];
  /** The platform buffer to play (an AudioBuffer in the browser). */
  readonly buffer?: unknown;
}

/** Environment for preparing a track; the browser versions are in `browserPrepareDeps`. */
export interface PrepareDeps {
  readonly fetchBytes: (url: string) => Promise<ArrayBuffer>;
  readonly sha256Hex: (bytes: ArrayBuffer) => Promise<string>;
  /** Decodes at the playback rate (decodeAudioData resamples to the context's rate, pitfall 12). */
  readonly decode: (bytes: ArrayBuffer) => Promise<DecodedAudio>;
}

export type PreparedTrack =
  | {
      readonly ok: true;
      readonly trackId: string;
      readonly format: 'flac' | 'wav';
      readonly audio: DecodedAudio;
      readonly decodeOffsetSec: number;
      readonly confidence: number;
    }
  | { readonly ok: false; readonly trackId: string; readonly reason: string };

/**
 * Downloads a track (FLAC first, WAV if FLAC fails to download, verify or decode), checks its
 * SHA-256, decodes it, and measures where this decoder put the start (D-014, pitfall 6).
 */
export async function prepareTrack(message: Prepare, deps: PrepareDeps): Promise<PreparedTrack> {
  const trackId = message.trackId;
  let excerpt: DecodedAudio;
  try {
    excerpt = await deps.decode(await deps.fetchBytes(message.excerpt.url));
  } catch (error) {
    return { ok: false, trackId, reason: `excerpt: ${describe(error)}` };
  }

  const failures: string[] = [];
  for (const variant of message.variants) {
    try {
      const bytes = await deps.fetchBytes(variant.url);
      if (bytes.byteLength !== variant.bytes || (await deps.sha256Hex(bytes)) !== variant.sha256) {
        failures.push(`${variant.format}: hash mismatch`);
        continue;
      }
      const audio = await deps.decode(bytes);
      const decoded = audio.channels[0];
      const reference = excerpt.channels[0];
      if (
        decoded === undefined ||
        reference === undefined ||
        audio.sampleRateHz !== excerpt.sampleRateHz
      ) {
        failures.push(`${variant.format}: unexpected decode`);
        continue;
      }
      const alignment = checkDecodeAlignment({
        decoded,
        excerpt: reference,
        sampleRateHz: audio.sampleRateHz,
        excerptOffsetSec: message.excerpt.offsetSec,
      });
      if (!alignment.ok) {
        failures.push(`${variant.format}: alignment confidence ${alignment.confidence.toFixed(2)}`);
        continue;
      }
      return {
        ok: true,
        trackId,
        format: variant.format,
        audio,
        decodeOffsetSec: alignment.decodeOffsetSec,
        confidence: alignment.confidence,
      };
    } catch (error) {
      failures.push(`${variant.format}: ${describe(error)}`);
    }
  }
  return { ok: false, trackId, reason: failures.join('; ').slice(0, 200) || 'no variants' };
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Browser implementation: same-origin fetch, WebCrypto, and the page's AudioContext. */
export function browserPrepareDeps(context: BaseAudioContext): PrepareDeps {
  return {
    fetchBytes: async (url) => {
      const response = await fetch(url, { credentials: 'same-origin' });
      if (!response.ok) throw new Error(`HTTP ${String(response.status)}`);
      return response.arrayBuffer();
    },
    sha256Hex: async (bytes) =>
      Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), (b) =>
        b.toString(16).padStart(2, '0'),
      ).join(''),
    decode: async (bytes) => {
      // decodeAudioData detaches its input; pass a copy so the caller's bytes stay usable.
      const buffer = await context.decodeAudioData(bytes.slice(0));
      return {
        buffer,
        sampleRateHz: buffer.sampleRate,
        channels: Array.from({ length: buffer.numberOfChannels }, (_, c) =>
          buffer.getChannelData(c),
        ),
      };
    },
  };
}
