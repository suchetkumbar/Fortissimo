import { linearMap, type PerfMs, type ServerMs, type TimelineEpoch } from '@fortissimo/core';
import { describe, expect, it } from 'vitest';
import {
  WebPlayer,
  type ContextLike,
  type GainLike,
  type ParamLike,
  type SourceLike,
} from './player.ts';

const LATENCY_MS = 15;
const SERVER_BASE = 1.8e12;

class FakeParam implements ParamLike {
  readonly events: { value: number; at: number }[] = [];
  setValueAtTime(value: number, at: number) {
    this.events.push({ value, at });
  }
  setValueCurveAtTime(values: Float32Array, at: number, duration: number) {
    this.events.push({ value: values[values.length - 1] ?? 0, at: at + duration });
  }
}

class FakeSource implements SourceLike {
  buffer: unknown = null;
  readonly playbackRate = new FakeParam();
  started: { when: number; offset: number } | null = null;
  stoppedAt: number | null = null;
  connect() {
    return undefined;
  }
  disconnect() {
    // nothing to release
  }
  start(when: number, offset: number) {
    this.started = { when, offset };
  }
  stop(when: number) {
    this.stoppedAt = when;
  }
}

/**
 * Audio time A advances `1 + driftPpm` faster than true time; performance time is true time;
 * the frame at A is heard LATENCY_MS after it is "rendered".
 */
class FakeContext implements ContextLike {
  trueMs = 0;
  readonly sampleRate = 48_000;
  readonly destination = { connect: () => undefined, disconnect: () => undefined };
  readonly sources: FakeSource[] = [];
  readonly gains: { gain: FakeParam; connect: () => undefined; disconnect: () => undefined }[] = [];
  readonly driftPpm: number;
  /** True time the audio clock stood still while suspended. */
  suspendedMs = 0;
  constructor(driftPpm: number, withTimestamps = true) {
    this.driftPpm = driftPpm;
    if (!withTimestamps) this.getOutputTimestamp = undefined;
  }
  get currentTime() {
    return ((this.trueMs - this.suspendedMs) / 1000) * (1 + this.driftPpm * 1e-6);
  }
  perfAtAudio(audioSec: number) {
    return (audioSec / (1 + this.driftPpm * 1e-6)) * 1000 + this.suspendedMs;
  }
  suspendFor(ms: number) {
    this.trueMs += ms;
    this.suspendedMs += ms;
  }
  createBufferSource() {
    const s = new FakeSource();
    this.sources.push(s);
    return s;
  }
  createGain(): GainLike {
    const g = { gain: new FakeParam(), connect: () => undefined, disconnect: () => undefined };
    this.gains.push(g);
    return g;
  }
  getOutputTimestamp: (() => { contextTime: number; performanceTime: number }) | undefined = () => {
    const contextTime = Math.max(0, this.currentTime - 0.02);
    return { contextTime, performanceTime: this.perfAtAudio(contextTime) + LATENCY_MS };
  };
}

function setup(driftPpm = 0, withTimestamps = true, trackReady = true) {
  const ctx = new FakeContext(driftPpm, withTimestamps);
  let ready = trackReady;
  let level = 1;
  const player = new WebPlayer(ctx, {
    perfNow: () => ctx.trueMs,
    // the device's clock sync is perfect here: S = 1.8e12 + P
    syncMap: () => linearMap(0 as PerfMs, SERVER_BASE as ServerMs, 1),
    correctionMs: () => 0,
    gain: () => level,
    track: () => (ready ? { buffer: 'buffer', decodeOffsetSec: 0.025, durationSec: 600 } : null),
  });
  const run = (untilMs: number) => {
    while (ctx.trueMs < untilMs) {
      ctx.trueMs += 250;
      player.tick();
    }
  };
  return {
    ctx,
    player,
    run,
    makeReady: () => (ready = true),
    setLevel: (v: number) => (level = v),
  };
}

const playing = (anchorServerMs: number, anchorPositionSec = 0, epochId = 1): TimelineEpoch => ({
  state: 'playing',
  epochId,
  trackId: 'a'.repeat(64),
  anchorServerMs,
  anchorPositionSec,
});

/** True server time at which the frame rendered at audio time A is heard. */
const heardAt = (ctx: FakeContext, audioSec: number) =>
  SERVER_BASE + ctx.perfAtAudio(audioSec) + LATENCY_MS;

