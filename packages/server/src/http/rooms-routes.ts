import type { FastifyInstance } from 'fastify';
import type { RoomRegistry } from '../rooms/registry.ts';
import { normalizeCode, ROOM_CODE_LENGTH } from '../rooms/tokens.ts';

export interface RoomRateLimits {
  /** Code lookups per client per minute (keeps codes from being guessed, BRIEF §5). */
  readonly resolvePerMinute: number;
  readonly createPerMinute: number;
}

export const DEFAULT_ROOM_RATE_LIMITS: RoomRateLimits = {
  resolvePerMinute: 20,
  createPerMinute: 10,
};

/**
 * POST /api/rooms → a new room (the creator gets the host token, once).
 * GET /api/rooms/resolve?code= → the room token for a short code.
 * Requires @fastify/rate-limit to be registered (with `global: false`).
 */
export function registerRoomRoutes(
  app: FastifyInstance,
  options: { registry: RoomRegistry; rateLimits: RoomRateLimits },
): void {
  const { registry, rateLimits } = options;

  app.post(
    '/api/rooms',
    { config: { rateLimit: { max: rateLimits.createPerMinute, timeWindow: 60_000 } } },
    async (_request, reply) => {
      if (registry.size >= registry.maxRooms) {
        return reply.code(503).send({ error: 'room_limit' });
      }
      const { room, hostToken } = registry.create();
      return reply
        .code(201)
        .header('cache-control', 'no-store')
        .send({ roomToken: room.token, code: room.code, hostToken, joinPath: `/r/${room.token}` });
    },
  );

  app.get<{ Querystring: { code?: string } }>(
    '/api/rooms/resolve',
    { config: { rateLimit: { max: rateLimits.resolvePerMinute, timeWindow: 60_000 } } },
    async (request, reply) => {
      const code = normalizeCode(request.query.code ?? '');
      if (code.length !== ROOM_CODE_LENGTH) return reply.code(400).send({ error: 'invalid_code' });
      const room = registry.byCode(code);
      if (room === undefined) return reply.code(404).send({ error: 'room_not_found' });
      return reply.header('cache-control', 'no-store').send({ roomToken: room.token });
    },
  );
}
