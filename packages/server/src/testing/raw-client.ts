import { parseServerMessage, type ClientMessage, type ServerMessage } from '@fortissimo/core';
import { WebSocket } from 'ws';

export type Of<T extends ServerMessage['type']> = Extract<ServerMessage, { type: T }>;

export const caps = {
  audioWorklet: true,
  wakeLock: true,
  getOutputTimestamp: true,
  outputLatency: true,
  crossOriginIsolated: true,
  sampleRateHz: 48_000,
  userAgent: 'test',
};

/** Minimal raw client: collects validated server messages and close events. */
export class RawClient {
  readonly messages: ServerMessage[] = [];
  readonly invalid: string[] = [];
  closed: { code: number; reason: string } | null = null;
  readonly #socket: WebSocket;
  readonly #waiters: (() => void)[] = [];

  constructor(url: string) {
    this.#socket = new WebSocket(url);
    this.#socket.on('message', (data: Buffer) => {
      const parsed = parseServerMessage(data.toString('utf8'));
      if (parsed.ok) this.messages.push(parsed.message);
      else this.invalid.push(parsed.message);
      this.#notify();
    });
    this.#socket.on('close', (code, reason) => {
      this.closed = { code, reason: reason.toString() };
      this.#notify();
    });
  }

  opened(): Promise<void> {
    return new Promise((resolve, reject) => {
      this.#socket.once('open', () => {
        resolve();
      });
      this.#socket.once('error', reject);
    });
  }

  send(message: ClientMessage | Record<string, unknown>): void {
    this.#socket.send(JSON.stringify(message));
  }

  sendRaw(text: string): void {
    this.#socket.send(text);
  }

  close(): void {
    this.#socket.close();
  }

  async waitFor<T extends ServerMessage['type']>(
    type: T,
    predicate: (m: Of<T>) => boolean = () => true,
    timeoutMs = 2_000,
  ): Promise<Of<T>> {
    const find = () =>
      this.messages.find((m): m is Of<T> => m.type === type && predicate(m as Of<T>));
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const found = find();
      if (found !== undefined) return found;
      if (Date.now() > deadline) throw new Error(`timed out waiting for ${type}`);
      await new Promise<void>((resolve) => {
        this.#waiters.push(resolve);
        setTimeout(resolve, 50);
      });
    }
  }

  async waitClosed(timeoutMs = 2_000): Promise<{ code: number; reason: string }> {
    const deadline = Date.now() + timeoutMs;
    while (this.closed === null) {
      if (Date.now() > deadline) throw new Error('timed out waiting for close');
      await new Promise<void>((resolve) => {
        this.#waiters.push(resolve);
        setTimeout(resolve, 50);
      });
    }
    return this.closed;
  }

  #notify(): void {
    for (const waiter of this.#waiters.splice(0)) waiter();
  }
}
