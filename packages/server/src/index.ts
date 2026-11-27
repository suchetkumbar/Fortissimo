import { PROTOCOL_VERSION } from '@fortissimo/core';

/** Protocol version this server speaks. The HTTP and WebSocket layers arrive in M2 and M5. */
export const SERVER_PROTOCOL_VERSION: typeof PROTOCOL_VERSION = PROTOCOL_VERSION;
