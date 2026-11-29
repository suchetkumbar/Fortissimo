import { z } from 'zod';

/**
 * WebSocket protocol v1 (ARCHITECTURE §5). Every message is a JSON object with `v` and `type`;
 * every field name carries its unit. Objects are strict: unknown fields are rejected.
 */
export const PROTOCOL_VERSION = 1 as const;

/** Largest accepted frame, in UTF-16 code units (uploads go over HTTP). */
export const MAX_FRAME_CHARS = 64 * 1024;

const v = z.literal(PROTOCOL_VERSION);
const id = z.string().regex(/^[A-Za-z0-9_-]{8,64}$/, 'expected an 8–64 character base64url id');
const token = z.string().regex(/^[A-Za-z0-9_-]{16,128}$/, 'expected a base64url token');
const sha256 = z.string().regex(/^[0-9a-f]{64}$/, 'expected a lowercase hex SHA-256');
const trackId = sha256;
const seq = z.number().int().nonnegative();
const nonNegative = z.number().nonnegative();
/** Display names: 1–40 characters, no control characters. */
const displayName = z
  .string()
  .min(1)
  .max(40)
  .regex(/^[^\p{Cc}]+$/u, 'control characters are not allowed');
/** URLs from the server must be same-origin API paths, never absolute URLs. */
const apiPath = z
  .string()
  .max(512)
  .regex(/^\/api\/[A-Za-z0-9._~/-]*$/, 'expected a same-origin /api/ path');

export const audioStateSchema = z.enum(['suspended', 'running', 'closed', 'interrupted']);
export const presentSourceSchema = z.enum(['outputTimestamp', 'pairedSamples', 'none']);
export const roleSchema = z.enum(['host', 'guest']);

export const capabilitiesSchema = z.strictObject({
  audioWorklet: z.boolean(),
  wakeLock: z.boolean(),
  getOutputTimestamp: z.boolean(),
  outputLatency: z.boolean(),
  crossOriginIsolated: z.boolean(),
  /** Known once the AudioContext exists. */
  sampleRateHz: z.number().int().min(8_000).max(384_000).nullable(),
  userAgent: z.string().max(512),
});

// ── Client → server ────────────────────────────────────────────────────────────

const hostActionSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('play'),
    trackId: trackId.optional(),
    positionSec: nonNegative.optional(),
  }),
  z.strictObject({ kind: z.literal('pause') }),
  z.strictObject({ kind: z.literal('seek'), positionSec: nonNegative }),
  z.strictObject({ kind: z.literal('skip') }),
  z.strictObject({
    kind: z.literal('setDeviceParams'),
    deviceId: id,
    gain: z.number().min(0).max(2).optional(),
    muted: z.boolean().optional(),
    correctionMs: z.number().min(-2_000).max(2_000).optional(),
  }),
  z.strictObject({ kind: z.literal('queueAdd'), trackId }),
  z.strictObject({ kind: z.literal('queueRemove'), trackId }),
  z.strictObject({
    kind: z.literal('queueMove'),
    trackId,
    toIndex: z.number().int().nonnegative(),
  }),
  z.strictObject({ kind: z.literal('syncTest'), on: z.boolean() }),
  z.strictObject({ kind: z.literal('closeRoom') }),
]);

export const clientMessageSchema = z.discriminatedUnion('type', [
  z.strictObject({
    v,
    type: z.literal('join'),
    roomToken: token,
    deviceName: displayName,
    capabilities: capabilitiesSchema,
    hostToken: token.optional(),
    resume: z.strictObject({ deviceId: id, resumeSecret: token }).optional(),
  }),
  z.strictObject({ v, type: z.literal('ping'), seq, t1PerfMs: z.number() }),
  z.strictObject({ v, type: z.literal('ready'), trackId, decodeOffsetSec: z.number() }),
  z.strictObject({ v, type: z.literal('prepareFailed'), trackId, reason: z.string().max(200) }),
  z.strictObject({
    v,
    type: z.literal('deviceReport'),
    offsetMs: z.number(),
    offsetUncertaintyMs: nonNegative,
    rttMs: nonNegative,
    driftPpm: z.number(),
    presentSource: presentSourceSchema,
    outputLatencyMs: nonNegative.nullable(),
    positionErrorMs: z.number().nullable(),
    audioState: audioStateSchema,
    visible: z.boolean(),
  }),
  z.strictObject({ v, type: z.literal('updateDevice'), deviceName: displayName }),
  z.strictObject({ v, type: z.literal('hostAction'), action: hostActionSchema }),
]);

