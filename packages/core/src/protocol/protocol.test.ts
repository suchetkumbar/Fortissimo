import { describe, expect, it } from 'vitest';
import {
  MAX_FRAME_CHARS,
  parseClientMessage,
  parseServerMessage,
  type ServerMessage,
} from './protocol.ts';
import {
  CLIENT_EXAMPLES as validClient,
  SERVER_EXAMPLES as validServer,
  DEVICE_EXAMPLE as DEVICE,
  INVALID_SERVER_FRAMES,
} from './examples.ts';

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

  it.each(INVALID_SERVER_FRAMES.map((f) => [f.label, f.raw] as const))(
    'rejects the invalid server frame: %s',
    (_label, raw) => {
      expect(parseServerMessage(raw).ok).toBe(false);
    },
  );

  it('rejects server URLs that are not same-origin API paths', () => {
    const prepare = validServer[3] as Extract<ServerMessage, { type: 'prepare' }>;
    const hostile = { ...prepare, excerpt: { ...prepare.excerpt, url: 'https://evil.example/x' } };
    expect(parseServerMessage(JSON.stringify(hostile))).toMatchObject({
      ok: false,
      code: 'invalid_message',
    });
  });
});
