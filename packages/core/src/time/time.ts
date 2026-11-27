/**
 * Clock domains (ARCHITECTURE §4). Each has its own branded type so values from different clocks
 * can't be mixed by accident; converting between them only happens through a LinearMap.
 */
declare const clockDomain: unique symbol;
type InDomain<D extends string> = number & { readonly [clockDomain]: D };

/** Authoritative server time, ms (≈ Unix ms, monotonic within a server process). */
export type ServerMs = InDomain<'ServerMs'>;
/** A client's `performance.now()` in the window, ms. */
export type PerfMs = InDomain<'PerfMs'>;
/** A client's `AudioContext.currentTime`, seconds. */
export type AudioSec = InDomain<'AudioSec'>;

export type ClockValue = ServerMs | PerfMs | AudioSec;

export const serverMs = (value: number) => value as ServerMs;
export const perfMs = (value: number) => value as PerfMs;
export const audioSec = (value: number) => value as AudioSec;

export const secToMs = (seconds: number): number => seconds * 1000;
export const msToSec = (milliseconds: number): number => milliseconds / 1000;

/**
 * out = outRef + rate · (in − inRef). Working relative to a reference point keeps full precision for
 * large absolute values such as server time (~1.8e12 ms). `rate` includes any unit change
 * (e.g. 1/1000 for ms → s) and drift (1 + ppm·1e-6).
 */
export interface LinearMap<From extends number, To extends number> {
  readonly inRef: From;
  readonly outRef: To;
  readonly rate: number;
}

export function linearMap<From extends number, To extends number>(
  inRef: From,
  outRef: To,
  rate: number,
): LinearMap<From, To> {
  if (!(Number.isFinite(rate) && rate > 0)) {
    throw new RangeError(`LinearMap rate must be finite and > 0, got ${String(rate)}`);
  }
  return { inRef, outRef, rate };
}

export function identityMap<T extends number>(): LinearMap<T, T> {
  return { inRef: 0 as T, outRef: 0 as T, rate: 1 };
}

export function applyMap<From extends number, To extends number>(
  map: LinearMap<From, To>,
  value: From,
): To {
  return (map.outRef + map.rate * (value - map.inRef)) as To;
}

export function invertMap<From extends number, To extends number>(
  map: LinearMap<From, To>,
): LinearMap<To, From> {
  return { inRef: map.outRef, outRef: map.inRef, rate: 1 / map.rate };
}

/** `second ∘ first`: A → B → C as one map. */
export function composeMaps<A extends number, B extends number, C extends number>(
  first: LinearMap<A, B>,
  second: LinearMap<B, C>,
): LinearMap<A, C> {
  return {
    inRef: first.inRef,
    outRef: applyMap(second, first.outRef),
    rate: first.rate * second.rate,
  };
}
