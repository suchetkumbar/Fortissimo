import type { TimelineEpoch } from '../protocol/protocol.ts';
import {
  applyMap,
  invertMap,
  type AudioSec,
  type LinearMap,
  type PerfMs,
  type ServerMs,
} from '../time/time.ts';
import { positionAt, type PlayingEpoch } from './timeline.ts';

/**
 * Scheduling rule and position error (ARCHITECTURE §4.5, §4.6), shared by every player. All
 * maps are the device's current estimates; C is the acoustic correction (> 0: sounds late, so it
 * plays early).
 */

export interface PlaybackMaps {
  /** syncMap: P → S. */
  readonly sync: LinearMap<PerfMs, ServerMs>;
  /** present: A → P. */
  readonly present: LinearMap<AudioSec, PerfMs>;
  readonly correctionMs: number;
}

/** Server time at which the frame rendered at audio time A is heard: syncMap(present(A) + C). */
export function heardAtServerMs(maps: PlaybackMaps, audioSec: number): number {
  const p = applyMap(maps.present, audioSec as AudioSec) + maps.correctionMs;
  return applyMap(maps.sync, p as PerfMs);
}

/** Audio time to render so that it is heard at server time T: present⁻¹(syncMap⁻¹(T) − C). */
export function audioSecForServerMs(maps: PlaybackMaps, serverMs: number): number {
  const p = applyMap(invertMap(maps.sync), serverMs as ServerMs) - maps.correctionMs;
  return applyMap(invertMap(maps.present), p as PerfMs);
}

export interface StartPlan {
  /** Audio time at which to start rendering. */
  readonly atAudioSec: number;
  /** Track position (canonical seconds; the player adds its decode offset) at that moment. */
  readonly positionSec: number;
  /** True when the epoch had already started: we join part-way (late join, recovery). */
  readonly late: boolean;
}

/**
 * When and where to start rendering a playing epoch. If its start is already past (or closer
 * than `guardSec`), start at the next safe audio time and advance the position by as much.
 * Null when the track would already be over.
 */
export function planStart(
  epoch: PlayingEpoch,
  maps: PlaybackMaps,
  nowAudioSec: number,
  guardSec: number,
  durationSec: number,
): StartPlan | null {
  const ideal = audioSecForServerMs(maps, epoch.anchorServerMs);
  const earliest = nowAudioSec + guardSec;
  const plan =
    ideal >= earliest
      ? { atAudioSec: ideal, positionSec: epoch.anchorPositionSec, late: false }
      : {
          atAudioSec: earliest,
          positionSec: positionAt(epoch, heardAtServerMs(maps, earliest)),
          late: true,
        };
  return plan.positionSec >= durationSec ? null : plan;
}

/**
 * e(A) = renderedPosition(A) − timeline.positionAt(syncMap(present(A) + C)), seconds;
 * > 0 means this device is ahead.
 */
export function positionErrorSec(
  epoch: TimelineEpoch,
  maps: PlaybackMaps,
  audioSec: number,
  renderedPositionSec: number,
): number {
  return renderedPositionSec - positionAt(epoch, heardAtServerMs(maps, audioSec));
}
