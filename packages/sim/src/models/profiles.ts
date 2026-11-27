import type { LinkProfile, NetworkProfile } from './network.ts';

/**
 * Network profiles from BRIEF §7 Phase 1 acceptance criteria.
 * "RTT ~5 ms, jitter σ 2 ms" is modelled as a symmetric 1.25 ms base per direction plus
 * half-normal queueing delay with scale 2 ms per direction (median RTT ≈ 5.3 ms). Asymmetry is not
 * in the brief's profiles; scenarios add it explicitly where they study its bias.
 */
const lanLink: LinkProfile = {
  baseMs: 1.25,
  jitter: { kind: 'halfNormal', scaleMs: 2 },
  spikeProbability: 0.05,
  spikeMs: 20,
  lossProbability: 0,
  retransmitMs: 0,
};

const internetLink: LinkProfile = {
  baseMs: 25,
  jitter: { kind: 'halfNormal', scaleMs: 8 },
  spikeProbability: 0,
  spikeMs: 0,
  lossProbability: 0,
  retransmitMs: 0,
};

export const NETWORK_PROFILES = {
  lan: {
    name: 'lan',
    description: 'RTT ~5 ms, jitter σ 2 ms, 5% one-way spikes of +20 ms',
    up: lanLink,
    down: lanLink,
  },
  internet: {
    name: 'internet',
    description: 'RTT ~60 ms, jitter σ 8 ms',
    up: internetLink,
    down: internetLink,
  },
} as const satisfies Record<string, NetworkProfile>;

export type NetworkProfileName = keyof typeof NETWORK_PROFILES;
