import type { TimelineEpoch } from '../protocol/protocol.ts';
import { quantile } from '../stats/stats.ts';

/**
 * The shared timeline (ARCHITECTURE §4.7): the server owns a sequence of self-contained epochs;
 * every transport action creates a new one that takes effect `leadMs` in the future, so every
 * device hears of it before it starts. Pure functions; the server keeps the state.
 */

export type PlayingEpoch = Extract<TimelineEpoch, { state: 'playing' }>;
export type PausedEpoch = Extract<TimelineEpoch, { state: 'paused' }>;

export interface QueueTrack {
  readonly trackId: string;
  readonly durationSec: number;
}

export type TransportAction =
  | {
      readonly kind: 'play';
      readonly trackId?: string | undefined;
      readonly positionSec?: number | undefined;
    }
  | { readonly kind: 'pause' }
  | { readonly kind: 'seek'; readonly positionSec: number }
  | { readonly kind: 'skip' };

export interface TransportContext {
  readonly nowServerMs: number;
  readonly leadMs: number;
  readonly queue: readonly QueueTrack[];
}

export type TransportResult =
  | { readonly ok: true; readonly epoch: TimelineEpoch }
  | { readonly ok: false; readonly reason: 'empty_queue' | 'unknown_track' | 'no_change' };

/**
 * Track position (seconds) at server time T. For a playing epoch this extrapolates in both
 * directions: before the anchor it is less than anchorPositionSec (the device is still waiting).
 * A paused epoch holds its position from atServerMs on.
 */
export function positionAt(epoch: TimelineEpoch, serverMs: number): number {
  return epoch.state === 'playing'
    ? epoch.anchorPositionSec + (serverMs - epoch.anchorServerMs) / 1000
    : epoch.positionSec;
}

/** Server time at which a playing epoch reaches the end of its track. */
export function endServerMs(epoch: PlayingEpoch, durationSec: number): number {
  return epoch.anchorServerMs + (durationSec - epoch.anchorPositionSec) * 1000;
}

const clampPosition = (positionSec: number, durationSec: number) =>
  Math.min(Math.max(0, positionSec), durationSec);

/** Applies a host's transport action to the current epoch (null before anything played). */
export function applyTransport(
  current: TimelineEpoch | null,
  action: TransportAction,
  ctx: TransportContext,
): TransportResult {
  const epochId = (current?.epochId ?? 0) + 1;
  const effectiveMs = ctx.nowServerMs + ctx.leadMs;
  const find = (trackId: string) => ctx.queue.find((t) => t.trackId === trackId);
  const currentTrack = current === null ? undefined : find(current.trackId);
  const playing = (trackId: string, positionSec: number, durationSec: number): TransportResult => ({
    ok: true,
    epoch: {
      state: 'playing',
      epochId,
      trackId,
      anchorServerMs: effectiveMs,
      anchorPositionSec: clampPosition(positionSec, durationSec),
    },
  });
  const paused = (
    trackId: string,
    positionSec: number,
    durationSec: number,
    atServerMs: number,
  ): TransportResult => ({
    ok: true,
    epoch: {
      state: 'paused',
      epochId,
      trackId,
      atServerMs,
      positionSec: clampPosition(positionSec, durationSec),
    },
  });

  switch (action.kind) {
    case 'play': {
      if (action.trackId !== undefined) {
        const track = find(action.trackId);
        if (track === undefined) return { ok: false, reason: 'unknown_track' };
        const sameTrack = current?.trackId === track.trackId;
        const resumeAt = sameTrack && current.state === 'paused' ? current.positionSec : 0;
        return playing(track.trackId, action.positionSec ?? resumeAt, track.durationSec);
      }
      if (current !== null && currentTrack !== undefined) {
        if (current.state === 'playing' && action.positionSec === undefined)
          return { ok: false, reason: 'no_change' };
        const from = action.positionSec ?? positionAt(current, effectiveMs);
        // resuming at the very end starts the track over
        const start = from >= currentTrack.durationSec ? 0 : from;
        return playing(currentTrack.trackId, start, currentTrack.durationSec);
      }
      const first = ctx.queue[0];
      if (first === undefined) return { ok: false, reason: 'empty_queue' };
      return playing(first.trackId, action.positionSec ?? 0, first.durationSec);
    }
    case 'pause': {
      if (current?.state !== 'playing' || currentTrack === undefined)
        return { ok: false, reason: 'no_change' };
      return paused(
        current.trackId,
        positionAt(current, effectiveMs),
        currentTrack.durationSec,
        effectiveMs,
      );
    }
    case 'seek': {
      if (current === null || currentTrack === undefined) return { ok: false, reason: 'no_change' };
      return current.state === 'playing'
        ? playing(current.trackId, action.positionSec, currentTrack.durationSec)
        : paused(current.trackId, action.positionSec, currentTrack.durationSec, ctx.nowServerMs);
    }
    case 'skip': {
      if (current === null) return { ok: false, reason: 'no_change' };
      const index = ctx.queue.findIndex((t) => t.trackId === current.trackId);
      const next = ctx.queue[index + 1];
      if (next === undefined) {
        if (currentTrack === undefined) return { ok: false, reason: 'no_change' };
        // nothing after this track: stop at its end
        return paused(
          current.trackId,
          currentTrack.durationSec,
          currentTrack.durationSec,
          effectiveMs,
        );
      }
      return current.state === 'playing'
        ? playing(next.trackId, 0, next.durationSec)
        : paused(next.trackId, 0, next.durationSec, ctx.nowServerMs);
    }
  }
}

/**
 * When a playing epoch reaches the end of its track: the next track starts exactly then (gapless),
 * or playback pauses at the end. Returns null while the track is still playing.
 */
export function advanceAtTrackEnd(
  current: TimelineEpoch | null,
  queue: readonly QueueTrack[],
  nowServerMs: number,
): TimelineEpoch | null {
  if (current?.state !== 'playing') return null;
  const index = queue.findIndex((t) => t.trackId === current.trackId);
  const track = queue[index];
  if (track === undefined) return null;
  const endMs = endServerMs(current, track.durationSec);
  if (nowServerMs < endMs) return null;
  const next = queue[index + 1];
  const epochId = current.epochId + 1;
  return next === undefined
    ? {
        state: 'paused',
        epochId,
        trackId: track.trackId,
        atServerMs: endMs,
        positionSec: track.durationSec,
      }
    : {
        state: 'playing',
        epochId,
        trackId: next.trackId,
        anchorServerMs: endMs,
        anchorPositionSec: 0,
      };
}

export const DEFAULT_LEAD_MS = 600;
export const MAX_LEAD_MS = 5_000;
/** Scheduling slack on top of the network and correction terms (event-loop and render quanta). */
const LEAD_MARGIN_MS = 300;

/**
 * Lead for new epochs (§4.7): at least 600 ms, raised to the room's 95th-percentile RTT plus the
 * largest positive acoustic correction (a device with C = 300 ms starts 300 ms early) plus margin.
 */
export function leadPolicyMs(rttsMs: readonly number[], correctionsMs: readonly number[]): number {
  const finite = rttsMs.filter((r) => Number.isFinite(r) && r >= 0);
  const rttP95 = finite.length === 0 ? 0 : quantile(finite, 0.95);
  const earliest = Math.max(0, ...correctionsMs.filter(Number.isFinite));
  return Math.min(
    MAX_LEAD_MS,
    Math.max(DEFAULT_LEAD_MS, Math.ceil(rttP95 + earliest + LEAD_MARGIN_MS)),
  );
}
