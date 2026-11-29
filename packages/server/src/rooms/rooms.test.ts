import type { Capabilities } from '@fortissimo/core';
import { describe, expect, it } from 'vitest';
import { RoomRegistry } from './registry.ts';
import { MAX_DEVICES_PER_ROOM } from './room.ts';
import { normalizeCode, ROOM_CODE_ALPHABET } from './tokens.ts';

const caps: Capabilities = {
  audioWorklet: true,
  wakeLock: true,
  getOutputTimestamp: true,
  outputLatency: true,
  crossOriginIsolated: true,
  sampleRateHz: 48_000,
  userAgent: 'test',
};

function setup(options: { idleTtlMs?: number; maxLifetimeMs?: number; maxRooms?: number } = {}) {
  let nowMs = 1_000_000;
  const clock = {
    now: () => nowMs,
    advance: (ms: number) => {
      nowMs += ms;
    },
  };
  const registry = new RoomRegistry({ now: clock.now, ...options });
  return { registry, clock };
}

describe('RoomRegistry', () => {
  it('creates rooms with unguessable tokens and short, unambiguous codes', () => {
    const { registry } = setup({ maxRooms: 200 });
    const rooms = Array.from({ length: 200 }, () => registry.create());
    const tokens = new Set(rooms.map((r) => r.room.token));
    const codes = new Set(rooms.map((r) => r.room.code));
    expect(tokens.size).toBe(200);
    expect(codes.size).toBe(200);
    for (const { room, hostToken } of rooms) {
      expect(room.token).toMatch(/^[A-Za-z0-9_-]{22}$/); // 128 bits
      expect(hostToken).toMatch(/^[A-Za-z0-9_-]{22}$/);
      expect(hostToken).not.toBe(room.token);
      expect(room.code).toHaveLength(5);
      for (const ch of room.code) expect(ROOM_CODE_ALPHABET).toContain(ch);
    }
    expect(ROOM_CODE_ALPHABET).not.toMatch(/[01OI]/);
  });

  it('finds rooms by token and by code, forgiving case, spaces and dashes', () => {
    const { registry } = setup();
    const { room } = registry.create();
    expect(registry.byToken(room.token)).toBe(room);
    const sloppy = `${room.code.slice(0, 2).toLowerCase()} -${room.code.slice(2)}`;
    expect(registry.byCode(sloppy)).toBe(room);
    expect(normalizeCode(' ab-cd e')).toBe('ABCDE');
    expect(registry.byCode('ZZZZZ')).toBeUndefined();
    expect(registry.byToken('nope')).toBeUndefined();
  });

  it('checks host tokens', () => {
    const { registry } = setup();
    const { room, hostToken } = registry.create();
    expect(room.isHostToken(hostToken)).toBe(true);
    expect(room.isHostToken(`${hostToken.slice(0, -1)}x`)).toBe(false);
    expect(room.isHostToken('short')).toBe(false);
  });

  it('refuses to create more rooms than its limit', () => {
    const { registry } = setup({ maxRooms: 2 });
    registry.create();
    registry.create();
    expect(() => registry.create()).toThrow(/limit/);
  });

  it('closes rooms nobody has been connected to for the idle TTL, and tells listeners', () => {
    const { registry, clock } = setup({ idleTtlMs: 60_000 });
    const closed: string[] = [];
    registry.onClose((room, reason) => closed.push(`${room.code}:${reason}`));
    const idle = registry.create().room;
    const busy = registry.create().room;
    busy.join({ deviceName: 'Phone', capabilities: caps });
    clock.advance(61_000);
    registry.sweep();
    expect(registry.byToken(idle.token)).toBeUndefined();
    expect(registry.byCode(idle.code)).toBeUndefined();
    expect(registry.byToken(busy.token)).toBe(busy);
    expect(closed).toEqual([`${idle.code}:idle`]);
  });

  it('closes every room after its maximum lifetime', () => {
    const { registry, clock } = setup({ maxLifetimeMs: 3_600_000 });
    const { room } = registry.create();
    room.join({ deviceName: 'Phone', capabilities: caps });
    clock.advance(3_600_001);
    expect(registry.sweep().map((r) => r.token)).toEqual([room.token]);
  });

  it('closes a room on request', () => {
    const { registry } = setup();
    const { room } = registry.create();
    registry.close(room.token, 'host');
    expect(registry.byToken(room.token)).toBeUndefined();
    expect(room.closed).toBe(true);
  });
});

