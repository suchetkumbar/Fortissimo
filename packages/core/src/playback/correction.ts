import { clamp } from '../math/clamp.ts';

/**
 * Correction controller (ARCHITECTURE §4.6). Input: the position error e (seconds; > 0 = this
 * device is ahead of the shared timeline) measured every few hundred ms. Output: a playback-rate
 * trim within ±0.05 % (inaudible: under 1 cent), or a re-seek with a short crossfade when the
 * error is too large to trim away quietly.
 *
 * Plant: de/dt = audioDrift + trim. PI control trim = −(kp·e + ki·∫e) removes a constant drift
 * with zero steady-state error; with kp = 0.1/s and ki = 0.002/s² the loop is slightly
 * overdamped with a ~20 s time constant, so measurement noise barely moves the rate.
 */

export interface CorrectionConfig {
  readonly maxTrim: number;
  readonly kpPerSec: number;
  readonly kiPerSec2: number;
  /** Largest rate change per second of playback (smooth pitch). */
  readonly slewPerSec: number;
  /** Errors smaller than this are treated as zero. */
  readonly deadbandSec: number;
  /** Re-seek above this error… */
  readonly reseekAboveSec: number;
  /** …but within this long after a re-seek, only for errors above `reseekAboveSec × 3` (hysteresis). */
  readonly reseekHoldSec: number;
}

export const DEFAULT_CORRECTION: CorrectionConfig = {
  maxTrim: 5e-4,
  kpPerSec: 0.1,
  kiPerSec2: 0.002,
  slewPerSec: 2e-4,
  deadbandSec: 0.0005,
  reseekAboveSec: 0.02,
  reseekHoldSec: 2,
};

export interface CorrectionState {
  /** Current playback rate (1 = nominal). */
  readonly rate: number;
  readonly integralSec2: number;
  /** Controller time of the last re-seek, if any. */
  readonly lastReseekSec: number | null;
  readonly lastStepSec: number | null;
}

export const INITIAL_CORRECTION: CorrectionState = {
  rate: 1,
  integralSec2: 0,
  lastReseekSec: null,
  lastStepSec: null,
};

export type CorrectionDecision =
  | { readonly kind: 'rate'; readonly rate: number }
  /** Jump the playhead by `byPositionSec` (crossfaded) and continue at `rate`. */
  | { readonly kind: 'reseek'; readonly byPositionSec: number; readonly rate: number };

export interface CorrectionStep {
  readonly state: CorrectionState;
  readonly decision: CorrectionDecision;
}

/** One controller update at controller time `nowSec` (any monotonic seconds) with error `errorSec`. */
export function correctionStep(
  state: CorrectionState,
  errorSec: number,
  nowSec: number,
  config: CorrectionConfig = DEFAULT_CORRECTION,
): CorrectionStep {
  if (!Number.isFinite(errorSec)) {
    return {
      state: { ...state, lastStepSec: nowSec },
      decision: { kind: 'rate', rate: state.rate },
    };
  }
  const dtSec = state.lastStepSec === null ? 0 : clamp(nowSec - state.lastStepSec, 0, 1);

  const sinceReseek = state.lastReseekSec === null ? Infinity : nowSec - state.lastReseekSec;
  const threshold =
    sinceReseek < config.reseekHoldSec ? 3 * config.reseekAboveSec : config.reseekAboveSec;
  if (Math.abs(errorSec) > threshold) {
    // Jump to the target; keep the integral (it carries the learned drift), restart the rate from it.
    const rate = 1 + clamp(-config.kiPerSec2 * state.integralSec2, -config.maxTrim, config.maxTrim);
    return {
      state: { rate, integralSec2: state.integralSec2, lastReseekSec: nowSec, lastStepSec: nowSec },
      decision: { kind: 'reseek', byPositionSec: -errorSec, rate },
    };
  }

  const e = Math.sign(errorSec) * Math.max(0, Math.abs(errorSec) - config.deadbandSec);
  const proportional = -config.kpPerSec * e;
  let integral = state.integralSec2 + e * dtSec;
  // anti-windup: never let the integral term alone exceed the trim range
  const integralLimit = config.maxTrim / config.kiPerSec2;
  integral = clamp(integral, -integralLimit, integralLimit);
  let trim = proportional - config.kiPerSec2 * integral;
  if (Math.abs(trim) > config.maxTrim) {
    // saturated: undo this step's integration if it pushed further into saturation
    if (Math.sign(e) === Math.sign(-trim)) integral = state.integralSec2;
    trim = clamp(trim, -config.maxTrim, config.maxTrim);
  }
  const wanted = 1 + trim;
  const maxChange = config.slewPerSec * dtSec;
  const rate = clamp(wanted, state.rate - maxChange, state.rate + maxChange);
  return {
    state: {
      rate,
      integralSec2: integral,
      lastReseekSec: state.lastReseekSec,
      lastStepSec: nowSec,
    },
    decision: { kind: 'rate', rate },
  };
}
