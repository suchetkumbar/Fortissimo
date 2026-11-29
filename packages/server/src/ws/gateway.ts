import {
  parseClientMessage,
  PROTOCOL_VERSION,
  type ClientMessage,
  type ErrorCode,
  type HostAction,
  type ServerMessage,
} from '@fortissimo/core';
import type { FastifyBaseLogger, FastifyInstance } from 'fastify';
import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocket, WebSocketServer, type RawData } from 'ws';
import type { RoomRegistry } from '../rooms/registry.ts';
import type { IngestOutcome } from '../ingest/track-ingester.ts';
import { prepareMessage } from '../rooms/prepare.ts';
import type { Room, RoomTrack } from '../rooms/room.ts';

export interface GatewayOptions {
  /** WebSocket-level heartbeat; a socket that misses one is terminated. */
  readonly heartbeatIntervalMs: number;
  /** Minimum gap between roomState messages to the same room. */
  readonly roomStateThrottleMs: number;
  /** Token bucket per socket: burst size and refill rate. */
  readonly messageBurst: number;
  readonly messagesPerSecond: number;
  /** Largest frame in bytes; bigger frames close the socket (1009). */
  readonly maxFrameBytes: number;
}

/** Adds the click track to a room; resolves null when this server has no ingest (no ffmpeg/data dir). */
export type SyncTestSource = (room: Room) => Promise<IngestOutcome | null>;

export const DEFAULT_GATEWAY_OPTIONS: GatewayOptions = {
  heartbeatIntervalMs: 15_000,
  roomStateThrottleMs: 500,
  // join burst: 30 pings in 0.75 s, plus reports and the odd host action
  messageBurst: 60,
  messagesPerSecond: 30,
  maxFrameBytes: 64 * 1024,
};

/** Close codes (4000–4999 are application-defined). */
export const CLOSE = {
  replaced: 4000,
  roomClosed: 4001,
  forbidden: 4403,
  roomNotFound: 4404,
  roomFull: 4409,
  flooding: 4429,
} as const;

interface Connection {
  readonly socket: WebSocket;
  alive: boolean;
  tokens: number;
  lastRefillMs: number;
  strikes: number;
  member: { readonly room: Room; readonly deviceId: string } | null;
}

interface RoomFanout {
  readonly members: Map<string, Connection>;
  timer: NodeJS.Timeout | null;
  lastSentMs: number;
  /** Membership or names changed: guests need a fresh snapshot too, not only the host. */
  guestsDirty: boolean;
  /** Fires when the playing track ends, to start the next one. */
  trackEndTimer: NodeJS.Timeout | null;
}

const encode = (message: ServerMessage) => JSON.stringify(message);

/** `ws` hands frames over as a Buffer, an ArrayBuffer or an array of fragments. */
function rawToText(data: RawData): string {
  if (Array.isArray(data)) return Buffer.concat(data).toString('utf8');
  if (data instanceof ArrayBuffer) return Buffer.from(new Uint8Array(data)).toString('utf8');
  return data.toString('utf8');
}

/**
 * The WebSocket side of the server (ARCHITECTURE §5). Validates every frame with core/protocol,
 * keeps per-room fan-out, and turns messages into room operations.
 */
export class Gateway {
  readonly #registry: RoomRegistry;
  readonly #now: () => number;
  readonly #log: FastifyBaseLogger;
  readonly #options: GatewayOptions;
  readonly #wss: WebSocketServer;
  readonly #rooms = new Map<Room, RoomFanout>();
  /** Every open socket, joined or not, for heartbeats. */
  readonly #connections = new Map<WebSocket, Connection>();
  readonly #heartbeat: NodeJS.Timeout;
  readonly #syncTest: SyncTestSource | null;

