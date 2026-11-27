/**
 * Simulated clocks. "True time" is the simulator's own timeline in ms; every device clock (server,
 * performance.now(), AudioContext.currentTime) is a linear function of it plus quantization.
 */
export interface ClockParams {
  /** Reading at true time 0, in ms. */
  readonly offsetMs: number;
  /** Rate error relative to true time: +80 means the clock gains 80 µs per second. */
  readonly driftPpm: number;
  /** Readings are rounded down to a multiple of this (0 = exact). */
  readonly resolutionMs: number;
}

export class ClockModel {
  readonly params: ClockParams;
  readonly #rate: number;

  constructor(params: ClockParams) {
    if (!(params.resolutionMs >= 0)) {
      throw new RangeError(`resolutionMs must be ≥ 0, got ${String(params.resolutionMs)}`);
    }
    this.params = params;
    this.#rate = 1 + params.driftPpm * 1e-6;
  }

  /** Unquantized local time at a true time. */
  exact(trueMs: number): number {
    return this.params.offsetMs + this.#rate * trueMs;
  }

  /** What software on the device would read at a true time. */
  read(trueMs: number): number {
    const value = this.exact(trueMs);
    const step = this.params.resolutionMs;
    return step === 0 ? value : Math.floor(value / step) * step;
  }

  /** True time at which the unquantized clock shows `localMs`. */
  trueTimeAt(localMs: number): number {
    return (localMs - this.params.offsetMs) / this.#rate;
  }
}

/**
 * An AudioContext clock in ms: 0 when the context starts, advancing in whole render quanta
 * (`currentTime` only changes once per quantum), with the sound card's own drift.
 */
export function audioClockModel(options: {
  readonly startTrueMs: number;
  readonly sampleRateHz: number;
  readonly driftPpm: number;
  readonly renderQuantumFrames?: number;
}): ClockModel {
  const rate = 1 + options.driftPpm * 1e-6;
  const quantumFrames = options.renderQuantumFrames ?? 128;
  return new ClockModel({
    offsetMs: -rate * options.startTrueMs,
    driftPpm: options.driftPpm,
    resolutionMs: (quantumFrames / options.sampleRateHz) * 1000,
  });
}
