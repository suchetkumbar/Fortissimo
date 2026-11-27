import { describe, expect, it } from 'vitest';
import { EventLoop } from './event-loop.ts';

describe('EventLoop', () => {
  it('runs events in time order and advances the clock', () => {
    const loop = new EventLoop();
    const seen: string[] = [];
    loop.at(30, () => seen.push(`c@${String(loop.nowMs)}`));
    loop.at(10, () => seen.push(`a@${String(loop.nowMs)}`));
    loop.at(20, () => seen.push(`b@${String(loop.nowMs)}`));
    loop.runUntil(100);
    expect(seen).toEqual(['a@10', 'b@20', 'c@30']);
    expect(loop.nowMs).toBe(100);
  });

  it('runs simultaneous events in scheduling order', () => {
    const loop = new EventLoop();
    const seen: number[] = [];
    for (let i = 0; i < 50; i += 1) loop.at(5, () => seen.push(i));
    loop.runUntil(5);
    expect(seen).toEqual(Array.from({ length: 50 }, (_, i) => i));
  });

  it('lets events schedule more events, and stops at the end time', () => {
    const loop = new EventLoop();
    const ticks: number[] = [];
    const tick = () => {
      ticks.push(loop.nowMs);
      loop.after(10, tick);
    };
    loop.at(0, tick);
    const ran = loop.runUntil(35);
    expect(ticks).toEqual([0, 10, 20, 30]);
    expect(ran).toBe(4);
    expect(loop.pending).toBe(1);
  });

  it('refuses to schedule in the past', () => {
    const loop = new EventLoop();
    loop.runUntil(50);
    expect(() => {
      loop.at(49, () => undefined);
    }).toThrow(RangeError);
    expect(() => {
      loop.after(-1, () => undefined);
    }).toThrow(RangeError);
  });

  it('handles many events with a correct heap order', () => {
    const loop = new EventLoop();
    const times = Array.from({ length: 2_000 }, (_, i) => (i * 7919) % 1_000);
    const seen: number[] = [];
    for (const t of times) loop.at(t, () => seen.push(t));
    loop.runUntil(1_000);
    expect(seen).toEqual([...times].sort((a, b) => a - b));
  });
});
