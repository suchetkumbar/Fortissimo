import { clickTrack, encodeWav } from '@fortissimo/core';
import { existsSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Room, RoomTrack } from '../rooms/room.ts';
import { ingestTrack, type ToolPaths } from './ingest.ts';
import type { TrackStore } from './track-store.ts';

export type IngestOutcome =
  | { readonly kind: 'added'; readonly track: RoomTrack }
  /** The same audio is already in the room's queue. */
  | { readonly kind: 'exists'; readonly track: RoomTrack }
  | { readonly kind: 'room_closed' }
  | { readonly kind: 'queue_full' };

/** The sync-test click track (BRIEF Phase 1): 1 ms clicks every 500 ms for 10 minutes. */
export const SYNC_TEST = {
  title: 'Sync test (clicks)',
  sampleRateHz: 48_000,
  durationSec: 600,
  intervalSec: 0.5,
  clickDurationSec: 0.001,
  amplitude: 0.9,
} as const;

/**
 * Turns an audio file into a track in a room's queue: transcode (one at a time: ffmpeg is
 * CPU-heavy and parties are small), move into the room's folder, tell everyone.
 */
export class TrackIngester {
  readonly #store: TrackStore;
  readonly #tools: ToolPaths;
  readonly #announce: (room: Room, track: RoomTrack) => void;
  readonly #cacheDir: string;
  #tail: Promise<unknown> = Promise.resolve();
  /** The click track's id once known (the same audio, so the same id, in every room). */
  #syncTestTrackId: string | null = null;

  constructor(options: {
    store: TrackStore;
    tools: ToolPaths;
    /** Survives restarts (unlike rooms): holds generated sources such as the click track. */
    cacheDir: string;
    announce: (room: Room, track: RoomTrack) => void;
  }) {
    this.#store = options.store;
    this.#tools = options.tools;
    this.#announce = options.announce;
    this.#cacheDir = options.cacheDir;
  }

  /** Ingests `inputPath` into `room`. Throws IngestError for files that are not audio. */
  async ingestFile(room: Room, inputPath: string, fallbackTitle: string): Promise<IngestOutcome> {
    const work = this.#store.workDir();
    try {
      const outDir = join(work, 'out');
      const ingested = await this.#serial(() =>
        ingestTrack(this.#tools, inputPath, outDir, fallbackTitle),
      );
      const existing = room.track(ingested.trackId);
      if (existing !== undefined) return { kind: 'exists', track: existing };
      if (room.closed) return { kind: 'room_closed' };
      const track: RoomTrack = {
        trackId: ingested.trackId,
        title: ingested.title,
        durationSec: ingested.durationSec,
        dir: this.#store.adopt(outDir, room.token, ingested.trackId),
        files: {
          wav: { sha256: ingested.files.wav.sha256, bytes: ingested.files.wav.bytes },
          flac: { sha256: ingested.files.flac.sha256, bytes: ingested.files.flac.bytes },
        },
        excerpt: {
          offsetSec: ingested.excerpt.offsetSec,
          durationSec: ingested.excerpt.durationSec,
        },
      };
      if (!room.addTrack(track)) return { kind: 'queue_full' };
      this.#announce(room, track);
      return { kind: 'added', track };
    } finally {
      this.#store.discard(work);
    }
  }

  /** Adds the click track to `room` (generated once per server and cached). */
  async ingestSyncTest(room: Room): Promise<IngestOutcome> {
    const known = this.#syncTestTrackId === null ? undefined : room.track(this.#syncTestTrackId);
    if (known !== undefined) return { kind: 'exists', track: known };
    const outcome = await this.ingestFile(room, this.#clickTrackFile(), SYNC_TEST.title);
    if (outcome.kind === 'added' || outcome.kind === 'exists') {
      this.#syncTestTrackId = outcome.track.trackId;
    }
    return outcome;
  }

  #clickTrackFile(): string {
    const name = `clicks-${String(SYNC_TEST.durationSec)}s-${String(SYNC_TEST.sampleRateHz)}.wav`;
    const path = join(this.#cacheDir, name);
    if (existsSync(path)) return path;
    mkdirSync(this.#cacheDir, { recursive: true });
    const samples = clickTrack(SYNC_TEST);
    const temp = `${path}.partial`;
    writeFileSync(temp, encodeWav({ sampleRateHz: SYNC_TEST.sampleRateHz, channels: [samples] }));
    renameSync(temp, path);
    return path;
  }

  #serial<T>(task: () => Promise<T>): Promise<T> {
    const result = this.#tail.then(task, task);
    this.#tail = result.catch(() => undefined);
    return result;
  }
}
