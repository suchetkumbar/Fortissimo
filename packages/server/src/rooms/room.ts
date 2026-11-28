import type { Capabilities, ClientMessage, DeviceHealth, RoomSnapshot } from '@fortissimo/core';
import { randomToken, safeEqual } from './tokens.ts';

/** Matches the protocol's cap on devices in a room snapshot. */
export const MAX_DEVICES_PER_ROOM = 64;

export type Role = 'host' | 'guest';
export type DeviceReport = Omit<Extract<ClientMessage, { type: 'deviceReport' }>, 'v' | 'type'>;

/** What the host has set for a device; sent to it as `setDeviceParams`. */
export interface DeviceParams {
  gain: number;
  muted: boolean;
  correctionMs: number;
}

export interface DeviceSession {
  readonly deviceId: string;
  readonly resumeSecret: string;
  readonly joinedAtMs: number;
  name: string;
  role: Role;
  capabilities: Capabilities;
  connected: boolean;
  readyTrackId: string | null;
  readonly params: DeviceParams;
  lastReport: { readonly report: DeviceReport; readonly receivedAtMs: number } | null;
}

export interface JoinRequest {
  readonly deviceName: string;
  readonly capabilities: Capabilities;
  readonly hostToken?: string | undefined;
  readonly resume?: { readonly deviceId: string; readonly resumeSecret: string } | undefined;
}

export type JoinResult =
  | { readonly ok: true; readonly device: DeviceSession; readonly resumed: boolean }
  | { readonly ok: false; readonly code: 'not_host' | 'room_full' };

/**
 * One party: who is in it and what they last reported. No sockets or timers here; the gateway
 * does the I/O and the registry the expiry.
 */
export class Room {
  readonly token: string;
  readonly code: string;
  readonly createdAtMs: number;
  readonly #hostToken: string;
  readonly #now: () => number;
  readonly #devices = new Map<string, DeviceSession>();
  #hostDeviceId: string | null = null;
  #lastActivityMs: number;
  #closed = false;

  constructor(options: { token: string; code: string; hostToken: string; now: () => number }) {
    this.token = options.token;
    this.code = options.code;
    this.#hostToken = options.hostToken;
    this.#now = options.now;
    this.createdAtMs = options.now();
    this.#lastActivityMs = this.createdAtMs;
  }

  get hostDeviceId(): string | null {
    return this.#hostDeviceId;
  }

  get closed(): boolean {
    return this.#closed;
  }

  get connectedCount(): number {
    let count = 0;
    for (const d of this.#devices.values()) if (d.connected) count += 1;
    return count;
  }

  /** Last time anyone joined, left or sent something. */
  get lastActivityMs(): number {
    return this.#lastActivityMs;
  }

  markClosed(): void {
    this.#closed = true;
  }

  touch(): void {
    this.#lastActivityMs = this.#now();
  }

  isHostToken(candidate: string): boolean {
    return safeEqual(candidate, this.#hostToken);
  }

  device(deviceId: string): DeviceSession | undefined {
    return this.#devices.get(deviceId);
  }

  devices(): IterableIterator<DeviceSession> {
    return this.#devices.values();
  }

  join(request: JoinRequest): JoinResult {
    const asHost = request.hostToken !== undefined;
    if (asHost && !this.isHostToken(request.hostToken)) return { ok: false, code: 'not_host' };
    this.touch();

    const existing =
      request.resume === undefined ? undefined : this.#devices.get(request.resume.deviceId);
    const resumed =
      existing !== undefined &&
      request.resume !== undefined &&
      safeEqual(request.resume.resumeSecret, existing.resumeSecret);

    let device: DeviceSession;
    if (resumed) {
      device = existing;
      device.connected = true;
      device.name = request.deviceName;
      device.capabilities = request.capabilities;
    } else {
      if (this.#devices.size >= MAX_DEVICES_PER_ROOM) return { ok: false, code: 'room_full' };
      device = {
        deviceId: randomToken(9),
        resumeSecret: randomToken(),
        joinedAtMs: this.#now(),
        name: request.deviceName,
        role: 'guest',
        capabilities: request.capabilities,
        connected: true,
        readyTrackId: null,
        params: { gain: 1, muted: false, correctionMs: 0 },
        lastReport: null,
      };
      this.#devices.set(device.deviceId, device);
    }

    if (asHost) {
      const previous =
        this.#hostDeviceId === null ? undefined : this.#devices.get(this.#hostDeviceId);
      if (previous !== undefined && previous !== device) previous.role = 'guest';
      device.role = 'host';
      this.#hostDeviceId = device.deviceId;
    }
    return { ok: true, device, resumed };
  }

  disconnect(deviceId: string): void {
    const device = this.#devices.get(deviceId);
    if (device !== undefined) device.connected = false;
    this.touch();
  }

  rename(deviceId: string, name: string): void {
    const device = this.#devices.get(deviceId);
    if (device !== undefined) device.name = name;
    this.touch();
  }

  report(deviceId: string, report: DeviceReport): void {
    const device = this.#devices.get(deviceId);
    if (device !== undefined) device.lastReport = { report, receivedAtMs: this.#now() };
    this.touch();
  }

  setReady(deviceId: string, trackId: string | null): void {
    const device = this.#devices.get(deviceId);
    if (device !== undefined) device.readyTrackId = trackId;
  }

  /** The room as one viewer may see it: device health is for the host only. */
  snapshot(view: Role): RoomSnapshot {
    const now = this.#now();
    return {
      code: this.code,
      hostDeviceId: this.#hostDeviceId,
      devices: [...this.#devices.values()].map((d) => ({
        deviceId: d.deviceId,
        name: d.name,
        role: d.role,
        connected: d.connected,
        readyTrackId: d.readyTrackId,
        health: view === 'host' ? healthOf(d, now) : null,
      })),
      queue: [],
    };
  }
}

function healthOf(device: DeviceSession, nowMs: number): DeviceHealth | null {
  if (device.lastReport === null) return null;
  const r = device.lastReport.report;
  return {
    offsetUncertaintyMs: r.offsetUncertaintyMs,
    rttMs: r.rttMs,
    driftPpm: r.driftPpm,
    positionErrorMs: r.positionErrorMs,
    audioState: r.audioState,
    visible: r.visible,
    lastReportAgeMs: Math.max(0, nowMs - device.lastReport.receivedAtMs),
  };
}