describe('WebPlayer', () => {
  it('starts so that the anchor frame is heard exactly at the anchor time', () => {
    const { ctx, player, run } = setup();
    run(10_000);
    player.setEpoch(playing(SERVER_BASE + 12_000, 5));
    const source = ctx.sources[0];
    expect(source?.started).not.toBeNull();
    if (source?.started === undefined || source.started === null) return;
    expect(heardAt(ctx, source.started.when) - (SERVER_BASE + 12_000)).toBeCloseTo(0, 2);
    expect(source.started.offset).toBeCloseTo(5.025, 9); // + decode offset
    expect(player.presentSource).toBe('outputTimestamp');
  });

  it('joins late part-way into the track', () => {
    const { ctx, player, run } = setup();
    run(20_000);
    player.setEpoch(playing(SERVER_BASE + 10_000));
    const started = ctx.sources[0]?.started;
    if (started === undefined || started === null) throw new Error('not started');
    const heard = heardAt(ctx, started.when);
    expect(started.offset - 0.025).toBeCloseTo((heard - (SERVER_BASE + 10_000)) / 1000, 3);
    run(21_000);
    expect(Math.abs(player.positionErrorMs ?? NaN)).toBeLessThan(0.1);
  });

  it('stops where a pause takes effect', () => {
    const { ctx, player, run } = setup();
    run(5_000);
    player.setEpoch(playing(SERVER_BASE + 6_000));
    run(8_000);
    player.setEpoch({
      state: 'paused',
      epochId: 2,
      trackId: 'a'.repeat(64),
      atServerMs: SERVER_BASE + 9_000,
      positionSec: 3,
    });
    const stopped = ctx.sources[0]?.stoppedAt;
    if (stopped === undefined || stopped === null) throw new Error('not stopped');
    expect(heardAt(ctx, stopped) - (SERVER_BASE + 9_000)).toBeCloseTo(10, 0); // 10 ms fade after the switch
    expect(player.playing).toBe(false);
    expect(ctx.sources).toHaveLength(1);
  });

  it('trims the rate to follow an audio clock that drifts 80 ppm, staying within 2 ms', () => {
    const { ctx, player, run } = setup(80);
    run(10_000);
    player.setEpoch(playing(SERVER_BASE + 11_000));
    let worst = 0;
    while (ctx.trueMs < 300_000) {
      run(ctx.trueMs + 250);
      if (ctx.trueMs > 12_000) worst = Math.max(worst, Math.abs(player.positionErrorMs ?? 0));
    }
    expect(worst).toBeLessThan(2);
    // the trim cancels the drift (a fast audio clock plays slower), and was applied to the node
    expect((player.rate - 1) * 1e6).toBeLessThan(-40);
    expect(ctx.sources[0]?.playbackRate.events.length).toBeGreaterThan(3);
    expect(ctx.sources).toHaveLength(1); // no re-seek needed
  });

  it('waits for a track that is still being prepared, then joins it', () => {
    const { ctx, player, run, makeReady } = setup(0, true, false);
    run(5_000);
    expect(player.status).toBe('idle');
    player.setEpoch(playing(SERVER_BASE + 6_000));
    run(8_000);
    expect(ctx.sources).toHaveLength(0);
    expect(player.status).toBe('waitingForTrack');
    makeReady();
    run(8_250);
    expect(ctx.sources[0]?.started?.offset).toBeGreaterThan(2);
    run(8_750);
    expect(player.status).toBe('playing');
  });

  it('says a start in the future is scheduled, not playing', () => {
    const { player, run } = setup();
    run(5_000);
    player.setEpoch(playing(SERVER_BASE + 9_000));
    run(6_000);
    expect(player.status).toBe('scheduled');
    run(10_000);
    expect(player.status).toBe('playing');
  });

  it('falls back to paired samples without getOutputTimestamp', () => {
    const { player, run } = setup(0, false);
    run(5_000);
    expect(player.presentSource).toBe('pairedSamples');
  });

  it('distrusts output timestamps that claim a frame was heard long ago, and still plays', () => {
    const { ctx, player, run } = setup();
    // a browser whose performanceTime runs on another origin: one minute behind performance.now()
    ctx.getOutputTimestamp = () => {
      const contextTime = Math.max(0, ctx.currentTime - 0.02);
      return { contextTime, performanceTime: ctx.perfAtAudio(contextTime) + LATENCY_MS - 60_000 };
    };
    ctx.trueMs = 100_000; // the page has been open longer than the timestamps are off
    run(110_000);
    player.setEpoch(playing(SERVER_BASE + 111_000));
    run(115_000);
    expect(player.presentSource).toBe('pairedSamples');
    expect(player.playing).toBe(true);
    expect(player.positionErrorMs).not.toBeNull();
  });

  it('ignores stale epochs', () => {
    const { ctx, player, run } = setup();
    run(5_000);
    player.setEpoch(playing(SERVER_BASE + 6_000, 0, 5));
    player.setEpoch(playing(SERVER_BASE + 6_000, 50, 4));
    expect(ctx.sources).toHaveLength(1);
  });

  it('follows host volume and mute with a short ramp on the playing voice', () => {
    const { ctx, player, run, setLevel } = setup();
    run(5_000);
    player.setEpoch(playing(SERVER_BASE + 6_000));
    run(7_000);
    setLevel(0);
    run(7_250);
    expect(ctx.gains.at(-1)?.gain.events.at(-1)?.value).toBe(0);
    setLevel(0.5);
    run(7_500);
    expect(ctx.gains.at(-1)?.gain.events.at(-1)?.value).toBe(0.5);
    const count = ctx.gains.at(-1)?.gain.events.length;
    run(8_000);
    expect(ctx.gains.at(-1)?.gain.events.length).toBe(count); // unchanged: no new ramps
  });

  it('starts over in step after the context was suspended and resumed', () => {
    const { ctx, player, run } = setup(50);
    run(5_000);
    player.setEpoch(playing(SERVER_BASE + 6_000));
    run(20_000);
    // suspended for 30 s: real time moves on, the audio clock does not
    ctx.suspendFor(30_000);
    player.restart();
    expect(ctx.sources[0]?.stoppedAt).toBe(0);
    run(ctx.trueMs + 3_000);
    expect(ctx.sources.length).toBe(2);
    expect(Math.abs(player.positionErrorMs ?? NaN)).toBeLessThan(0.5);
  });
});
