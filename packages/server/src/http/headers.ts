import { SECURITY_HEADERS } from '@fortissimo/core';
import type { FastifyInstance } from 'fastify';

/** Adds the shared security and cross-origin isolation headers to every response, errors included. */
export function registerSecurityHeaders(app: FastifyInstance): void {
  app.addHook('onSend', async (_request, reply, payload) => {
    void reply.headers(SECURITY_HEADERS);
    return payload;
  });
}
