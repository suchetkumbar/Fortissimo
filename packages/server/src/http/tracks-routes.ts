import type { FastifyInstance } from 'fastify';
import { createWriteStream } from 'node:fs';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { IngestError } from '../ingest/ingest.ts';
import type { TrackIngester } from '../ingest/track-ingester.ts';
import type { TrackStore } from '../ingest/track-store.ts';
import type { RoomRegistry } from '../rooms/registry.ts';

export interface TrackRoutesOptions {
  readonly registry: RoomRegistry;
  readonly store: TrackStore;
  readonly ingester: TrackIngester;
  readonly maxUploadBytes: number;
}

const FILES: Readonly<Record<string, string>> = {
  'track.flac': 'audio/flac',
  'track.wav': 'audio/wav',
  'excerpt.wav': 'audio/wav',
};

/**
 * POST /api/rooms/:roomToken/tracks (host only, `Authorization: Bearer <hostToken>`, multipart `file`)
 * GET  /api/rooms/:roomToken/tracks/:trackId/{track.flac,track.wav,excerpt.wav} (Range supported)
 * Requires @fastify/multipart and @fastify/static (for reply.sendFile).
 */
export function registerTrackRoutes(app: FastifyInstance, options: TrackRoutesOptions): void {
  const { registry, store, ingester } = options;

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
        const outcome = await ingester.ingestFile(room, upload, fallbackTitle);
        switch (outcome.kind) {
          case 'room_closed':
            return await reply.code(404).send({ error: 'room_not_found' });
          case 'queue_full':
            return await reply.code(409).send({ error: 'queue_full' });
          case 'exists':
          case 'added': {
            const { track } = outcome;
            return await reply
              .code(outcome.kind === 'added' ? 201 : 200)
              .send({ trackId: track.trackId, title: track.title, durationSec: track.durationSec });
          }
        }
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
