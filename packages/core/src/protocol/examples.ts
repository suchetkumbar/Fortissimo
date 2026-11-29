/**
 * Protocol examples shared by the TS tests and the golden vectors the Kotlin port replays (D-026).
 * Change them here, then run `pnpm vectors`.
 */
import { MAX_FRAME_CHARS, type ClientMessage, type ServerMessage } from './protocol.ts';

export const TRACK_EXAMPLE = 'a'.repeat(64);
export const DEVICE_EXAMPLE = 'dev_abcdefgh';
export const ROOM_TOKEN_EXAMPLE = 'rt_0123456789abcdefghijk';
const TRACK = TRACK_EXAMPLE;
const DEVICE = DEVICE_EXAMPLE;
const ROOM_TOKEN = ROOM_TOKEN_EXAMPLE;

/** Valid client messages, one or more of every type and host action. */
export const CLIENT_EXAMPLES: readonly ClientMessage[] = [
  {
    v: 1,
    type: 'join',
    roomToken: ROOM_TOKEN,
    deviceName: 'Pixel 9',
    capabilities: {
      audioWorklet: true,
      wakeLock: true,
      getOutputTimestamp: true,
      outputLatency: false,
      crossOriginIsolated: true,
      sampleRateHz: 48_000,
      userAgent: 'Mozilla/5.0',
    },
  },
  {
    v: 1,
    type: 'join',
    roomToken: ROOM_TOKEN,
    deviceName: 'Host laptop',
    capabilities: {
      audioWorklet: true,
      wakeLock: false,
      getOutputTimestamp: false,
      outputLatency: true,
      crossOriginIsolated: true,
      sampleRateHz: null,
      userAgent: 'Mozilla/5.0',
    },
    hostToken: 'ht_0123456789abcdefghijk',
    resume: { deviceId: DEVICE, resumeSecret: 'rs_0123456789abcdefghijk' },
  },
  { v: 1, type: 'ping', seq: 0, t1PerfMs: 1234.5678 },
  { v: 1, type: 'ready', trackId: TRACK, decodeOffsetSec: -0.0001 },
  { v: 1, type: 'prepareFailed', trackId: TRACK, reason: 'decode error' },
  {
    v: 1,
    type: 'deviceReport',
    offsetMs: 1.8e12,
    offsetUncertaintyMs: 0.12,
    rttMs: 5.2,
    driftPpm: -41.3,
    presentSource: 'outputTimestamp',
    outputLatencyMs: null,
    positionErrorMs: 0.4,
    audioState: 'running',
    visible: true,
  },
  { v: 1, type: 'updateDevice', deviceName: 'Kitchen speaker' },
  { v: 1, type: 'hostAction', action: { kind: 'play', trackId: TRACK, positionSec: 12.5 } },
  { v: 1, type: 'hostAction', action: { kind: 'play' } },
  { v: 1, type: 'hostAction', action: { kind: 'pause' } },
  { v: 1, type: 'hostAction', action: { kind: 'seek', positionSec: 30 } },
  { v: 1, type: 'hostAction', action: { kind: 'skip' } },
  {
    v: 1,
    type: 'hostAction',
    action: {
      kind: 'setDeviceParams',
      deviceId: DEVICE,
      gain: 0.8,
      muted: false,
      correctionMs: -12.5,
    },
  },
  { v: 1, type: 'hostAction', action: { kind: 'queueAdd', trackId: TRACK } },
  { v: 1, type: 'hostAction', action: { kind: 'queueRemove', trackId: TRACK } },
  { v: 1, type: 'hostAction', action: { kind: 'queueMove', trackId: TRACK, toIndex: 2 } },
  { v: 1, type: 'hostAction', action: { kind: 'syncTest', on: true } },
  { v: 1, type: 'hostAction', action: { kind: 'closeRoom' } },
];

export const ROOM_EXAMPLE = {
  code: 'K7QX',
  hostDeviceId: DEVICE,
  devices: [
    {
      deviceId: DEVICE,
      name: 'Host laptop',
      role: 'host' as const,
      connected: true,
      readyTrackIds: [TRACK],
      health: {
        offsetUncertaintyMs: 0.1,
        rttMs: 4.8,
        driftPpm: 12,
        positionErrorMs: null,
        audioState: 'running' as const,
        visible: true,
        lastReportAgeMs: 900,
      },
      params: { gain: 0.8, muted: false, correctionMs: -12.5 },
    },
  ],
  queue: [{ trackId: TRACK, title: 'Test clicks', durationSec: 10 }],
};