describe('Room', () => {
  it('admits guests with fresh ids and resume secrets', () => {
    const { registry } = setup();
    const { room } = registry.create();
    const a = room.join({ deviceName: 'Phone A', capabilities: caps });
    const b = room.join({ deviceName: 'Phone B', capabilities: caps });
    if (!a.ok || !b.ok) throw new Error('join failed');
    expect(a.device.role).toBe('guest');
    expect(a.device.deviceId).not.toBe(b.device.deviceId);
    expect(a.device.resumeSecret).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(room.hostDeviceId).toBeNull();
  });

  it('makes the holder of the host token the host', () => {
    const { registry } = setup();
    const { room, hostToken } = registry.create();
    const host = room.join({ deviceName: 'Host', capabilities: caps, hostToken });
    if (!host.ok) throw new Error('join failed');
    expect(host.device.role).toBe('host');
    expect(room.hostDeviceId).toBe(host.device.deviceId);
  });

  it('rejects a wrong host token rather than silently making a guest', () => {
    const { registry } = setup();
    const { room } = registry.create();
    expect(room.join({ deviceName: 'X', capabilities: caps, hostToken: 'h'.repeat(22) })).toEqual({
      ok: false,
      code: 'not_host',
    });
  });

  it('lets a device resume its identity with the right secret, and only then', () => {
    const { registry } = setup();
    const { room } = registry.create();
    const first = room.join({ deviceName: 'Phone', capabilities: caps });
    if (!first.ok) throw new Error('join failed');
    room.disconnect(first.device.deviceId);
    expect(room.device(first.device.deviceId)?.connected).toBe(false);

    const resumed = room.join({
      deviceName: 'Phone',
      capabilities: caps,
      resume: { deviceId: first.device.deviceId, resumeSecret: first.device.resumeSecret },
    });
    if (!resumed.ok) throw new Error('resume failed');
    expect(resumed.device.deviceId).toBe(first.device.deviceId);
    expect(resumed.device.connected).toBe(true);

    const forged = room.join({
      deviceName: 'Phone',
      capabilities: caps,
      resume: { deviceId: first.device.deviceId, resumeSecret: 'x'.repeat(22) },
    });
    if (!forged.ok) throw new Error('join failed');
    expect(forged.device.deviceId).not.toBe(first.device.deviceId);
  });

  it(`holds at most ${String(MAX_DEVICES_PER_ROOM)} devices`, () => {
    const { registry } = setup();
    const { room } = registry.create();
    for (let i = 0; i < MAX_DEVICES_PER_ROOM; i += 1) {
      expect(room.join({ deviceName: `D${String(i)}`, capabilities: caps }).ok).toBe(true);
    }
    expect(room.join({ deviceName: 'One too many', capabilities: caps })).toEqual({
      ok: false,
      code: 'room_full',
    });
  });

  it('shows device health to the host only', () => {
    const { registry, clock } = setup();
    const { room, hostToken } = registry.create();
    const host = room.join({ deviceName: 'Host', capabilities: caps, hostToken });
    const guest = room.join({ deviceName: 'Guest', capabilities: caps });
    if (!host.ok || !guest.ok) throw new Error('join failed');
    room.report(guest.device.deviceId, {
      offsetMs: 1.8e12,
      offsetUncertaintyMs: 0.1,
      rttMs: 5,
      driftPpm: 12,
      presentSource: 'outputTimestamp',
      outputLatencyMs: 20,
      positionErrorMs: null,
      audioState: 'running',
      visible: true,
    });
    clock.advance(1_500);

    const hostView = room.snapshot('host');
    const guestRow = hostView.devices.find((d) => d.deviceId === guest.device.deviceId);
    expect(guestRow?.health).toEqual({
      offsetUncertaintyMs: 0.1,
      rttMs: 5,
      driftPpm: 12,
      positionErrorMs: null,
      audioState: 'running',
      visible: true,
      lastReportAgeMs: 1_500,
    });
    expect(hostView.hostDeviceId).toBe(host.device.deviceId);
    expect(room.snapshot('guest').devices.every((d) => d.health === null)).toBe(true);
    expect(guestRow?.params).toEqual({ gain: 1, muted: false, correctionMs: 0 });
    expect(room.snapshot('guest').devices.every((d) => d.params === null)).toBe(true);
  });

  it('tracks readiness per track, so the host can count devices ready for each', () => {
    const { registry } = setup();
    const { room } = registry.create();
    const joined = room.join({ deviceName: 'Phone', capabilities: caps });
    if (!joined.ok) throw new Error('join failed');
    const id = joined.device.deviceId;
    const track = (n: string) => ({
      trackId: n.repeat(64),
      title: n,
      durationSec: 1,
      dir: '/x',
      files: { wav: { sha256: n.repeat(64), bytes: 1 }, flac: { sha256: n.repeat(64), bytes: 1 } },
      excerpt: { offsetSec: 0, durationSec: 0.5 },
    });
    room.addTrack(track('a'));
    room.addTrack(track('b'));
    room.setReady(id, 'a'.repeat(64), true);
    room.setReady(id, 'b'.repeat(64), true);
    room.setReady(id, 'c'.repeat(64), true); // not in the queue: ignored
    expect(room.snapshot('guest').devices[0]?.readyTrackIds).toEqual([
      'a'.repeat(64),
      'b'.repeat(64),
    ]);
    room.setReady(id, 'a'.repeat(64), false);
    expect(room.snapshot('guest').devices[0]?.readyTrackIds).toEqual(['b'.repeat(64)]);
  });

  it('renames devices', () => {
    const { registry } = setup();
    const { room } = registry.create();
    const joined = room.join({ deviceName: 'Phone', capabilities: caps });
    if (!joined.ok) throw new Error('join failed');
    room.rename(joined.device.deviceId, 'Kitchen');
    expect(room.snapshot('guest').devices[0]?.name).toBe('Kitchen');
  });
});
