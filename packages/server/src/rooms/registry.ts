import { Room } from './room.ts';
import { normalizeCode, randomCode, randomToken } from './tokens.ts';

export type CloseReason = 'host' | 'idle' | 'expired' | 'shutdown';

export interface RegistryOptions {
  readonly now: () => number;
  /** Close a room once nobody has been connected for this long. */
  readonly idleTtlMs?: number;
  /** Close every room after this long, whatever happens (backstop for uploads, BRIEF §5). */
  readonly maxLifetimeMs?: number;
  readonly maxRooms?: number;
}

const HOUR_MS = 3_600_000;

/** All live rooms, by token and by short code. */
export class RoomRegistry {
  readonly #now: () => number;
  readonly #idleTtlMs: number;
  readonly #maxLifetimeMs: number;
  readonly #maxRooms: number;
  readonly #byToken = new Map<string, Room>();
  readonly #byCode = new Map<string, Room>();
  readonly #closeListeners: ((room: Room, reason: CloseReason) => void)[] = [];

  constructor(options: RegistryOptions) {
    this.#now = options.now;
    this.#idleTtlMs = options.idleTtlMs ?? 2 * HOUR_MS;
    this.#maxLifetimeMs = options.maxLifetimeMs ?? 24 * HOUR_MS;
    this.#maxRooms = options.maxRooms ?? 100;
  }

  get maxRooms(): number {
    return this.#maxRooms;
  }

  get size(): number {
    return this.#byToken.size;
  }

  create(): { room: Room; hostToken: string } {
    if (this.#byToken.size >= this.#maxRooms) {
      throw new Error(`room limit reached (${String(this.#maxRooms)})`);
    }
    let code = randomCode();
    while (this.#byCode.has(code)) code = randomCode();
    const hostToken = randomToken();
    const room = new Room({ token: randomToken(), code, hostToken, now: this.#now });
    this.#byToken.set(room.token, room);
    this.#byCode.set(room.code, room);
    return { room, hostToken };
  }

  byToken(token: string): Room | undefined {
    return this.#byToken.get(token);
  }

  byCode(code: string): Room | undefined {
    return this.#byCode.get(normalizeCode(code));
  }

  onClose(listener: (room: Room, reason: CloseReason) => void): void {
    this.#closeListeners.push(listener);
  }

  close(token: string, reason: CloseReason): void {
    const room = this.#byToken.get(token);
    if (room === undefined) return;
    this.#byToken.delete(room.token);
    this.#byCode.delete(room.code);
    room.markClosed();
    for (const listener of this.#closeListeners) listener(room, reason);
  }

  /** Closes idle and expired rooms; returns them. Call periodically. */
  sweep(): Room[] {
    const now = this.#now();
    const closed: Room[] = [];
    for (const room of [...this.#byToken.values()]) {
      const expired = now - room.createdAtMs > this.#maxLifetimeMs;
      const idle = room.connectedCount === 0 && now - room.lastActivityMs > this.#idleTtlMs;
      if (expired || idle) {
        this.close(room.token, expired ? 'expired' : 'idle');
        closed.push(room);
      }
    }
    return closed;
  }

  closeAll(): void {
    for (const token of [...this.#byToken.keys()]) this.close(token, 'shutdown');
  }
}
