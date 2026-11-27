import type { Rng } from '@fortissimo/core';

/** Extra delay on top of the base latency; always ≥ 0 (queueing never makes packets faster). */
export type JitterModel =
  | { readonly kind: 'none' }
  /** |N(0, scaleMs)|: median 0.674·scale, mean 0.798·scale. */
  | { readonly kind: 'halfNormal'; readonly scaleMs: number }
  | { readonly kind: 'exponential'; readonly meanMs: number };

/**
 * One direction of a WebSocket connection. WebSocket runs over TCP, so a lost segment is not
 * dropped: it arrives after a retransmission delay, and messages behind it wait (head-of-line
 * blocking). Delivery is therefore always in order.
 */
export interface LinkProfile {
  readonly baseMs: number;
  readonly jitter: JitterModel;
  /** Chance that a message hits a latency spike (e.g. Wi-Fi power saving). */
  readonly spikeProbability: number;
  readonly spikeMs: number;
  /** Chance that a message needs a retransmission. */
  readonly lossProbability: number;
  readonly retransmitMs: number;
}

export interface NetworkProfile {
  readonly name: string;
  readonly description: string;
  /** Client → server. */
  readonly up: LinkProfile;
  /** Server → client. */
  readonly down: LinkProfile;
}

function sampleJitter(model: JitterModel, rng: Rng): number {
  switch (model.kind) {
    case 'none':
      return 0;
    case 'halfNormal':
      return Math.abs(rng.normal(0, model.scaleMs));
    case 'exponential':
      return rng.exponential(model.meanMs);
  }
}

export class Link {
  readonly #profile: LinkProfile;
  readonly #rng: Rng;
  #lastSentMs = -Infinity;
  #lastDeliveredMs = -Infinity;

  constructor(profile: LinkProfile, rng: Rng) {
    this.#profile = profile;
    this.#rng = rng;
  }

  /** True time at which a message sent at `sentMs` (true time) is delivered. */
  deliveryTime(sentMs: number): number {
    if (sentMs < this.#lastSentMs) {
      throw new RangeError(`send at ${String(sentMs)} ms is before the previous send`);
    }
    this.#lastSentMs = sentMs;
    const p = this.#profile;
    let delayMs = p.baseMs + sampleJitter(p.jitter, this.#rng);
    if (this.#rng.bernoulli(p.spikeProbability)) delayMs += p.spikeMs;
    if (this.#rng.bernoulli(p.lossProbability)) delayMs += p.retransmitMs;
    this.#lastDeliveredMs = Math.max(sentMs + delayMs, this.#lastDeliveredMs);
    return this.#lastDeliveredMs;
  }
}
