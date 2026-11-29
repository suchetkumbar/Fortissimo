import type { Scenario } from '../scenario.ts';
import { clockAsymmetry, clockInternet, clockLan } from './clock-sync.ts';
import { networkSanity } from './network-sanity.ts';
import { playbackDrift } from './playback.ts';

/** Every scenario the CLI knows, in the order `pnpm sim list` shows them. */
export const SCENARIOS: readonly Scenario[] = [
  networkSanity,
  clockLan,
  clockInternet,
  clockAsymmetry,
  playbackDrift,
];
