import type { FastifyInstance } from 'fastify';
import { createWriteStream } from 'node:fs';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { ingestTrack, IngestError, type ToolPaths } from '../ingest/ingest.ts';
import type { TrackStore } from '../ingest/track-store.ts';
import type { RoomRegistry } from '../rooms/registry.ts';
import type { Room, RoomTrack } from '../rooms/room.ts';

export interface TrackRoutesOptions {
  readonly registry: RoomRegistry;
  readonly store: TrackStore;
  readonly tools: ToolPaths;
  readonly maxUploadBytes: number;
  /** Tells everyone in the room about a new track (the gateway). */
  readonly announce: (room: Room, track: RoomTrack) => void;
}

const FILES: Readonly<Record<string, string>> = {
  'track.flac': 'audio/flac',
  'track.wav': 'audio/wav',
  'excerpt.wav': 'audio/wav',
};

/** One transcode at a time: ffmpeg is CPU-heavy and parties are small. */
function serialQueue() {
  let tail: Promise<unknown> = Promise.resolve();
  return <T>(task: () => Promise<T>): Promise<T> => {
    const result = tail.then(task, task);
    tail = result.catch(() => undefined);
    return result;
  };
}

/**
 * POST /api/rooms/:roomToken/tracks (host only, `Authorization: Bearer <hostToken>`, multipart `file`)
 * GET  /api/rooms/:roomToken/tracks/:trackId/{track.flac,track.wav,excerpt.wav} (Range supported)
 * Requires @fastify/multipart and @fastify/static (for reply.sendFile).
 */
export function registerTrackRoutes(app: FastifyInstance, options: TrackRoutesOptions): void {
  const { registry, store, tools } = options;
  const enqueue = serialQueue();

  app.post<{ Params: { roomToken: string } }>(
    '/api/rooms/:roomToken/tracks',
    async (request, reply) => {
      const room = registry.byToken(request.params.roomToken);
      if (room === undefined) return reply.code(404).send({ error: 'room_not_found' });
      const auth = request.headers.authorization ?? '';
      if (!auth.startsWith('Bearer ') || !room.isHostToken(auth.slice('Bearer '.length))) {
        return reply.code(403).send({ error: 'not_host' });
      }
      if (!request.isMultipart())
        return reply.code(415).send({ error: 'expected multipart/form-data' });

      const file = await request.file({ limits: { fileSize: options.maxUploadBytes, files: 1 } });
      if (file === undefined) return reply.code(400).send({ error: 'missing file' });

      const work = store.workDir();
      try {
        const upload = join(work, 'upload');
        await pipeline(file.file, createWriteStream(upload));
        if (file.file.truncated) return await reply.code(413).send({ error: 'file too large' });

        const fallbackTitle = file.filename.replace(/\.[^.]+$/, '').trim() || 'Untitled';
        const outDir = join(work, 'out');
        const ingested = await enqueue(() => ingestTrack(tools, upload, outDir, fallbackTitle));
        const existing = room.track(ingested.trackId);
        if (existing !== undefined) {
          return await reply.code(200).send({
            trackId: existing.trackId,
            title: existing.title,
            durationSec: existing.durationSec,
          });
        }
        if (room.closed) return await reply.code(404).send({ error: 'room_not_found' });

        const track: RoomTrack = {
          trackId: ingested.trackId,
          title: ingested.title,
          durationSec: ingested.durationSec,
          dir: store.adopt(outDir, room.token, ingested.trackId),
          files: {
            wav: { sha256: ingested.files.wav.sha256, bytes: ingested.files.wav.bytes },
            flac: { sha256: ingested.files.flac.sha256, bytes: ingested.files.flac.bytes },
          },
          excerpt: {
            offsetSec: ingested.excerpt.offsetSec,
            durationSec: ingested.excerpt.durationSec,
          },
        };
        if (!room.addTrack(track)) return await reply.code(409).send({ error: 'queue_full' });
        options.announce(room, track);
        return await reply
          .code(201)
          .send({ trackId: track.trackId, title: track.title, durationSec: track.durationSec });
      } catch (error) {
        if (error instanceof IngestError)
          return await reply.code(415).send({ error: 'not_audio', message: error.message });
        throw error;
      } finally {
        store.discard(work);
      }
    },
  );

  app.get<{ Params: { roomToken: string; trackId: string; name: string } }>(
    '/api/rooms/:roomToken/tracks/:trackId/:name',
    async (request, reply) => {
      const { roomToken, trackId, name } = request.params;
      const track = registry.byToken(roomToken)?.track(trackId);
      const type = FILES[name];
      if (track === undefined || type === undefined)
        return reply.code(404).send({ error: 'not_found' });
      return reply
        .type(type)
        .header('cache-control', 'public, max-age=31536000, immutable')
        .sendFile(name, track.dir, { contentType: false });
    },
  );
}
