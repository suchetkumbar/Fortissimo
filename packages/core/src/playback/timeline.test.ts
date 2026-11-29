import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  advanceAtTrackEnd,
  applyTransport,
  DEFAULT_LEAD_MS,
  endServerMs,
  leadPolicyMs,
  MAX_LEAD_MS,
  positionAt,
  type QueueTrack,
  type TransportAction,
} from './timeline.ts';
import type { TimelineEpoch } from '../protocol/protocol.ts';
import { quantile } from '../stats/stats.ts';

const A = 'a'.repeat(64);
const B = 'b'.repeat(64);
const queue: QueueTrack[] = [
  { trackId: A, durationSec: 200 },
  { trackId: B, durationSec: 100 },
];
const NOW = 1.8e12;
const ctx = { nowServerMs: NOW, leadMs: 600, queue };

function apply(current: TimelineEpoch | null, action: TransportAction, nowServerMs = NOW) {
  const result = applyTransport(current, action, { ...ctx, nowServerMs });
  if (!result.ok) throw new Error(result.reason);
  return result.epoch;
}

describe('positionAt', () => {
  it('advances in real time while playing, in both directions from the anchor', () => {
    const e: TimelineEpoch = {
      state: 'playing',
      epochId: 1,
      trackId: A,
      anchorServerMs: NOW,
      anchorPositionSec: 10,
    };
    expect(positionAt(e, NOW + 2_500)).toBe(12.5);
    expect(positionAt(e, NOW - 500)).toBe(9.5);
    expect(endServerMs(e, 200)).toBe(NOW + 190_000);
  });

  it('holds still while paused', () => {
    const e: TimelineEpoch = {
      state: 'paused',
      epochId: 1,
      trackId: A,
      atServerMs: NOW,
      positionSec: 42,
    };
    expect(positionAt(e, NOW + 1e6)).toBe(42);
  });
});