  constructor(options: {
    registry: RoomRegistry;
    now: () => number;
    log: FastifyBaseLogger;
    options: GatewayOptions;
    syncTest?: SyncTestSource | undefined;
  }) {
    this.#syncTest = options.syncTest ?? null;
    this.#registry = options.registry;
    this.#now = options.now;
    this.#log = options.log;
    this.#options = options.options;
    this.#wss = new WebSocketServer({ noServer: true, maxPayload: this.#options.maxFrameBytes });
    this.#wss.on('connection', (socket) => {
      this.#onConnection(socket);
    });
    this.#heartbeat = setInterval(() => {
      this.#beat();
    }, this.#options.heartbeatIntervalMs);
    this.#heartbeat.unref();
    this.#registry.onClose((room) => {
      this.#closeRoomSockets(room);
    });
  }

  /** Tells every connected device in the room to fetch a new track, and refreshes the queue. */
  announceTrack(room: Room, track: RoomTrack): void {
    const fanout = this.#rooms.get(room);
    if (fanout !== undefined) {
      const text = encode(prepareMessage(room, track));
      for (const connection of fanout.members.values()) this.#sendEncoded(connection, text);
    }
    this.#scheduleRoomState(room, true);
  }

  /** Hook for the HTTP server's `upgrade` event. */
  handleUpgrade(request: IncomingMessage, socket: Duplex, head: Buffer): void {
    const path = (request.url ?? '').split('?')[0];
    if (path !== '/ws') {
      socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
      return;
    }
    this.#wss.handleUpgrade(request, socket, head, (ws) => {
      this.#wss.emit('connection', ws, request);
    });
  }

  close(): void {
    clearInterval(this.#heartbeat);
    for (const fanout of this.#rooms.values()) {
      if (fanout.timer !== null) clearTimeout(fanout.timer);
      if (fanout.trackEndTimer !== null) clearTimeout(fanout.trackEndTimer);
    }
    for (const socket of this.#wss.clients) socket.terminate();
    this.#wss.close();
  }

  #onConnection(socket: WebSocket): void {
    const connection: Connection = {
      socket,
      alive: true,
      tokens: this.#options.messageBurst,
      lastRefillMs: this.#now(),
      strikes: 0,
      member: null,
    };
    this.#connections.set(socket, connection);
    socket.on('pong', () => {
      connection.alive = true;
    });
    socket.on('message', (data: RawData, isBinary: boolean) => {
      // t2: read the server clock before doing anything else with the frame.
      const receivedMs = this.#now();
      try {
        this.#onFrame(connection, data, isBinary, receivedMs);
      } catch (error) {
        this.#log.error({ err: error }, 'ws handler failed');
        this.#sendError(connection, 'internal', 'internal error', null);
      }
    });
    socket.on('close', () => {
      this.#connections.delete(socket);
      this.#onClosed(connection);
    });
    socket.on('error', (error) => {
      this.#log.warn({ err: error }, 'ws socket error');
    });
  }

  #onFrame(connection: Connection, data: RawData, isBinary: boolean, receivedMs: number): void {
    if (!this.#takeToken(connection)) return;
    if (isBinary) {
      this.#sendError(connection, 'invalid_message', 'binary frames are not supported', null);
      return;
    }
    const text = rawToText(data);
    const parsed = parseClientMessage(text);
    if (!parsed.ok) {
      this.#sendError(connection, parsed.code, parsed.message, parsed.refType);
      return;
    }
    const message = parsed.message;
    if (message.type === 'ping') {
      this.#send(connection, () => ({
        v: PROTOCOL_VERSION,
        type: 'pong',
        seq: message.seq,
        t1PerfMs: message.t1PerfMs,
        t2ServerMs: receivedMs,
        t3ServerMs: this.#now(),
      }));
      return;
    }
    if (message.type === 'join') {
      this.#onJoin(connection, message);
      return;
    }
    const member = connection.member;
    if (member === null) {
      this.#sendError(connection, 'not_joined', 'join a room first', message.type);
      return;
    }
    this.#onMemberMessage(connection, member.room, member.deviceId, message);
  }

  #onJoin(connection: Connection, message: Extract<ClientMessage, { type: 'join' }>): void {
    if (connection.member !== null) {
      this.#sendError(connection, 'invalid_message', 'already joined', 'join');
      return;
    }
    const room = this.#registry.byToken(message.roomToken);
    if (room === undefined) {
      this.#sendError(connection, 'room_not_found', 'no such room', 'join');
      connection.socket.close(CLOSE.roomNotFound, 'room not found');
      return;
    }
    const result = room.join({
      deviceName: message.deviceName,
      capabilities: message.capabilities,
      hostToken: message.hostToken,
      resume: message.resume,
    });
    if (!result.ok) {
      const forbidden = result.code === 'not_host';
      this.#sendError(
        connection,
        result.code,
        forbidden ? 'wrong host token' : 'room is full',
        'join',
      );
      connection.socket.close(forbidden ? CLOSE.forbidden : CLOSE.roomFull, result.code);
      return;
    }

    const { device } = result;
    const fanout = this.#fanout(room);
    const previous = fanout.members.get(device.deviceId);
    if (previous !== undefined && previous !== connection) {
      previous.member = null; // its close must not mark the resumed device as gone
      previous.socket.close(CLOSE.replaced, 'replaced by a newer connection');
    }
    fanout.members.set(device.deviceId, connection);
    connection.member = { room, deviceId: device.deviceId };
    this.#log.info(
      { room: room.code, deviceId: device.deviceId, role: device.role, resumed: result.resumed },
      'joined',
    );

    this.#send(connection, () => ({
      v: PROTOCOL_VERSION,
      type: 'welcome',
      deviceId: device.deviceId,
      resumeSecret: device.resumeSecret,
      role: device.role,
      room: room.snapshot(device.role),
      timeline: room.timeline,
      serverNowMs: this.#now(),
    }));
    if (device.params.gain !== 1 || device.params.muted || device.params.correctionMs !== 0) {
      this.#sendParams(connection, room, device.deviceId);
    }
    for (const track of room.tracks())
      this.#sendEncoded(connection, encode(prepareMessage(room, track)));
    this.#scheduleRoomState(room, true);
  }

  #onMemberMessage(
    connection: Connection,
    room: Room,
    deviceId: string,
    message: ClientMessage,
  ): void {
    switch (message.type) {
      case 'deviceReport': {
        const { v: _v, type: _type, ...report } = message;
        room.report(deviceId, report);
        this.#scheduleRoomState(room, false);
        return;
      }
      case 'updateDevice':
        room.rename(deviceId, message.deviceName);
        this.#scheduleRoomState(room, true);
        return;
      case 'ready':
        room.setReady(deviceId, message.trackId, true);
        this.#scheduleRoomState(room, true);
        return;
      case 'prepareFailed':
        room.setReady(deviceId, message.trackId, false);
        this.#log.warn({ room: room.code, deviceId, reason: message.reason }, 'prepare failed');
        this.#scheduleRoomState(room, false);
        return;
      case 'hostAction':
        if (room.device(deviceId)?.role !== 'host') {
          this.#sendError(connection, 'not_host', 'only the host can do that', 'hostAction');
          return;
        }
        room.touch();
        this.#onHostAction(connection, room, message.action);
        return;
      case 'join':
      case 'ping':
        return; // handled before membership
    }
  }

  #onHostAction(connection: Connection, room: Room, action: HostAction): void {
    switch (action.kind) {
      case 'setDeviceParams': {
        const target = room.device(action.deviceId);
        if (target === undefined) {
          this.#sendError(connection, 'invalid_message', 'no such device', 'hostAction');
          return;
        }
        if (action.gain !== undefined) target.params.gain = action.gain;
        if (action.muted !== undefined) target.params.muted = action.muted;
        if (action.correctionMs !== undefined) target.params.correctionMs = action.correctionMs;
        const targetConnection = this.#rooms.get(room)?.members.get(action.deviceId);
        if (targetConnection !== undefined)
          this.#sendParams(targetConnection, room, action.deviceId);
        return;
      }
      case 'closeRoom':
        this.#registry.close(room.token, 'host');
        return;
      case 'play':
      case 'pause':
      case 'seek':
      case 'skip': {
        const result = room.transport(action);
        if (!result.ok) {
          if (result.reason !== 'no_change') {
            const text =
              result.reason === 'empty_queue'
                ? 'add a track first'
                : 'that track is not in the queue';
            this.#sendError(connection, 'invalid_message', text, 'hostAction');
          }
          return;
        }
        this.#broadcastTimeline(room);
        return;
      }
      case 'syncTest':
        this.#onSyncTest(connection, room, action.on);
        return;
      case 'queueAdd':
      case 'queueRemove':
      case 'queueMove':
        this.#sendError(
          connection,
          'unsupported',
          `${action.kind} is not available yet`,
          'hostAction',
        );
        return;
    }
  }

  /** On: add the click track (once) and play it from the start. Off: pause. */
  #onSyncTest(connection: Connection, room: Room, on: boolean): void {
    if (!on) {
      if (room.timeline?.state === 'playing' && room.transport({ kind: 'pause' }).ok) {
        this.#broadcastTimeline(room);
      }
      return;
    }
    const source = this.#syncTest;
    if (source === null) {
      this.#sendError(connection, 'unsupported', 'this server cannot add tracks', 'hostAction');
      return;
    }
    source(room)
      .then((outcome) => {
        if (room.closed) return;
        if (outcome === null) {
          this.#sendError(connection, 'unsupported', 'this server cannot add tracks', 'hostAction');
          return;
        }
        if (outcome.kind === 'added' || outcome.kind === 'exists') {
          const played = room.transport({
            kind: 'play',
            trackId: outcome.track.trackId,
            positionSec: 0,
          });
          if (played.ok) this.#broadcastTimeline(room);
        } else if (outcome.kind === 'queue_full') {
          this.#sendError(connection, 'invalid_message', 'the queue is full', 'hostAction');
        }
      })
      .catch((error: unknown) => {
        this.#log.error({ err: error, room: room.code }, 'sync test failed');
        this.#sendError(connection, 'internal', 'could not start the sync test', 'hostAction');
      });
  }

  #sendParams(connection: Connection, room: Room, deviceId: string): void {
    const params = room.device(deviceId)?.params;
    if (params === undefined) return;
    this.#send(connection, () => ({ v: PROTOCOL_VERSION, type: 'setDeviceParams', ...params }));
  }

  #onClosed(connection: Connection): void {
    const member = connection.member;
    if (member === null) return;
    connection.member = null;
    const fanout = this.#rooms.get(member.room);
    if (fanout?.members.get(member.deviceId) === connection) fanout.members.delete(member.deviceId);
    if (member.room.closed) return;
    member.room.disconnect(member.deviceId);
    this.#scheduleRoomState(member.room, true);
  }

  #fanout(room: Room): RoomFanout {
    let fanout = this.#rooms.get(room);
    if (fanout === undefined) {
      fanout = {
        members: new Map(),
        timer: null,
        lastSentMs: Number.NEGATIVE_INFINITY,
        guestsDirty: false,
        trackEndTimer: null,
      };
      this.#rooms.set(room, fanout);
    }
    return fanout;
  }

  /** Sends roomState at most once per throttle interval (trailing edge). */
  #scheduleRoomState(room: Room, guestsToo: boolean): void {
    const fanout = this.#fanout(room);
    fanout.guestsDirty ||= guestsToo;
    if (fanout.timer !== null) return;
    const wait = Math.max(0, fanout.lastSentMs + this.#options.roomStateThrottleMs - this.#now());
    fanout.timer = setTimeout(() => {
      fanout.timer = null;
      this.#flushRoomState(room, fanout);
    }, wait);
  }

  #flushRoomState(room: Room, fanout: RoomFanout): void {
    if (room.closed) return;
    fanout.lastSentMs = this.#now();
    const includeGuests = fanout.guestsDirty;
    fanout.guestsDirty = false;
    let guestView: string | null = null;
    for (const [deviceId, connection] of fanout.members) {
      const role = room.device(deviceId)?.role ?? 'guest';
      if (role === 'host') {
        this.#send(connection, () => ({
          v: PROTOCOL_VERSION,
          type: 'roomState',
          room: room.snapshot('host'),
        }));
      } else if (includeGuests) {
        guestView ??= encode({
          v: PROTOCOL_VERSION,
          type: 'roomState',
          room: room.snapshot('guest'),
        });
        this.#sendEncoded(connection, guestView);
      }
    }
  }

  /** Sends the current epoch to every member and arms the end-of-track timer. */
  #broadcastTimeline(room: Room): void {
    const epoch = room.timeline;
    if (epoch === null || room.closed) return;
    const fanout = this.#fanout(room);
    const text = encode({ v: PROTOCOL_VERSION, type: 'timeline', epoch });
    for (const connection of fanout.members.values()) this.#sendEncoded(connection, text);
    this.#log.info({ room: room.code, epoch }, 'timeline');
    if (fanout.trackEndTimer !== null) clearTimeout(fanout.trackEndTimer);
    fanout.trackEndTimer = null;
    const endMs = room.trackEndServerMs();
    if (endMs === null) return;
    fanout.trackEndTimer = setTimeout(
      () => {
        fanout.trackEndTimer = null;
        if (room.closed) return;
        if (room.advanceIfEnded() === null) {
          // timers can fire a little early relative to the server clock: try again shortly
          this.#broadcastTimelineLater(room, 20);
          return;
        }
        this.#broadcastTimeline(room);
      },
      Math.max(0, endMs - this.#now()),
    );
    fanout.trackEndTimer.unref();
  }

  #broadcastTimelineLater(room: Room, ms: number): void {
    const fanout = this.#fanout(room);
    fanout.trackEndTimer = setTimeout(() => {
      fanout.trackEndTimer = null;
      if (!room.closed && room.advanceIfEnded() !== null) this.#broadcastTimeline(room);
      else if (!room.closed && room.trackEndServerMs() !== null)
        this.#broadcastTimelineLater(room, ms);
    }, ms);
    fanout.trackEndTimer.unref();
  }

  #closeRoomSockets(room: Room): void {
    const fanout = this.#rooms.get(room);
    if (fanout === undefined) return;
    if (fanout.timer !== null) clearTimeout(fanout.timer);
    if (fanout.trackEndTimer !== null) clearTimeout(fanout.trackEndTimer);
    for (const connection of fanout.members.values()) {
      connection.member = null;
      connection.socket.close(CLOSE.roomClosed, 'room closed');
    }
    this.#rooms.delete(room);
  }

  #takeToken(connection: Connection): boolean {
    const now = this.#now();
    const refill = ((now - connection.lastRefillMs) / 1000) * this.#options.messagesPerSecond;
    connection.tokens = Math.min(this.#options.messageBurst, connection.tokens + refill);
    connection.lastRefillMs = now;
    if (connection.tokens >= 1) {
      connection.tokens -= 1;
      return true;
    }
    connection.strikes += 1;
    if (connection.strikes === 1)
      this.#sendError(connection, 'rate_limited', 'too many messages', null);
    if (connection.strikes > 10 * this.#options.messageBurst)
      connection.socket.close(CLOSE.flooding, 'flooding');
    return false;
  }

  #beat(): void {
    for (const [socket, connection] of this.#connections) {
      if (!connection.alive) {
        socket.terminate();
        continue;
      }
      connection.alive = false;
      socket.ping();
    }
  }

  #sendError(
    connection: Connection,
    code: ErrorCode,
    message: string,
    refType: string | null,
  ): void {
    this.#send(connection, () => ({ v: PROTOCOL_VERSION, type: 'error', code, message, refType }));
  }

  /** Builds the message at send time, so timestamps inside it (t3) are as late as possible. */
  #send(connection: Connection, build: () => ServerMessage): void {
    if (connection.socket.readyState !== WebSocket.OPEN) return;
    this.#sendEncoded(connection, encode(build()));
  }

  #sendEncoded(connection: Connection, text: string): void {
    if (connection.socket.readyState === WebSocket.OPEN) connection.socket.send(text);
  }
}

/** Attaches the gateway to the app's HTTP server (`upgrade` on /ws). */
export function attachGateway(
  app: FastifyInstance,
  options: {
    registry: RoomRegistry;
    now: () => number;
    gateway?: Partial<GatewayOptions> | undefined;
    syncTest?: SyncTestSource | undefined;
  },
): Gateway {
  const gateway = new Gateway({
    registry: options.registry,
    now: options.now,
    syncTest: options.syncTest,
    log: app.log,
    options: { ...DEFAULT_GATEWAY_OPTIONS, ...options.gateway },
  });
  app.server.on('upgrade', (request: IncomingMessage, socket: Duplex, head: Buffer) => {
    gateway.handleUpgrade(request, socket, head);
  });
  app.addHook('onClose', () => {
    gateway.close();
  });
  return gateway;
}
