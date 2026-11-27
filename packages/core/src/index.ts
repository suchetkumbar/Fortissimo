/** Version of the WebSocket protocol; every message carries it as `v` (ARCHITECTURE §5). */
export const PROTOCOL_VERSION = 1 as const;

export { clamp } from './math/clamp.ts';
