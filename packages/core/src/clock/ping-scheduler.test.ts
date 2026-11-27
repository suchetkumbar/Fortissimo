import { describe, expect, it } from 'vitest';
import { PingScheduler } from './ping-scheduler.ts';

/** Steps a fake clock in 1 ms ticks, sending whenever due; pongs come back after `rttMs` (or never). */
function drive(scheduler: PingScheduler, untilMs: number, rttMs: number | null, fromMs = 0) {
  const sentAt: number[] = [];
  const inFlight: { seq: number; arrivesMs: number }[] = [];
  for (let t = fromMs; t <= untilMs; t += 1) {
    for (const p of inFlight.filter((f) => f.arrivesMs === t)) scheduler.onPong(p.seq, t);
    if (scheduler.isDue(t)) {
      const seq = scheduler.onSent(t);
      sentAt.push(t);
      if (rttMs !== null) inFlight.push({ seq, arrivesMs: t + rttMs });
    }
  }
  return sentAt;
}

describe('PingScheduler', () => {
  it('sends nothing before start', () => {
    const s = new PingScheduler();
    expect(s.isDue(0)).toBe(false);
    expect(s.nextDueMs()).toBeNull();
  });

  it('bursts 30 pings 25 ms apart on join, then pings at 2 Hz', () => {
    const s = new PingScheduler();
    s.start(0);
    const sent = drive(s, 3_000, 5);
    expect(sent.slice(0, 30)).toEqual(Array.from({ length: 30 }, (_, i) => i * 25));
    expect(sent.slice(30)).toEqual([1_225, 1_725, 2_225, 2_725]);
  });

  it('numbers pings sequentially', () => {
    const s = new PingScheduler();
    s.start(0);
    expect([s.onSent(0), s.onSent(25), s.onSent(50)]).toEqual([0, 1, 2]);
  });

  it('stops sending while too many pings are unanswered, and resumes when they expire', () => {
    const s = new PingScheduler({ maxOutstanding: 4, outstandingTimeoutMs: 2_000 });
    s.start(0);
    const sent = drive(s, 2_500, null);
    // each expiry frees one slot, so sending resumes at the burst pace as old pings expire
    expect(sent).toEqual([0, 25, 50, 75, 2_000, 2_025, 2_050, 2_075]);
    expect(s.outstanding).toBe(4);
  });

  it('resumes immediately when a late pong arrives', () => {
    const s = new PingScheduler({ maxOutstanding: 2 });
    s.start(0);
    expect(s.onSent(0)).toBe(0);
    s.onSent(25);
    expect(s.isDue(50)).toBe(false);
    s.onPong(0, 300);
    expect(s.isDue(300)).toBe(true);
  });

  it('ignores pongs it never asked for', () => {
    const s = new PingScheduler();
    s.start(0);
    s.onSent(0);
    expect(s.onPong(99, 5)).toBe(false);
    expect(s.onPong(0, 5)).toBe(true);
    expect(s.onPong(0, 6)).toBe(false);
  });

  it('bursts again after a discontinuity such as waking from sleep', () => {
    const s = new PingScheduler();
    s.start(0);
    drive(s, 10_000, 5);
    s.burst(10_001);
    const sent = drive(s, 11_000, 5, 10_001);
    expect(sent.slice(0, 3)).toEqual([10_001, 10_026, 10_051]);
    expect(sent).toHaveLength(30);
  });

  it('reports when the next ping is due, for arming a single timer', () => {
    const s = new PingScheduler();
    s.start(100);
    expect(s.nextDueMs()).toBe(100);
    s.onSent(100);
    expect(s.nextDueMs()).toBe(125);
  });
});
