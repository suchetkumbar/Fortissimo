import { createRng, median, quantile } from '@fortissimo/core';
import { describe, expect, it } from 'vitest';
import { Link, type LinkProfile } from './network.ts';
import { NETWORK_PROFILES } from './profiles.ts';

const quiet: LinkProfile = {
  baseMs: 10,
  jitter: { kind: 'none' },
  spikeProbability: 0,
  spikeMs: 0,
  lossProbability: 0,
  retransmitMs: 0,
};

const sendMany = (profile: LinkProfile, count: number, spacingMs: number, seed = 1) => {
  const link = new Link(profile, createRng(seed));
  return Array.from({ length: count }, (_, i) => {
    const sentMs = i * spacingMs;
    return link.deliveryTime(sentMs) - sentMs;
  });
};

describe('Link', () => {
  it('delivers after exactly the base latency without jitter', () => {
    expect(sendMany(quiet, 5, 100)).toEqual([10, 10, 10, 10, 10]);
  });

  it('adds non-negative half-normal jitter with the configured scale', () => {
    const delays = sendMany({ ...quiet, jitter: { kind: 'halfNormal', scaleMs: 2 } }, 20_000, 50);
    expect(Math.min(...delays)).toBeGreaterThanOrEqual(10);
    // median of |N(0, 2)| is 2 · 0.6745
    expect(median(delays) - 10).toBeCloseTo(2 * 0.6745, 1);
  });

  it('adds spikes at the configured rate', () => {
    const delays = sendMany({ ...quiet, spikeProbability: 0.05, spikeMs: 20 }, 20_000, 100);
    const spiked = delays.filter((d) => d >= 30).length / delays.length;
    expect(spiked).toBeCloseTo(0.05, 2);
  });

  it('turns loss into retransmission delay, like TCP, instead of dropping', () => {
    const delays = sendMany({ ...quiet, lossProbability: 0.02, retransmitMs: 200 }, 20_000, 1_000);
    expect(delays.every((d) => Number.isFinite(d))).toBe(true);
    expect(delays.filter((d) => d >= 210).length / delays.length).toBeCloseTo(0.02, 2);
  });

  it('never reorders messages (head-of-line blocking)', () => {
    const link = new Link({ ...quiet, spikeProbability: 0.3, spikeMs: 50 }, createRng(3));
    let previous = -Infinity;
    for (let i = 0; i < 2_000; i += 1) {
      const delivered = link.deliveryTime(i * 2);
      expect(delivered).toBeGreaterThanOrEqual(previous);
      previous = delivered;
    }
  });

  it('rejects sends that go back in time', () => {
    const link = new Link(quiet, createRng(1));
    link.deliveryTime(100);
    expect(() => link.deliveryTime(99)).toThrow(RangeError);
  });
});

describe('network profiles (BRIEF §7 Phase 1)', () => {
  const roundTrips = (name: keyof typeof NETWORK_PROFILES) => {
    const profile = NETWORK_PROFILES[name];
    const rng = createRng(5);
    const up = new Link(profile.up, rng.fork('up'));
    const down = new Link(profile.down, rng.fork('down'));
    return Array.from({ length: 20_000 }, (_, i) => {
      const sentMs = i * 500;
      return down.deliveryTime(up.deliveryTime(sentMs)) - sentMs;
    });
  };

  it('LAN: RTT around 5 ms with one-way +20 ms spikes', () => {
    const rtts = roundTrips('lan');
    expect(median(rtts)).toBeGreaterThan(4);
    expect(median(rtts)).toBeLessThan(7);
    // a spike in either direction: 1 − 0.95² ≈ 9.75%
    expect(rtts.filter((r) => r > 20).length / rtts.length).toBeCloseTo(0.0975, 2);
  });

  it('internet: RTT around 60 ms', () => {
    const rtts = roundTrips('internet');
    expect(median(rtts)).toBeGreaterThan(55);
    expect(median(rtts)).toBeLessThan(70);
    expect(quantile(rtts, 0.95)).toBeLessThan(100);
  });
});