// ── Server → client ────────────────────────────────────────────────────────────

export const deviceHealthSchema = z.strictObject({
  offsetUncertaintyMs: nonNegative,
  rttMs: nonNegative,
  driftPpm: z.number(),
  positionErrorMs: z.number().nullable(),
  audioState: audioStateSchema,
  visible: z.boolean(),
  lastReportAgeMs: nonNegative,
});

/** What the host set for a device (volume, mute, acoustic correction). */
export const deviceParamsSchema = z.strictObject({
  gain: z.number().min(0).max(2),
  muted: z.boolean(),
  correctionMs: z.number().min(-2_000).max(2_000),
});

export const roomSnapshotSchema = z.strictObject({
  code: z.string().regex(/^[A-Z0-9]{4,8}$/),
  hostDeviceId: id.nullable(),
  devices: z
    .array(
      z.strictObject({
        deviceId: id,
        name: displayName,
        role: roleSchema,
        connected: z.boolean(),
        /** Tracks this device has prepared and can play (decode alignment passed). */
        readyTrackIds: z.array(trackId).max(200),
        /** Present in the host's view only. */
        health: deviceHealthSchema.nullable(),
        /** Present in the host's view only. */
        params: deviceParamsSchema.nullable(),
      }),
    )
    .max(64),
  queue: z
    .array(z.strictObject({ trackId, title: z.string().max(200), durationSec: nonNegative }))
    .max(200),
});

/** ARCHITECTURE §4.7: each epoch is self-contained, so late joiners need only the latest. */
export const timelineEpochSchema = z.discriminatedUnion('state', [
  z.strictObject({
    state: z.literal('playing'),
    epochId: seq,
    trackId,
    anchorServerMs: z.number(),
    anchorPositionSec: nonNegative,
  }),
  z.strictObject({
    state: z.literal('paused'),
    epochId: seq,
    trackId,
    atServerMs: z.number(),
    positionSec: nonNegative,
  }),
]);

export const errorCodeSchema = z.enum([
  'bad_json',
  'too_large',
  'unsupported_version',
  'unknown_type',
  'invalid_message',
  'not_joined',
  'not_host',
  'room_not_found',
  'room_full',
  /** Valid, but not available yet in this build (e.g. playback before its milestone). */
  'unsupported',
  'rate_limited',
  'internal',
]);

export const serverMessageSchema = z.discriminatedUnion('type', [
  z.strictObject({
    v,
    type: z.literal('welcome'),
    deviceId: id,
    resumeSecret: token,
    role: roleSchema,
    room: roomSnapshotSchema,
    timeline: timelineEpochSchema.nullable(),
    serverNowMs: z.number(),
  }),
  z.strictObject({
    v,
    type: z.literal('pong'),
    seq,
    t1PerfMs: z.number(),
    t2ServerMs: z.number(),
    t3ServerMs: z.number(),
  }),
  z.strictObject({ v, type: z.literal('roomState'), room: roomSnapshotSchema }),
  z.strictObject({
    v,
    type: z.literal('prepare'),
    trackId,
    durationSec: nonNegative,
    variants: z
      .array(
        z.strictObject({
          format: z.enum(['flac', 'wav']),
          url: apiPath,
          sha256,
          bytes: z.number().int().positive(),
        }),
      )
      .min(1)
      .max(4),
    excerpt: z.strictObject({
      url: apiPath,
      offsetSec: nonNegative,
      durationSec: z.number().positive(),
    }),
  }),
  z.strictObject({ v, type: z.literal('timeline'), epoch: timelineEpochSchema }),
  z.strictObject({
    v,
    type: z.literal('setDeviceParams'),
    gain: z.number().min(0).max(2),
    muted: z.boolean(),
    correctionMs: z.number().min(-2_000).max(2_000),
  }),
  z.strictObject({
    v,
    type: z.literal('error'),
    code: errorCodeSchema,
    message: z.string().max(500),
    refType: z.string().max(40).nullable(),
  }),
]);

