import {
  applyMap,
  correctionStep,
  createRng,
  INITIAL_CORRECTION,
  perfMs,
  positionAt,
  type CorrectionState,
  type TimelineEpoch,
} from '@fortissimo/core';
import { SERVER_CLOCK, simulateSyncDevice, type SyncDeviceParams } from '../devices/sync-device.ts';
import { ClockModel } from '../models/clock.ts';
import { NETWORK_PROFILES } from '../models/profiles.ts';
import type { Samples, Scenario } from '../scenario.ts';

/**
 * playback-drift (M11.3): every device runs the real clock sync, then plays a 10-minute track on
 * an audio clock that drifts ±80 ppm, steered by the real correction controller from its own
 * estimate of the shared timeline. The metric is the *true* position error (against true server
 * time), i.e. how far apart devices would sound, excluding acoustic latency (Phase 2's job).
 */

const DEVICES_PER_SEED = 8;
const TRACK_SEC = 600;
/** Playback starts this long after the first device could join (sync has settled). */
const START_AFTER_MS = 15_000;
const CONTROL_INTERVAL_MS = 250;

const ASSUMPTIONS = {
  audioDriftPpmRange: [-80, 80],
  perfDriftPpmRange: [-100, 100],
  /** Jitter of the presentation map (AAudio timestamps / getOutputTimestamp), 1σ. */
  presentationJitterMs: 0.1,
  joinWithinMs: 5_000,
} as const;

function runDevices(seed: number): Samples {
  const root = createRng(seed).fork('playback-drift');
  const startTrueMs = START_AFTER_MS;
  const epoch: TimelineEpoch = {
    state: 'playing',
    epochId: 1,
    trackId: 'a'.repeat(64),
    anchorServerMs: SERVER_CLOCK.exact(startTrueMs),
    anchorPositionSec: 0,
  };
  const errorMs: number[] = [];
  const settledErrorMs: number[] = [];
  const trimPpm: number[] = [];
  const reseeks: number[] = [];

  for (let d = 0; d < DEVICES_PER_SEED; d += 1) {
    const rng = root.fork(`device-${String(d)}`);
    const [perfMin, perfMax] = ASSUMPTIONS.perfDriftPpmRange;
    const [audioMin, audioMax] = ASSUMPTIONS.audioDriftPpmRange;
    const params: SyncDeviceParams = {
      network: NETWORK_PROFILES.lan,
      perfOffsetMs: rng.uniform(1e5, 1e8),
      perfDriftPpm: rng.uniform(perfMin, perfMax),
      perfResolutionMs: 0.005,
      joinAtMs: rng.uniform(0, ASSUMPTIONS.joinWithinMs),
      durationMs: startTrueMs + TRACK_SEC * 1000 + 1_000,
      hostDelays: {
        clientSendMeanMs: 0.1,
        serverReceiveMeanMs: 0.05,
        serverProcessingMeanMs: 0.05,
        serverSendMeanMs: 0.05,
        clientReceiveMeanMs: 0.1,
      },
      timerLatenessMaxMs: 2,
      probeIntervalMs: CONTROL_INTERVAL_MS,
    };
    const sync = simulateSyncDevice(params, rng.fork('sync'));
    const perf = new ClockModel({
      offsetMs: params.perfOffsetMs,
      driftPpm: params.perfDriftPpm,
      resolutionMs: 0,
    });
    const audioRate = 1 + rng.uniform(audioMin, audioMax) * 1e-6;
    const noise = rng.fork('present');

    let state: CorrectionState = INITIAL_CORRECTION;
    let positionSec: number | null = null;
    let lastTrueMs = 0;
    let deviceReseeks = 0;
    for (const probe of sync.probes) {
      const trueMs = params.joinAtMs + probe.sinceJoinMs;
      const estimatedServerMs = applyMap(probe.estimate.map, perfMs(perf.exact(trueMs)));
      const target = positionAt(epoch, estimatedServerMs);
      if (positionSec === null) {
        if (target < 0) continue;
        // start: the device begins output where it believes the timeline is
        positionSec = target + noise.normal(0, ASSUMPTIONS.presentationJitterMs) / 1000;
      } else {
        positionSec += ((trueMs - lastTrueMs) / 1000) * audioRate * state.rate;
      }
      lastTrueMs = trueMs;
      if (positionSec >= TRACK_SEC) break;

      const measured =
        positionSec - target + noise.normal(0, ASSUMPTIONS.presentationJitterMs) / 1000;
      const out = correctionStep(state, measured, trueMs / 1000);
      state = out.state;
      if (out.decision.kind === 'reseek') {
        positionSec += out.decision.byPositionSec;
        deviceReseeks += 1;
      }
      const trueErrorMs = (positionSec - positionAt(epoch, SERVER_CLOCK.exact(trueMs))) * 1000;
      errorMs.push(trueErrorMs);
      if (trueMs - startTrueMs >= 30_000) settledErrorMs.push(trueErrorMs);
      trimPpm.push((state.rate - 1) * 1e6);
    }
    reseeks.push(deviceReseeks);
  }
  return { errorMs, settledErrorMs, trimPpm, reseeks };
}

export const playbackDrift: Scenario = {
  name: 'playback-drift',
  description:
    '10-minute track on the LAN, audio clocks ±80 ppm, real sync + correction controller (M11.3: p95 position error < 2 ms)',
  ciSeeds: 5,
  params: {
    network: NETWORK_PROFILES.lan,
    devicesPerSeed: DEVICES_PER_SEED,
    trackSec: TRACK_SEC,
    startAfterMs: START_AFTER_MS,
    controlIntervalMs: CONTROL_INTERVAL_MS,
    assumptions: ASSUMPTIONS,
  },
  metrics: [
    { name: 'position.error.p95Abs', sample: 'errorMs', stat: 'p95Abs', unit: 'ms' },
    { name: 'position.error.maxAbs', sample: 'errorMs', stat: 'maxAbs', unit: 'ms' },
    { name: 'position.error.median', sample: 'errorMs', stat: 'median', unit: 'ms' },
    {
      name: 'position.error.after30s.p95Abs',
      sample: 'settledErrorMs',
      stat: 'p95Abs',
      unit: 'ms',
    },
    { name: 'rate.trim.maxAbs', sample: 'trimPpm', stat: 'maxAbs', unit: 'ppm' },
    { name: 'reseeks.max', sample: 'reseeks', stat: 'max', unit: '' },
  ],
  thresholds: [
    { metric: 'position.error.p95Abs', op: '<', value: 2 },
    { metric: 'rate.trim.maxAbs', op: '<=', value: 500 },
    { metric: 'reseeks.max', op: '<=', value: 0 },
  ],
  run: runDevices,
};
