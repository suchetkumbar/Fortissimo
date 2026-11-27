export interface PingSchedulerOptions {
  /** Pings sent quickly at join and after a discontinuity, to converge fast. */
  readonly burstCount: number;
  readonly burstIntervalMs: number;
  /** Steady cadence afterwards: light and regular, so Wi-Fi power saving doesn't distort it (pitfall 11). */
  readonly steadyIntervalMs: number;
  /** Stop sending while this many pings are unanswered (over TCP a stall is delay, not loss). */
  readonly maxOutstanding: number;
  /** Unanswered pings are given up after this long. */
  readonly outstandingTimeoutMs: number;
}

export const DEFAULT_PING_OPTIONS: PingSchedulerOptions = {
  burstCount: 30,
  burstIntervalMs: 25,
  steadyIntervalMs: 500,
  maxOutstanding: 4,
  outstandingTimeoutMs: 5_000,
};

/**
 * Decides when to send clock-sync pings. Sans-IO: the caller asks whether a ping is due (or when the
 * next one is), sends it, and reports pongs.
 */
export class PingScheduler {
  readonly #options: PingSchedulerOptions;
  #started = false;
  #burstRemaining = 0;
  #lastSentMs = Number.NEGATIVE_INFINITY;
  #nextSeq = 0;
  readonly #outstanding = new Map<number, number>();

  constructor(options: Partial<PingSchedulerOptions> = {}) {
    this.#options = { ...DEFAULT_PING_OPTIONS, ...options };
  }

  get outstanding(): number {
    return this.#outstanding.size;
  }

  /** Begin syncing (on join). */
  start(nowMs: number): void {
    this.#started = true;
    this.burst(nowMs);
  }

  /** Converge again quickly, e.g. after the page was suspended or the clock jumped. */
  burst(nowMs: number): void {
    this.#burstRemaining = this.#options.burstCount;
    this.#lastSentMs = nowMs - this.#options.burstIntervalMs;
  }

  /** When the next ping should go out, or null if nothing is planned until a pong or expiry. */
  nextDueMs(): number | null {
    if (!this.#started) return null;
    const interval =
      this.#burstRemaining > 0 ? this.#options.burstIntervalMs : this.#options.steadyIntervalMs;
    const byCadence = this.#lastSentMs + interval;
    if (this.#outstanding.size < this.#options.maxOutstanding) return byCadence;
    const oldestSentMs = Math.min(...this.#outstanding.values());
    return Math.max(byCadence, oldestSentMs + this.#options.outstandingTimeoutMs);
  }

  isDue(nowMs: number): boolean {
    this.#expire(nowMs);
    const due = this.nextDueMs();
    return due !== null && nowMs >= due;
  }

  /** Records a ping sent now and returns its sequence number. */
  onSent(nowMs: number): number {
    const seq = this.#nextSeq;
    this.#nextSeq += 1;
    this.#outstanding.set(seq, nowMs);
    this.#lastSentMs = nowMs;
    if (this.#burstRemaining > 0) this.#burstRemaining -= 1;
    return seq;
  }

  /** Records a pong; returns false for sequence numbers that aren't outstanding. */
  onPong(seq: number, nowMs: number): boolean {
    this.#expire(nowMs);
    return this.#outstanding.delete(seq);
  }

  #expire(nowMs: number): void {
    for (const [seq, sentMs] of this.#outstanding) {
      if (nowMs - sentMs >= this.#options.outstandingTimeoutMs) this.#outstanding.delete(seq);
    }
  }
}
