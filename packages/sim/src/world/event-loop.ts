interface ScheduledEvent {
  readonly atMs: number;
  /** Tie-breaker: events at the same time run in the order they were scheduled. */
  readonly seq: number;
  readonly action: () => void;
}

const before = (a: ScheduledEvent, b: ScheduledEvent) =>
  a.atMs < b.atMs || (a.atMs === b.atMs && a.seq < b.seq);

/** Discrete-event loop over simulated true time (ms). Single-threaded and deterministic. */
export class EventLoop {
  readonly #heap: ScheduledEvent[] = [];
  #nowMs = 0;
  #seq = 0;

  get nowMs(): number {
    return this.#nowMs;
  }

  get pending(): number {
    return this.#heap.length;
  }

  at(atMs: number, action: () => void): void {
    if (!(atMs >= this.#nowMs)) {
      throw new RangeError(
        `cannot schedule at ${String(atMs)} ms; now is ${String(this.#nowMs)} ms`,
      );
    }
    this.#push({ atMs, seq: this.#seq, action });
    this.#seq += 1;
  }

  after(delayMs: number, action: () => void): void {
    if (!(delayMs >= 0)) throw new RangeError(`delay must be ≥ 0, got ${String(delayMs)}`);
    this.at(this.#nowMs + delayMs, action);
  }

  /** Runs every event due at or before `endMs`, then sets the clock to `endMs`. */
  runUntil(endMs: number): number {
    let ran = 0;
    for (let next = this.#heap[0]; next !== undefined && next.atMs <= endMs; next = this.#heap[0]) {
      this.#pop();
      this.#nowMs = next.atMs;
      next.action();
      ran += 1;
    }
    this.#nowMs = Math.max(this.#nowMs, endMs);
    return ran;
  }

  #push(event: ScheduledEvent): void {
    const heap = this.#heap;
    heap.push(event);
    let i = heap.length - 1;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      const p = heap[parent];
      if (p === undefined || !before(event, p)) break;
      heap[i] = p;
      i = parent;
    }
    heap[i] = event;
  }

  #pop(): void {
    const heap = this.#heap;
    const last = heap.pop();
    if (last === undefined || heap.length === 0) return;
    let i = 0;
    for (;;) {
      const left = 2 * i + 1;
      const right = left + 1;
      let smallest = i;
      let smallestEvent = last;
      const l = heap[left];
      if (l !== undefined && before(l, smallestEvent)) {
        smallest = left;
        smallestEvent = l;
      }
      const r = heap[right];
      if (r !== undefined && before(r, smallestEvent)) {
        smallest = right;
        smallestEvent = r;
      }
      if (smallest === i) break;
      heap[i] = smallestEvent;
      i = smallest;
    }
    heap[i] = last;
  }
}