export type ClientMessage = z.infer<typeof clientMessageSchema>;
export type ServerMessage = z.infer<typeof serverMessageSchema>;
export type HostAction = z.infer<typeof hostActionSchema>;
export type Capabilities = z.infer<typeof capabilitiesSchema>;
export type RoomSnapshot = z.infer<typeof roomSnapshotSchema>;
export type DeviceHealth = z.infer<typeof deviceHealthSchema>;
export type DeviceParamsView = z.infer<typeof deviceParamsSchema>;
export type TimelineEpoch = z.infer<typeof timelineEpochSchema>;
export type ErrorCode = z.infer<typeof errorCodeSchema>;

export type ParseResult<T> =
  | { readonly ok: true; readonly message: T }
  | {
      readonly ok: false;
      readonly code: ErrorCode;
      readonly message: string;
      /** The message's `type`, when it could be read; echoed in error replies. */
      readonly refType: string | null;
    };

const CLIENT_TYPES: ReadonlySet<string> = new Set(
  clientMessageSchema.options.map((o) => o.shape.type.value),
);
const SERVER_TYPES: ReadonlySet<string> = new Set(
  serverMessageSchema.options.map((o) => o.shape.type.value),
);

function parseWith<T>(
  raw: string,
  schema: z.ZodType<T>,
  knownTypes: ReadonlySet<string>,
): ParseResult<T> {
  if (raw.length > MAX_FRAME_CHARS) {
    return {
      ok: false,
      code: 'too_large',
      message: `frame exceeds ${String(MAX_FRAME_CHARS)} characters`,
      refType: null,
    };
  }
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return { ok: false, code: 'bad_json', message: 'frame is not valid JSON', refType: null };
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return {
      ok: false,
      code: 'invalid_message',
      message: 'message must be a JSON object',
      refType: null,
    };
  }
  const record = value as Record<string, unknown>;
  const type = record['type'];
  const refType = typeof type === 'string' ? type.slice(0, 40) : null;
  if (typeof record['v'] === 'number' && record['v'] !== PROTOCOL_VERSION) {
    return {
      ok: false,
      code: 'unsupported_version',
      message: `protocol v${String(record['v'])} is not supported`,
      refType,
    };
  }
  if (typeof type !== 'string' || !knownTypes.has(type)) {
    return {
      ok: false,
      code: 'unknown_type',
      message: `unknown message type ${JSON.stringify(type)}`,
      refType,
    };
  }
  const result = schema.safeParse(value);
  if (!result.success) {
    const issue = result.error.issues[0];
    const where =
      issue === undefined || issue.path.length === 0 ? '(message)' : issue.path.join('.');
    return {
      ok: false,
      code: 'invalid_message',
      message: `${type}: ${where}: ${issue?.message ?? 'invalid'}`,
      refType,
    };
  }
  return { ok: true, message: result.data };
}

/** Validates a frame received by the server. */
export function parseClientMessage(raw: string): ParseResult<ClientMessage> {
  return parseWith(raw, clientMessageSchema, CLIENT_TYPES);
}

/** Validates a frame received by a client. */
export function parseServerMessage(raw: string): ParseResult<ServerMessage> {
  return parseWith(raw, serverMessageSchema, SERVER_TYPES);
}
