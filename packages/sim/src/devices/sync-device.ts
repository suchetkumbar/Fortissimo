import {
  ClockSyncEstimator,
  ntpSample,
  perfMs,
  PingScheduler,
  serverMs,
  type ClockEstimate,
  type ClockSyncOptions,
  type PingSchedulerOptions,
  type NtpSample,
  type Rng,
} from '@fortissimo/core';
import { ClockModel } from '../models/clock.ts';
import { Link, type NetworkProfile } from '../models/network.ts';
import { EventLoop } from '../world/event-loop.ts';

export interface SyncDeviceParams {
  readonly network: NetworkProfile;
  /** Device performance clock relative to true time. */
  readonly perfOffsetMs: number;
  readonly perfDriftPpm: number;
  readonly perfResolutionMs: number;
  readonly joinAtMs: number;
  readonly durationMs: number;
  /** Host-side delays around each timestamp (exponential, means in ms). */
  readonly hostDelays: HostDelays;
  /** Timers fire up to this late (browsers never fire early). */
  readonly timerLatenessMaxMs: number;
  /** True-time interval between accuracy probes. */
  readonly probeIntervalMs: number;
  /** Override estimator settings (for experiments). */
  readonly estimatorOptions?: Partial<ClockSyncOptions>;
  /** Override ping cadence (for experiments). */
  readonly pingOptions?: Partial<PingSchedulerOptions>;
}

/**
 * Delays between a timestamp being read and the packet actually moving (or vice versa). They add to
 * the one-way values on both legs, which softens the lower edge the drift envelopes rely on.
 */
export interface HostDelays {
  /** t1 read → packet leaves the client. */
  readonly clientSendMeanMs: number;
  /** Packet reaches the server → t2 read (event loop, parsing). */
  readonly serverReceiveMeanMs: number;
  /** t2 → t3 (not part of the network delay; excluded from RTT). */
  readonly serverProcessingMeanMs: number;
  /** t3 read → packet leaves the server. */
  readonly serverSendMeanMs: number;
  /** Packet reaches the client → t4 read. */
  readonly clientReceiveMeanMs: number;
}

export interface SyncProbe {
  /** True ms since the device joined. */
  readonly sinceJoinMs: number;
  /** Estimated − true offset, ms. */
  readonly errorMs: number;
  /** Estimated − true drift, ppm. */
  readonly driftErrorPpm: number;
  readonly estimate: ClockEstimate;
}

export interface SyncDeviceResult {
  readonly probes: readonly SyncProbe[];
  readonly rttsMs: readonly number[];
  /** Every NTP sample, with the true time it completed (for diagnostics). */
  readonly samples: readonly { readonly trueMs: number; readonly sample: NtpSample }[];
  readonly resets: number;
  readonly trueDriftPpm: number;
}

/** The authoritative server clock: ~Unix ms, µs resolution, no drift (it defines the timeline). */
export const SERVER_CLOCK = new ClockModel({ offsetMs: 1.8e12, driftPpm: 0, resolutionMs: 0.001 });

/**
 * One client running the real core PingScheduler and ClockSyncEstimator against the server over a
 * simulated network, with probes comparing the estimate with the true offset.
 */
export function simulateSyncDevice(params: SyncDeviceParams, rng: Rng): SyncDeviceResult {
  const loop = new EventLoop();
  const device = new ClockModel({
    offsetMs: params.perfOffsetMs,
    driftPpm: params.perfDriftPpm,
    resolutionMs: params.perfResolutionMs,
  });
  const up = new Link(params.network.up, rng.fork('up'));
  const down = new Link(params.network.down, rng.fork('down'));
  const jitter = rng.fork('host');
  const scheduler = new PingScheduler(params.pingOptions ?? {});
  const estimator = new ClockSyncEstimator(params.estimatorOptions ?? {});
  const probes: SyncProbe[] = [];
  const rttsMs: number[] = [];
  const samples: { trueMs: number; sample: NtpSample }[] = [];
  const endMs = params.joinAtMs + params.durationMs;
  const trueDriftPpm =
    ((1 + SERVER_CLOCK.params.driftPpm * 1e-6) / (1 + params.perfDriftPpm * 1e-6) - 1) * 1e6;
  const trueOffsetAt = (trueMs: number) => SERVER_CLOCK.exact(trueMs) - device.exact(trueMs);

  let lastLeftClient = Number.NEGATIVE_INFINITY;
  let lastLeftServer = Number.NEGATIVE_INFINITY;
  let timerArmed = false;
  const armTimer = () => {
    if (timerArmed) return;
    const dueLocal = scheduler.nextDueMs();
    if (dueLocal === null) return;
    const lateness = jitter.uniform(0, params.timerLatenessMaxMs);
    const atTrue = Math.max(loop.nowMs, device.trueTimeAt(dueLocal)) + lateness;
    if (atTrue > endMs) return;
    timerArmed = true;
    loop.at(atTrue, onTimer);
  };

  const onTimer = () => {
    timerArmed = false;
    const sendTrue = loop.nowMs;
    const t1 = device.read(sendTrue);
    if (scheduler.isDue(t1)) {
      const seq = scheduler.onSent(t1);
      const delays = params.hostDelays;
      // packets leave a socket in order
      lastLeftClient = Math.max(
        lastLeftClient,
        sendTrue + jitter.exponential(delays.clientSendMeanMs),
      );
      const leavesClient = lastLeftClient;
      const t2True = up.deliveryTime(leavesClient) + jitter.exponential(delays.serverReceiveMeanMs);
      loop.at(t2True, () => {
        const t2 = SERVER_CLOCK.read(loop.nowMs);
        const t3True = loop.nowMs + jitter.exponential(delays.serverProcessingMeanMs);
        const t3 = SERVER_CLOCK.read(t3True);
        lastLeftServer = Math.max(
          lastLeftServer,
          t3True + jitter.exponential(delays.serverSendMeanMs),
        );
        const leavesServer = lastLeftServer;
        const t4True =
          down.deliveryTime(leavesServer) + jitter.exponential(delays.clientReceiveMeanMs);
        loop.at(t4True, () => {
          const t4 = device.read(loop.nowMs);
          scheduler.onPong(seq, t4);
          const sample = ntpSample(perfMs(t1), serverMs(t2), serverMs(t3), perfMs(t4));
          rttsMs.push(sample.rttMs);
          samples.push({ trueMs: loop.nowMs, sample });
          estimator.addSample(sample);
          armTimer();
        });
      });
    }
    armTimer();
  };

  const probe = () => {
    const estimate = estimator.estimate(perfMs(device.read(loop.nowMs)));
    if (estimate !== null) {
      probes.push({
        sinceJoinMs: loop.nowMs - params.joinAtMs,
        errorMs: estimate.offsetMs - trueOffsetAt(loop.nowMs),
        driftErrorPpm: estimate.driftPpm - trueDriftPpm,
        estimate,
      });
    }
    if (loop.nowMs + params.probeIntervalMs <= endMs) loop.after(params.probeIntervalMs, probe);
  };

  loop.at(params.joinAtMs, () => {
    scheduler.start(device.read(loop.nowMs));
    armTimer();
    loop.after(params.probeIntervalMs, probe);
  });
  loop.runUntil(endMs);
  return { probes, rttsMs, samples, resets: estimator.resets, trueDriftPpm };
}
