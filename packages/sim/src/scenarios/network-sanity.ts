import { createRng } from '@fortissimo/core';
import { Link } from '../models/network.ts';
import { NETWORK_PROFILES, type NetworkProfileName } from '../models/profiles.ts';
import type { Samples, Scenario } from '../scenario.ts';
import { EventLoop } from '../world/event-loop.ts';

const DURATION_MS = 10 * 60 * 1000;
const PING_INTERVAL_MS = 500;
const PROFILES: readonly NetworkProfileName[] = ['lan', 'internet'];

/** Ping/pong through the event loop, recording what a client would see. */
function pingPong(profileName: NetworkProfileName, seed: number): Samples {
  const profile = NETWORK_PROFILES[profileName];
  const rng = createRng(seed).fork(profileName);
  const up = new Link(profile.up, rng.fork('up'));
  const down = new Link(profile.down, rng.fork('down'));
  const loop = new EventLoop();
  const rttMs: number[] = [];
  const upMs: number[] = [];
  const downMs: number[] = [];

  const sendPing = () => {
    const sentMs = loop.nowMs;
    loop.at(up.deliveryTime(sentMs), () => {
      const serverMs = loop.nowMs;
      loop.at(down.deliveryTime(serverMs), () => {
        rttMs.push(loop.nowMs - sentMs);
        upMs.push(serverMs - sentMs);
        downMs.push(loop.nowMs - serverMs);
      });
    });
    if (sentMs + PING_INTERVAL_MS < DURATION_MS) loop.after(PING_INTERVAL_MS, sendPing);
  };
  loop.at(0, sendPing);
  loop.runUntil(DURATION_MS + 10_000);

  return {
    [`${profileName}.rttMs`]: rttMs,
    [`${profileName}.upMs`]: upMs,
    [`${profileName}.downMs`]: downMs,
    [`${profileName}.rttOver20`]: rttMs.map((r) => (r > 20 ? 1 : 0)),
  };
}

/**
 * Checks that the network models reproduce the brief's profiles, so later clock-sync results are
 * measured against the conditions the brief specifies.
 */
export const networkSanity: Scenario = {
  name: 'network-sanity',
  description: 'network models match the BRIEF §7 Phase 1 LAN and internet profiles',
  ciSeeds: 3,
  params: { durationMs: DURATION_MS, pingIntervalMs: PING_INTERVAL_MS, profiles: NETWORK_PROFILES },
  metrics: [
    { name: 'lan.rtt.median', sample: 'lan.rttMs', stat: 'median', unit: 'ms' },
    { name: 'lan.rtt.p95', sample: 'lan.rttMs', stat: 'p95', unit: 'ms' },
    { name: 'lan.oneWay.up.median', sample: 'lan.upMs', stat: 'median', unit: 'ms' },
    { name: 'lan.oneWay.down.median', sample: 'lan.downMs', stat: 'median', unit: 'ms' },
    { name: 'lan.spikedRoundTrips', sample: 'lan.rttOver20', stat: 'fraction', unit: '' },
    { name: 'internet.rtt.median', sample: 'internet.rttMs', stat: 'median', unit: 'ms' },
    { name: 'internet.rtt.p95', sample: 'internet.rttMs', stat: 'p95', unit: 'ms' },
  ],
  thresholds: [
    { metric: 'lan.rtt.median', op: '>', value: 4 },
    { metric: 'lan.rtt.median', op: '<', value: 7 },
    // 5% spikes per direction → p = 1 − 0.95² = 0.0975 of round trips. With n = 3600 pooled round
    // trips, σ = √(p(1−p)/n) ≈ 0.005, so ±4σ bounds catch a broken model without being fragile.
    { metric: 'lan.spikedRoundTrips', op: '>', value: 0.0775 },
    { metric: 'lan.spikedRoundTrips', op: '<', value: 0.1175 },
    { metric: 'internet.rtt.median', op: '>', value: 55 },
    { metric: 'internet.rtt.median', op: '<', value: 70 },
  ],
  run: (seed) => Object.assign({}, ...PROFILES.map((p) => pingPong(p, seed))) as Samples,
};
