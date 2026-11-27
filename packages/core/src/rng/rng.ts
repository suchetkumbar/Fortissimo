/**
 * Seeded pseudo-random numbers for simulation and tests (xoshiro128**, seeded via splitmix32).
 * Not for security. `core` never uses Math.random, so every run is reproducible from its seed.
 */
export interface Rng {
  /** Uniform integer in [0, 2^32). */
  nextUint32(): number;
  /** Uniform double in [0, 1) with 53 bits of randomness. */
  next(): number;
  /** Uniform double in [min, max). */
  uniform(min: number, max: number): number;
  /** Normal (Gaussian) value. */
  normal(mean?: number, sd?: number): number;
  /** Exponential value with the given mean. */
  exponential(mean: number): number;
  /** Uniform integer in [min, max). */
  int(min: number, max: number): number;
  /** True with probability p. */
  bernoulli(p: number): boolean;
  /**
   * An independent stream derived from this generator's seed and `label`. Forks don't depend on
   * how many values the parent has drawn, so adding a draw somewhere doesn't reshuffle everything.
   */
  fork(label: string): Rng;
}

const TWO_POW_26 = 67_108_864;
const TWO_POW_53 = 9_007_199_254_740_992;

const rotl = (x: number, k: number) => (x << k) | (x >>> (32 - k));

/** splitmix32 step: returns [output, nextState]. */
function splitmix32(state: number): [number, number] {
  const next = (state + 0x9e3779b9) | 0;
  let t = next ^ (next >>> 16);
  t = Math.imul(t, 0x21f0aaad);
  t ^= t >>> 15;
  t = Math.imul(t, 0x735a2d97);
  t ^= t >>> 15;
  return [t >>> 0, next];
}

/** FNV-1a over UTF-16 code units. */
function hashString(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** Folds any JS number (including fractions and large values) into 32 bits. */
function hashNumber(seed: number): number {
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, seed);
  const [mixed] = splitmix32(view.getUint32(0) ^ splitmix32(view.getUint32(4))[0]);
  return mixed;
}

class Xoshiro128StarStar implements Rng {
  readonly #seedHash: number;
  #s0: number;
  #s1: number;
  #s2: number;
  #s3: number;
  #spareNormal: number | null = null;

  constructor(seedHash: number, rawState?: readonly [number, number, number, number]) {
    this.#seedHash = seedHash >>> 0;
    let state = this.#seedHash;
    const words: number[] = [];
    for (let i = 0; i < 4; i += 1) {
      const [out, next] = splitmix32(state);
      words.push(rawState?.[i] ?? out);
      state = next;
    }
    this.#s0 = words[0] ?? 0;
    this.#s1 = words[1] ?? 0;
    this.#s2 = words[2] ?? 0;
    this.#s3 = words[3] ?? 0;
    if ((this.#s0 | this.#s1 | this.#s2 | this.#s3) === 0) this.#s0 = 1; // all-zero state is a fixed point
  }

  nextUint32(): number {
    const result = Math.imul(rotl(Math.imul(this.#s1, 5), 7), 9) >>> 0;
    const t = this.#s1 << 9;
    this.#s2 ^= this.#s0;
    this.#s3 ^= this.#s1;
    this.#s1 ^= this.#s2;
    this.#s0 ^= this.#s3;
    this.#s2 ^= t;
    this.#s3 = rotl(this.#s3, 11);
    return result;
  }

  next(): number {
    const high = this.nextUint32() >>> 5;
    const low = this.nextUint32() >>> 6;
    return (high * TWO_POW_26 + low) / TWO_POW_53;
  }

  uniform(min: number, max: number): number {
    return min + (max - min) * this.next();
  }

  normal(mean = 0, sd = 1): number {
    if (this.#spareNormal !== null) {
      const spare = this.#spareNormal;
      this.#spareNormal = null;
      return mean + sd * spare;
    }
    // Box–Muller; 1 - next() is in (0, 1], so the log is finite.
    const radius = Math.sqrt(-2 * Math.log(1 - this.next()));
    const angle = 2 * Math.PI * this.next();
    this.#spareNormal = radius * Math.sin(angle);
    return mean + sd * radius * Math.cos(angle);
  }

  exponential(mean: number): number {
    return -mean * Math.log(1 - this.next());
  }

  int(min: number, max: number): number {
    if (!Number.isInteger(min) || !Number.isInteger(max) || max <= min) {
      throw new RangeError(`int: need integers min < max, got [${String(min)}, ${String(max)})`);
    }
    return min + Math.floor(this.next() * (max - min));
  }

  bernoulli(p: number): boolean {
    return this.next() < p;
  }

  fork(label: string): Rng {
    return new Xoshiro128StarStar(splitmix32(this.#seedHash ^ hashString(label))[0]);
  }
}

export function createRng(seed: number): Rng {
  return new Xoshiro128StarStar(hashNumber(seed));
}

/** Generator with an explicit xoshiro128** state; for checking against reference vectors. */
export function createRngFromState(state: readonly [number, number, number, number]): Rng {
  return new Xoshiro128StarStar(0, state);
}
