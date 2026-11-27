/**
 * Response headers for every page and resource, shared by the server and the Vite dev server.
 * COOP + COEP make pages cross-origin isolated (precise timers, SharedArrayBuffer for worklet ring
 * buffers); CORP lets our own resources load under COEP.
 */
export const SECURITY_HEADERS = {
  'cross-origin-opener-policy': 'same-origin',
  'cross-origin-embedder-policy': 'require-corp',
  'cross-origin-resource-policy': 'same-origin',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'permissions-policy': 'microphone=(self), screen-wake-lock=(self)',
} as const satisfies Readonly<Record<string, string>>;
