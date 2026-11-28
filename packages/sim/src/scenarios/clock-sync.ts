import { createRng } from '@fortissimo/core';
import { simulateSyncDevice, type SyncDeviceParams } from '../devices/sync-device.ts';
import type { LinkProfile, NetworkProfile } from '../models/network.ts';
import { NETWORK_PROFILES } from '../models/profiles.ts';
import type { MetricDef, Samples, Scenario, Threshold } from '../scenario.ts';

const DEVICES_PER_SEED = 8;
const DURATION_MS = 120_000;
/** BRIEF: accuracy is judged from 10 s after joining. */
const SETTLED_AFTER_MS = 10_000;
/** BRIEF: drift is judged 60 s after joining (p95), and every device by 90 s (D-024). */
const DRIFT_CHECK_AT_MS = 60_000;
const DRIFT_ALL_DEVICES_AT_MS = 90_000;

/** Device conditions the brief leaves open, chosen on the pessimistic side. */
const DEVICE_ASSUMPTIONS = {
  perfDriftPpmRange: [-100, 100],
  perfResolutionMs: 0.005,
  hostDelays: {
    clientSendMeanMs: 0.1,
    serverReceiveMeanMs: 0.05,
    serverProcessingMeanMs: 0.05,
    serverSendMeanMs: 0.05,
    clientReceiveMeanMs: 0.1,
  },
  timerLatenessMaxMs: 2,
  joinWithinMs: 5_000,
} as const;

function runDevices(network: NetworkProfile, seed: number): Samples {
  const root = createRng(seed).fork(network.name);
  const errorMs: number[] = [];
  const earlyErrorMs: number[] = [];
  const driftErrorPpm: number[] = [];
  const driftErrorLatePpm: number[] = [];
  const within2Sigma: number[] = [];
  const rttMs: number[] = [];
  const resets: number[] = [];

  for (let d = 0; d < DEVICES_PER_SEED; d += 1) {
    const rng = root.fork(`device-${String(d)}`);
    const [driftMin, driftMax] = DEVICE_ASSUMPTIONS.perfDriftPpmRange;
    const params: SyncDeviceParams = {
      network,
      perfOffsetMs: rng.uniform(1e5, 1e8),
      perfDriftPpm: rng.uniform(driftMin, driftMax),
      perfResolutionMs: DEVICE_ASSUMPTIONS.perfResolutionMs,
      joinAtMs: rng.uniform(0, DEVICE_ASSUMPTIONS.joinWithinMs),
      durationMs: DURATION_MS,
      hostDelays: DEVICE_ASSUMPTIONS.hostDelays,
      timerLatenessMaxMs: DEVICE_ASSUMPTIONS.timerLatenessMaxMs,
      probeIntervalMs: 100,
    };
    const result = simulateSyncDevice(params, rng.fork('sim'));
    for (const p of result.probes) {
      if (p.sinceJoinMs >= SETTLED_AFTER_MS) {
        errorMs.push(p.errorMs);
        within2Sigma.push(Math.abs(p.errorMs) <= 2 * p.estimate.offsetUncertaintyMs ? 1 : 0);
      } else if (p.sinceJoinMs >= 2_000) {
        earlyErrorMs.push(p.errorMs);
      }
    }
    const atDriftCheck = result.probes.find((p) => p.sinceJoinMs >= DRIFT_CHECK_AT_MS);
    if (atDriftCheck !== undefined) driftErrorPpm.push(atDriftCheck.driftErrorPpm);
    const atLateCheck = result.probes.find((p) => p.sinceJoinMs >= DRIFT_ALL_DEVICES_AT_MS);
    if (atLateCheck !== undefined) driftErrorLatePpm.push(atLateCheck.driftErrorPpm);
    rttMs.push(...result.rttsMs);
    resets.push(result.resets);
  }
  return { errorMs, earlyErrorMs, driftErrorPpm, driftErrorLatePpm, within2Sigma, rttMs, resets };
}