describe('applyTransport', () => {
  it('plays the first queued track from 0, effective one lead from now', () => {
    expect(apply(null, { kind: 'play' })).toEqual({
      state: 'playing',
      epochId: 1,
      trackId: A,
      anchorServerMs: NOW + 600,
      anchorPositionSec: 0,
    });
    expect(applyTransport(null, { kind: 'play' }, { ...ctx, queue: [] })).toEqual({
      ok: false,
      reason: 'empty_queue',
    });
  });

  it('pauses at the effective time and resumes from there', () => {
    const play = apply(null, { kind: 'play' });
    const pause = apply(play, { kind: 'pause' }, NOW + 10_000);
    expect(pause).toEqual({
      state: 'paused',
      epochId: 2,
      trackId: A,
      atServerMs: NOW + 10_600,
      positionSec: 10,
    });
    const resume = apply(pause, { kind: 'play' }, NOW + 60_000);
    expect(resume).toMatchObject({
      state: 'playing',
      epochId: 3,
      anchorServerMs: NOW + 60_600,
      anchorPositionSec: 10,
    });
    // positions are continuous across the boundary
    expect(positionAt(play, pause.state === 'paused' ? pause.atServerMs : 0)).toBeCloseTo(10, 9);
  });

  it('ignores pause while paused and play while playing', () => {
    const play = apply(null, { kind: 'play' });
    expect(applyTransport(play, { kind: 'play' }, ctx)).toEqual({ ok: false, reason: 'no_change' });
    const pause = apply(play, { kind: 'pause' });
    expect(applyTransport(pause, { kind: 'pause' }, ctx)).toEqual({
      ok: false,
      reason: 'no_change',
    });
  });

  it('seeks within the track, clamped to its length, keeping the play state', () => {
    const play = apply(null, { kind: 'play' });
    expect(apply(play, { kind: 'seek', positionSec: 50 })).toMatchObject({
      state: 'playing',
      anchorPositionSec: 50,
    });
    expect(apply(play, { kind: 'seek', positionSec: 999 })).toMatchObject({
      anchorPositionSec: 200,
    });
    const pause = apply(play, { kind: 'pause' });
    expect(apply(pause, { kind: 'seek', positionSec: 30 })).toMatchObject({
      state: 'paused',
      positionSec: 30,
      atServerMs: NOW,
    });
  });

  it('skips to the next track, or stops at the end of the last one', () => {
    const play = apply(null, { kind: 'play' });
    expect(apply(play, { kind: 'skip' })).toMatchObject({
      state: 'playing',
      trackId: B,
      anchorPositionSec: 0,
    });
    const onB = apply(null, { kind: 'play', trackId: B });
    expect(apply(onB, { kind: 'skip' })).toMatchObject({
      state: 'paused',
      trackId: B,
      positionSec: 100,
    });
    // and play from the end starts the track over
    const ended = apply(onB, { kind: 'skip' });
    expect(apply(ended, { kind: 'play' })).toMatchObject({
      state: 'playing',
      trackId: B,
      anchorPositionSec: 0,
    });
  });

  it('plays a chosen track, resuming it if it was the paused one', () => {
    const pausedOnA: TimelineEpoch = {
      state: 'paused',
      epochId: 4,
      trackId: A,
      atServerMs: NOW,
      positionSec: 77,
    };
    expect(apply(pausedOnA, { kind: 'play', trackId: A })).toMatchObject({
      anchorPositionSec: 77,
      epochId: 5,
    });
    expect(apply(pausedOnA, { kind: 'play', trackId: B })).toMatchObject({
      trackId: B,
      anchorPositionSec: 0,
    });
    expect(apply(pausedOnA, { kind: 'play', trackId: B, positionSec: 12 })).toMatchObject({
      anchorPositionSec: 12,
    });
    expect(applyTransport(pausedOnA, { kind: 'play', trackId: 'c'.repeat(64) }, ctx)).toEqual({
      ok: false,
      reason: 'unknown_track',
    });
  });

  it('always increases the epoch id and never yields a position outside the track', () => {
    const actions = fc.oneof(
      fc.record({ kind: fc.constant('play' as const) }),
      fc.record({ kind: fc.constant('pause' as const) }),
      fc.record({
        kind: fc.constant('seek' as const),
        positionSec: fc.double({ min: 0, max: 1_000, noNaN: true }),
      }),
      fc.record({ kind: fc.constant('skip' as const) }),
      fc.record({ kind: fc.constant('play' as const), trackId: fc.constantFrom(A, B) }),
    );
    fc.assert(
      fc.property(
        fc.array(fc.tuple(actions, fc.integer({ min: 0, max: 300_000 })), { maxLength: 30 }),
        (steps) => {
          let epoch: TimelineEpoch | null = null;
          let now = NOW;
          for (const [action, gap] of steps) {
            now += gap;
            const result = applyTransport(epoch, action, { ...ctx, nowServerMs: now });
            if (!result.ok) continue;
            expect(result.epoch.epochId).toBe((epoch?.epochId ?? 0) + 1);
            const duration =
              queue.find((t) => t.trackId === result.epoch.trackId)?.durationSec ?? NaN;
            const pos =
              result.epoch.state === 'playing'
                ? result.epoch.anchorPositionSec
                : result.epoch.positionSec;
            expect(pos).toBeGreaterThanOrEqual(0);
            expect(pos).toBeLessThanOrEqual(duration);
            epoch = result.epoch;
          }
        },
      ),
    );
  });
});

describe('advanceAtTrackEnd', () => {
  it('starts the next track exactly at the end (gapless), then stops after the last', () => {
    const play = apply(null, { kind: 'play', positionSec: 190 });
    const end = NOW + 600 + 10_000;
    expect(advanceAtTrackEnd(play, queue, end - 1)).toBeNull();
    const next = advanceAtTrackEnd(play, queue, end + 250);
    expect(next).toEqual({
      state: 'playing',
      epochId: 2,
      trackId: B,
      anchorServerMs: end,
      anchorPositionSec: 0,
    });
    if (next === null) return;
    const stop = advanceAtTrackEnd(next, queue, end + 100_000);
    expect(stop).toEqual({
      state: 'paused',
      epochId: 3,
      trackId: B,
      atServerMs: end + 100_000,
      positionSec: 100,
    });
    expect(advanceAtTrackEnd(stop, queue, end + 1e6)).toBeNull();
  });
});

describe('leadPolicyMs', () => {
  it('is 600 ms on a quiet LAN', () => {
    expect(leadPolicyMs([5, 6, 7], [0, 0])).toBe(DEFAULT_LEAD_MS);
    expect(leadPolicyMs([], [])).toBe(DEFAULT_LEAD_MS);
  });

  it('grows with high-percentile RTT and the largest correction, up to a cap', () => {
    const rtts = [...Array.from({ length: 19 }, () => 20), 400];
    expect(leadPolicyMs(rtts, [0, 300, -100])).toBe(Math.ceil(quantile(rtts, 0.95) + 300 + 300));
    expect(leadPolicyMs([20_000], [2_000])).toBe(MAX_LEAD_MS);
    expect(leadPolicyMs([Number.NaN, 10], [Number.NaN])).toBe(DEFAULT_LEAD_MS);
  });
});
