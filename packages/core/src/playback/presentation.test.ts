import { describe, expect, it } from 'vitest';
import { createRng } from '../rng/rng.ts';
import { linearMap, type AudioSec, type PerfMs, type ServerMs } from '../time/time.ts';
import { PresentationMapEstimator, presentAt } from './presentation.ts';
import {
  audioSecForServerMs,
  heardAtServerMs,
  planStart,
  positionErrorSec,
  type PlaybackMaps,
} from './schedule.ts';
import type { PlayingEpoch } from './timeline.ts';

/** True presentation: P = 5_000 + 12 (latency) + 1000·(1 + drift)·A. */
const truth = (audioSec: number, driftPpm: number) =>
  5_012 + 1000 * (1 + driftPpm * 1e-6) * audioSec;

describe('PresentationMapEstimator', () => {
  it('needs a few samples, then predicts timestamp pairs to within their jitter', () => {
    const rng = createRng(1);
    const estimator = new PresentationMapEstimator();
    expect(estimator.map()).toBeNull();
    for (let i = 0; i < 200; i += 1) {
      const a = i * 0.05;
      estimator.add({ audioSec: a, perfMs: truth(a, 60) + rng.normal(0, 0.05) });
    }
    const map = estimator.map();
    if (map === null) throw new Error('no map');
    expect(Math.abs(presentAt(map, 10) - truth(10, 60))).toBeLessThan(0.05);
    expect((map.rate / 1000 - 1) * 1e6).toBeCloseTo(60, -1);
    expect(estimator.sampleCount).toBe(200);
  });

  it('ignores outliers and repeated or non-advancing timestamps', () => {
    const estimator = new PresentationMapEstimator();
    for (let i = 0; i < 64; i += 1) {
      const a = i * 0.05;
      estimator.add({ audioSec: a, perfMs: truth(a, 0) + (i % 16 === 7 ? 25 : 0) });
      estimator.add({ audioSec: a, perfMs: truth(a, 0) + 99 }); // repeat: dropped
    }
    const map = estimator.map();
    if (map === null) throw new Error('no map');
    expect(Math.abs(presentAt(map, 3) - truth(3, 0))).toBeLessThan(0.05);
  });

  it('in paired mode takes the lower envelope and adds the reported latency', () => {
    const rng = createRng(2);
    const estimator = new PresentationMapEstimator({ mode: 'paired', latencyMs: 12 });
    for (let i = 0; i < 64; i += 1) {
      const a = i * 0.05;
      // performance.now() is read a little after currentTime; latency not included
      estimator.add({ audioSec: a, perfMs: truth(a, 0) - 12 + rng.exponential(0.3) });
    }
    const map = estimator.map();
    if (map === null) throw new Error('no map');
    expect(Math.abs(presentAt(map, 3) - truth(3, 0))).toBeLessThan(0.1);
  });

  it('moves the prediction by at most 0.25 ms per update when the truth steps', () => {
    const estimator = new PresentationMapEstimator();
    for (let i = 0; i < 64; i += 1)
      estimator.add({ audioSec: i * 0.05, perfMs: truth(i * 0.05, 0) });
    let previous = presentAt(estimator.map() ?? linearMap(0 as AudioSec, 0 as PerfMs, 1), 10);
    for (let i = 64; i < 140; i += 1) {
      estimator.add({ audioSec: i * 0.05, perfMs: truth(i * 0.05, 0) + 5 }); // route changed: +5 ms
      const now = presentAt(estimator.map() ?? linearMap(0 as AudioSec, 0 as PerfMs, 1), 10);
      expect(Math.abs(now - previous)).toBeLessThanOrEqual(0.25 + 1e-9);
      previous = now;
    }
    expect(Math.abs(previous - (truth(10, 0) + 5))).toBeLessThan(0.05);
  });
});

describe('scheduling (§4.5–4.6)', () => {
  const maps: PlaybackMaps = {
    // S = 1.8e12 + (P − 1_000)·(1 + 20 ppm)
    sync: linearMap(1_000 as PerfMs, 1.8e12 as ServerMs, 1 + 20e-6),
    present: linearMap(0 as AudioSec, 1_050 as PerfMs, 1000),
    correctionMs: 0,
  };
  const epoch = (anchorServerMs: number, anchorPositionSec = 0): PlayingEpoch => ({
    state: 'playing',
    epochId: 1,
    trackId: 'a'.repeat(64),
    anchorServerMs,
    anchorPositionSec,
  });

  it('inverts: the frame scheduled for T is heard at T', () => {
    const a = audioSecForServerMs(maps, 1.8e12 + 2_000);
    expect(heardAtServerMs(maps, a)).toBeCloseTo(1.8e12 + 2_000, 3);
  });

  it('plays C ms early for a device that sounds C ms late', () => {
    const late = { ...maps, correctionMs: 300 };
    expect(
      (audioSecForServerMs(maps, 1.8e12 + 2_000) - audioSecForServerMs(late, 1.8e12 + 2_000)) *
        1000,
    ).toBeCloseTo(300, 3);
  });

  it('starts on time when it can, and part-way into the track when joining late', () => {
    const onTime = planStart(epoch(1.8e12 + 2_000, 5), maps, 0, 0.1, 100);
    expect(onTime).toMatchObject({ positionSec: 5, late: false });
    expect(onTime?.atAudioSec).toBeCloseTo(audioSecForServerMs(maps, 1.8e12 + 2_000), 9);

    const late = planStart(epoch(1.8e12 - 10_000, 5), maps, 0, 0.1, 100);
    expect(late?.late).toBe(true);
    expect(late?.atAudioSec).toBeCloseTo(0.1, 9);
    // heard at syncMap(present(0.1)) = 1.8e12 + (1150 − 1000)·(1 + 20e-6) ms; started 10 s before
    expect(late?.positionSec).toBeCloseTo(5 + (10_000 + 150 * (1 + 20e-6)) / 1000, 6);
    expect(planStart(epoch(1.8e12 - 200_000), maps, 0, 0.1, 100)).toBeNull();
  });

  it('measures position error with the sign convention "ahead > 0"', () => {
    const e = epoch(1.8e12, 0);
    const a = audioSecForServerMs(maps, 1.8e12 + 4_000);
    expect(positionErrorSec(e, maps, a, 4.003)).toBeCloseTo(0.003, 6);
    expect(positionErrorSec(e, maps, a, 3.999)).toBeCloseTo(-0.001, 6);
  });
});