const commonMetrics: MetricDef[] = [
  { name: 'offset.error.medianAbs', sample: 'errorMs', stat: 'medianAbs', unit: 'ms' },
  { name: 'offset.error.p95Abs', sample: 'errorMs', stat: 'p95Abs', unit: 'ms' },
  { name: 'offset.error.maxAbs', sample: 'errorMs', stat: 'maxAbs', unit: 'ms' },
  { name: 'offset.error.median', sample: 'errorMs', stat: 'median', unit: 'ms' },
  { name: 'offset.error.2-10s.p95Abs', sample: 'earlyErrorMs', stat: 'p95Abs', unit: 'ms' },
  { name: 'drift.error@60s.p95Abs', sample: 'driftErrorPpm', stat: 'p95Abs', unit: 'ppm' },
  { name: 'drift.error@60s.maxAbs', sample: 'driftErrorPpm', stat: 'maxAbs', unit: 'ppm' },
  { name: 'drift.error@90s.maxAbs', sample: 'driftErrorLatePpm', stat: 'maxAbs', unit: 'ppm' },
  { name: 'uncertainty.coverage2σ', sample: 'within2Sigma', stat: 'fraction', unit: '' },
  { name: 'rtt.median', sample: 'rttMs', stat: 'median', unit: 'ms' },
  { name: 'jumpResets.max', sample: 'resets', stat: 'max', unit: '' },
];

function clockScenario(options: {
  name: string;
  description: string;
  network: NetworkProfile;
  ciSeeds: number;
  thresholds: Threshold[];
}): Scenario {
  return {
    name: options.name,
    description: options.description,
    ciSeeds: options.ciSeeds,
    params: {
      network: options.network,
      devicesPerSeed: DEVICES_PER_SEED,
      durationMs: DURATION_MS,
      settledAfterMs: SETTLED_AFTER_MS,
      driftCheckAtMs: DRIFT_CHECK_AT_MS,
      driftAllDevicesAtMs: DRIFT_ALL_DEVICES_AT_MS,
      deviceAssumptions: DEVICE_ASSUMPTIONS,
    },
    metrics: commonMetrics,
    thresholds: options.thresholds,
    run: (seed) => runDevices(options.network, seed),
  };
}

/** No spurious clock-jump resets under normal conditions. */
const noResets: Threshold = { metric: 'jumpResets.max', op: '<=', value: 0 };

export const clockLan = clockScenario({
  name: 'clock-lan',
  description:
    'clock sync on the LAN profile (BRIEF Phase 1: median < 0.5 ms, p95 < 2 ms after 10 s; drift ±5 ppm per D-024)',
  network: NETWORK_PROFILES.lan,
  ciSeeds: 25,
  thresholds: [
    { metric: 'offset.error.medianAbs', op: '<', value: 0.5 },
    { metric: 'offset.error.p95Abs', op: '<', value: 2 },
    // D-024: the brief's "within ±5 ppm after 60 s" read as p95 at 60 s plus every device by 90 s
    { metric: 'drift.error@60s.p95Abs', op: '<=', value: 5 },
    { metric: 'drift.error@90s.maxAbs', op: '<=', value: 5 },
    noResets,
  ],
});

export const clockInternet = clockScenario({
  name: 'clock-internet',
  description: 'clock sync on the internet profile (BRIEF Phase 1: p95 < 10 ms after 10 s)',
  network: NETWORK_PROFILES.internet,
  ciSeeds: 25,
  thresholds: [{ metric: 'offset.error.p95Abs', op: '<', value: 10 }, noResets],
});

/** LAN with the client → server direction 1 ms slower than the return path. */
const asymmetricLan: NetworkProfile = {
  name: 'lan-asymmetric',
  description: 'LAN profile with +1 ms on the uplink',
  up: {
    ...NETWORK_PROFILES.lan.up,
    baseMs: NETWORK_PROFILES.lan.up.baseMs + 1,
  } satisfies LinkProfile,
  down: NETWORK_PROFILES.lan.down,
};

/**
 * Demonstrates the limit of network sync (D-021): path asymmetry shifts the estimate by half the
 * asymmetry, invisibly. Acoustic measurement (Phase 2) removes it. The thresholds check that the
 * simulator shows this bias, not that sync is good.
 */
export const clockAsymmetry = clockScenario({
  name: 'clock-asymmetry',
  description: 'LAN with 1 ms uplink asymmetry: expect a ~+0.5 ms bias no network method can see',
  network: asymmetricLan,
  ciSeeds: 5,
  thresholds: [
    { metric: 'offset.error.median', op: '>', value: 0.35 },
    { metric: 'offset.error.median', op: '<', value: 0.65 },
  ],
});
