import { describe, expect, it } from 'vitest';
import {
  MAX_FRAME_CHARS,
  parseClientMessage,
  parseServerMessage,
  type ClientMessage,
  type ServerMessage,
} from './protocol.ts';

const TRACK = 'a'.repeat(64);
const DEVICE = 'dev_abcdefgh';
const ROOM_TOKEN = 'rt_0123456789abcdefghijk';

const validClient: ClientMessage[] = [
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

const room = {
  code: 'K7QX',
  hostDeviceId: DEVICE,
  devices: [
    {
      deviceId: DEVICE,
      name: 'Host laptop',
      role: 'host' as const,
      connected: true,
      readyTrackId: TRACK,
      health: {
        offsetUncertaintyMs: 0.1,
        rttMs: 4.8,
        driftPpm: 12,
        positionErrorMs: null,
        audioState: 'running' as const,
        visible: true,
        lastReportAgeMs: 900,
      },
    },
  ],
  queue: [{ trackId: TRACK, title: 'Test clicks', durationSec: 10 }],
};

const validServer: ServerMessage[] = [
  {
    v: 1,
    type: 'welcome',
    deviceId: DEVICE,
    resumeSecret: 'rs_0123456789abcdefghijk',
    role: 'guest',
    room,
    timeline: null,
    serverNowMs: 1.8e12,
  },
  { v: 1, type: 'pong', seq: 3, t1PerfMs: 10.5, t2ServerMs: 1.8e12, t3ServerMs: 1.8e12 + 0.05 },
  { v: 1, type: 'roomState', room },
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

describe('protocol v1', () => {
  it.each(validClient.map((m) => [m.type, m] as const))(
    'accepts a valid client %s',
    (_type, message) => {
      expect(parseClientMessage(JSON.stringify(message))).toEqual({ ok: true, message });
    },
  );

  it.each(validServer.map((m) => [m.type, m] as const))(
    'accepts a valid server %s',
    (_type, message) => {
      expect(parseServerMessage(JSON.stringify(message))).toEqual({ ok: true, message });
    },
  );

  it('rejects malformed JSON', () => {
    expect(parseClientMessage('{"v":1,')).toMatchObject({ ok: false, code: 'bad_json' });
  });

  it('rejects frames over the size cap before parsing them', () => {
    const huge = JSON.stringify({
      v: 1,
      type: 'updateDevice',
      deviceName: 'x'.repeat(MAX_FRAME_CHARS),
    });
    expect(parseClientMessage(huge)).toMatchObject({ ok: false, code: 'too_large' });
  });

  it('rejects other protocol versions with a specific code', () => {
    expect(
      parseClientMessage(JSON.stringify({ v: 2, type: 'ping', seq: 0, t1PerfMs: 1 })),
    ).toMatchObject({
      ok: false,
      code: 'unsupported_version',
    });
  });

  it('rejects unknown message types', () => {
    expect(parseClientMessage(JSON.stringify({ v: 1, type: 'shutdown' }))).toMatchObject({
      ok: false,
      code: 'unknown_type',
    });
    // a server message type is not a client message
    expect(parseClientMessage(JSON.stringify(validServer[1]))).toMatchObject({
      ok: false,
      code: 'unknown_type',
    });
  });

  it.each([
    ['extra field', { v: 1, type: 'ping', seq: 0, t1PerfMs: 1, admin: true }],
    ['missing field', { v: 1, type: 'ping', seq: 0 }],
    ['negative seq', { v: 1, type: 'ping', seq: -1, t1PerfMs: 1 }],
    ['fractional seq', { v: 1, type: 'ping', seq: 1.5, t1PerfMs: 1 }],
    ['string number', { v: 1, type: 'ping', seq: 0, t1PerfMs: '1' }],
    ['bad track id', { v: 1, type: 'ready', trackId: 'abc', decodeOffsetSec: 0 }],
    ['empty name', { v: 1, type: 'updateDevice', deviceName: '' }],
    ['long name', { v: 1, type: 'updateDevice', deviceName: 'x'.repeat(41) }],
    ['control chars', { v: 1, type: 'updateDevice', deviceName: 'a\u0007b' }],
    ['unknown action', { v: 1, type: 'hostAction', action: { kind: 'format' } }],
    [
      'gain out of range',
      { v: 1, type: 'hostAction', action: { kind: 'setDeviceParams', deviceId: DEVICE, gain: 5 } },
    ],
    ['negative seek', { v: 1, type: 'hostAction', action: { kind: 'seek', positionSec: -1 } }],
    ['not an object', [1, 2, 3]],
    ['null', null],
  ])('rejects an invalid client message: %s', (_label, value) => {
    const result = parseClientMessage(JSON.stringify(value));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(['invalid_message', 'unknown_type']).toContain(result.code);
  });

  it('says where an invalid message is wrong', () => {
    const result = parseClientMessage(
      JSON.stringify({ v: 1, type: 'ready', trackId: 'abc', decodeOffsetSec: 0 }),
    );
    expect(result).toMatchObject({ ok: false, code: 'invalid_message' });
    if (!result.ok) expect(result.message).toContain('trackId');
  });

  it('rejects server URLs that are not same-origin API paths', () => {
    const prepare = validServer[3] as Extract<ServerMessage, { type: 'prepare' }>;
    const hostile = { ...prepare, excerpt: { ...prepare.excerpt, url: 'https://evil.example/x' } };
    expect(parseServerMessage(JSON.stringify(hostile))).toMatchObject({
      ok: false,
      code: 'invalid_message',
    });
  });
});
