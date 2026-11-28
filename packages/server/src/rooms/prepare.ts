import { PROTOCOL_VERSION, type ServerMessage } from '@fortissimo/core';
import type { Room, RoomTrack } from './room.ts';

/** The `prepare` message for a track: where to download it and its alignment excerpt (D-014). */
export function prepareMessage(
  room: Room,
  track: RoomTrack,
): Extract<ServerMessage, { type: 'prepare' }> {
  const base = `/api/rooms/${room.token}/tracks/${track.trackId}`;
  return {
    v: PROTOCOL_VERSION,
    type: 'prepare',
    trackId: track.trackId,
    durationSec: track.durationSec,
    variants: [
      {
        format: 'flac',
        url: `${base}/track.flac`,
        sha256: track.files.flac.sha256,
        bytes: track.files.flac.bytes,
      },
      {
        format: 'wav',
        url: `${base}/track.wav`,
        sha256: track.files.wav.sha256,
        bytes: track.files.wav.bytes,
      },
    ],
    excerpt: {
      url: `${base}/excerpt.wav`,
      offsetSec: track.excerpt.offsetSec,
      durationSec: track.excerpt.durationSec,
    },
  };
}