/** Valid server messages, one or more of every type. */
export const SERVER_EXAMPLES: readonly ServerMessage[] = [
  {
    v: 1,
    type: 'welcome',
    deviceId: DEVICE,
    resumeSecret: 'rs_0123456789abcdefghijk',
    role: 'guest',
    room: ROOM_EXAMPLE,
    timeline: null,
    serverNowMs: 1.8e12,
  },
  { v: 1, type: 'pong', seq: 3, t1PerfMs: 10.5, t2ServerMs: 1.8e12, t3ServerMs: 1.8e12 + 0.05 },
  { v: 1, type: 'roomState', room: ROOM_EXAMPLE },
  {
    v: 1,
    type: 'prepare',
    trackId: TRACK,
    durationSec: 241.3,
    variants: [
      {
        format: 'flac',
        url: `/api/tracks/${TRACK}.flac`,
        sha256: 'b'.repeat(64),
        bytes: 23_000_000,
      },
      { format: 'wav', url: `/api/tracks/${TRACK}.wav`, sha256: 'c'.repeat(64), bytes: 46_000_000 },
    ],
    excerpt: { url: `/api/tracks/${TRACK}/excerpt`, offsetSec: 5, durationSec: 0.5 },
  },
  {
    v: 1,
    type: 'timeline',
    epoch: {
      state: 'playing',
      epochId: 7,
      trackId: TRACK,
      anchorServerMs: 1.8e12 + 600,
      anchorPositionSec: 0,
    },
  },
  {
    v: 1,
    type: 'timeline',
    epoch: {
      state: 'paused',
      epochId: 8,
      trackId: TRACK,
      atServerMs: 1.8e12 + 90_000,
      positionSec: 89.4,
    },
  },
  { v: 1, type: 'setDeviceParams', gain: 1, muted: false, correctionMs: 0 },
  {
    v: 1,
    type: 'error',
    code: 'not_host',
    message: 'Only the host can do that',
    refType: 'hostAction',
  },
];

const pong = { v: 1, type: 'pong', seq: 3, t1PerfMs: 10.5, t2ServerMs: 1.8e12, t3ServerMs: 1.8e12 };

/** Frames a client must reject; the expected error code comes from the TS parser when vectors are generated. */
export const INVALID_SERVER_FRAMES: readonly { readonly label: string; readonly raw: string }[] = [
  { label: 'truncated JSON', raw: '{"v":1,' },
  { label: 'not an object', raw: '[1,2,3]' },
  { label: 'null', raw: 'null' },
  { label: 'other version', raw: JSON.stringify({ ...pong, v: 2 }) },
  { label: 'unknown type', raw: JSON.stringify({ v: 1, type: 'shutdown' }) },
  {
    label: 'a client message type',
    raw: JSON.stringify({ v: 1, type: 'ping', seq: 0, t1PerfMs: 1 }),
  },
  { label: 'extra field', raw: JSON.stringify({ ...pong, admin: true }) },
  {
    label: 'missing field',
    raw: JSON.stringify({ v: 1, type: 'pong', seq: 3, t1PerfMs: 1, t2ServerMs: 2 }),
  },
  { label: 'negative seq', raw: JSON.stringify({ ...pong, seq: -1 }) },
  { label: 'fractional seq', raw: JSON.stringify({ ...pong, seq: 1.5 }) },
  { label: 'number as string', raw: JSON.stringify({ ...pong, t2ServerMs: '1' }) },
  { label: 'bad device id', raw: JSON.stringify({ ...SERVER_EXAMPLES[0], deviceId: 'x' }) },
  {
    label: 'lowercase room code',
    raw: JSON.stringify({ v: 1, type: 'roomState', room: { ...ROOM_EXAMPLE, code: 'k7qx' } }),
  },
  {
    label: 'absolute URL in prepare',
    raw: JSON.stringify({
      ...SERVER_EXAMPLES[3],
      excerpt: { url: 'https://evil.example/x', offsetSec: 5, durationSec: 0.5 },
    }),
  },
  {
    label: 'gain out of range',
    raw: JSON.stringify({ v: 1, type: 'setDeviceParams', gain: 5, muted: false, correctionMs: 0 }),
  },
  {
    label: 'unknown error code',
    raw: JSON.stringify({ v: 1, type: 'error', code: 'oops', message: 'x', refType: null }),
  },
  {
    label: 'unknown epoch state',
    raw: JSON.stringify({ v: 1, type: 'timeline', epoch: { state: 'stopped', epochId: 1 } }),
  },
  {
    label: 'too large',
    raw: JSON.stringify({
      v: 1,
      type: 'error',
      code: 'internal',
      message: 'x'.repeat(MAX_FRAME_CHARS),
      refType: null,
    }),
  },
];
