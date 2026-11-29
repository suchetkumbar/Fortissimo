import {
  correctionStep,
  INITIAL_CORRECTION,
  planStart,
  positionErrorSec,
  PresentationMapEstimator,
  audioSecForServerMs,
  type CorrectionState,
  type LinearMap,
  type PerfMs,
  type ServerMs,
  type TimelineEpoch,
} from '@fortissimo/core';

/**
 * The web fallback player (D-009): AudioBufferSourceNodes scheduled on the shared timeline,
 * steered by the core correction controller. It knows its exact rendered position by integrating
 * the playbackRate segments it scheduled (each aligned to a render quantum). The Web Audio
 * surface is behind small interfaces so tests can drive it with a fake context.
 */

export interface ParamLike {
  setValueAtTime(value: number, startTime: number): unknown;
  setValueCurveAtTime(values: Float32Array, startTime: number, duration: number): unknown;
}
export interface NodeLike {
  connect(destination: NodeLike): unknown;
  disconnect(): void;
}
export interface SourceLike extends NodeLike {
  buffer: unknown;
  readonly playbackRate: ParamLike;
  start(when: number, offset: number): void;
  stop(when: number): void;
}
export interface GainLike extends NodeLike {
  readonly gain: ParamLike;
}
export interface ContextLike {
  readonly currentTime: number;
  readonly sampleRate: number;
  readonly destination: NodeLike;
  readonly baseLatency?: number;
  readonly outputLatency?: number;
  createBufferSource(): SourceLike;
  createGain(): GainLike;
  readonly getOutputTimestamp?:
    (() => { contextTime?: number; performanceTime?: number }) | undefined;
}

export interface PlayableTrack {
  /** An AudioBuffer at the context's rate. */
  readonly buffer: unknown;
  readonly decodeOffsetSec: number;
  readonly durationSec: number;
}

export interface PlayerDeps {
  /** performance.now() in the window. */
  readonly perfNow: () => number;
  /** The clock-sync estimate's map P → S, or null before the first estimate. */
  readonly syncMap: () => LinearMap<PerfMs, ServerMs> | null;
  readonly correctionMs: () => number;
  readonly gain: () => number;
  readonly track: (trackId: string) => PlayableTrack | null;
}

/** Start no sooner than this after "now" (scheduling and render latency). */
const GUARD_SEC = 0.1;
const CROSSFADE_SEC = 0.02;
const STOP_FADE_SEC = 0.01;
const RATE_LEAD_SEC = 0.01;
/** An output timestamp further than this from performance.now() is not believed. */
const PLAUSIBLE_STAMP_MS = 1_000;

interface Segment {
  readonly atAudioSec: number;
  /** Canonical track position at atAudioSec. */
  readonly positionSec: number;
  readonly rate: number;
}

interface Voice {
  readonly source: SourceLike;
  readonly gain: GainLike;
  readonly epoch: TimelineEpoch;
  readonly segments: Segment[];
  stopAtSec: number | null;
  /** Volume the voice is at (or ramping to). */
  level: number;
}

function equalPower(rising: boolean, points = 16): Float32Array {
  return Float32Array.from({ length: points }, (_, i) => {
    const x = i / (points - 1);
    return rising ? Math.sin((x * Math.PI) / 2) : Math.cos((x * Math.PI) / 2);
  });
}

export type PresentSource = 'outputTimestamp' | 'pairedSamples' | 'none';

/** What the player is doing, for the guest's own screen and the details overlay. */
export type PlayerStatus =
  'idle' | 'waitingForClock' | 'waitingForTrack' | 'pastEnd' | 'scheduled' | 'playing';

export class WebPlayer {
  readonly #context: ContextLike;
  readonly #deps: PlayerDeps;
  #presentation = new PresentationMapEstimator({ mode: 'timestamps' });
  #presentSource: PresentSource = 'none';
  #epoch: TimelineEpoch | null = null;
  #voice: Voice | null = null;
  #fading: Voice[] = [];
  #correction: CorrectionState = INITIAL_CORRECTION;
  #lastErrorSec: number | null = null;
  /** Why no voice is playing, when none is. */
  #blocked: PlayerStatus = 'idle';

  constructor(context: ContextLike, deps: PlayerDeps) {
    this.#context = context;
    this.#deps = deps;
  }

  get presentSource(): PresentSource {
    return this.#presentSource;
  }

  /** Latest measured position error in ms (> 0: ahead), null when not playing. */
  get positionErrorMs(): number | null {
    return this.#lastErrorSec === null ? null : this.#lastErrorSec * 1000;
  }

  get playing(): boolean {
    return this.#voice !== null;
  }

  get status(): PlayerStatus {
    if (this.#voice === null) return this.#blocked;
    return this.renderedPositionAt(this.#context.currentTime) === null ? 'scheduled' : 'playing';
  }

  get rate(): number {
    return this.#correction.rate;
  }

  /** Canonical track position rendered at audio time A, or null if nothing is (yet) playing then. */
  renderedPositionAt(audioSec: number): number | null {
    const voice = this.#voice;
    if (voice === null) return null;
    let current: Segment | undefined;
    for (const s of voice.segments) if (s.atAudioSec <= audioSec) current = s;
    return current === undefined
      ? null
      : current.positionSec + (audioSec - current.atAudioSec) * current.rate;
  }

  setEpoch(epoch: TimelineEpoch): void {
    if (this.#epoch !== null && epoch.epochId <= this.#epoch.epochId) return;
    this.#epoch = epoch;
    this.#apply();
  }

  /** Call every ~250 ms: refreshes the presentation map, retries pending starts, corrects. */
  tick(): void {
    this.#samplePresentation();
    this.#reapFaded();
    const voice = this.#voice;
    if (voice === null || this.#voice?.epoch !== this.#epoch) {
      this.#apply();
      return;
    }
    this.#followGain(voice);
    const maps = this.#maps();
    const epoch = this.#epoch;
    if (maps === null || epoch.state !== 'playing') return;
    const now = this.#context.currentTime;
    const rendered = this.renderedPositionAt(now);
    if (rendered === null) return; // scheduled, not started yet
    const errorSec = positionErrorSec(epoch, maps, now, rendered);
    this.#lastErrorSec = errorSec;
    const out = correctionStep(this.#correction, errorSec, this.#deps.perfNow() / 1000);
    this.#correction = out.state;
    if (out.decision.kind === 'reseek') this.#reseek(out.decision.byPositionSec, out.decision.rate);
    else if (out.decision.rate !== (voice.segments[voice.segments.length - 1]?.rate ?? 1))
      this.#setRate(out.decision.rate);
  }

  /**
   * After the context was suspended (screen lock, backgrounding: pitfall 3) its clock stood still
   * while real time went on, so every mapping is stale: drop the voices and the presentation map
   * and start again from the current epoch on the next ticks.
   */
  restart(): void {
    for (const v of [...this.#fading, ...(this.#voice === null ? [] : [this.#voice])]) {
      v.source.stop(0);
      v.source.disconnect();
      v.gain.disconnect();
    }
    this.#fading = [];
    this.#voice = null;
    this.#lastErrorSec = null;
    this.#presentation = new PresentationMapEstimator({ mode: 'timestamps' });
    this.#presentSource = 'none';
  }

  stop(): void {
    this.#epoch = null;
    if (this.#voice !== null) this.#fadeOut(this.#voice, this.#context.currentTime);
    this.#voice = null;
    this.#lastErrorSec = null;
  }

  #maps() {
    const sync = this.#deps.syncMap();
    const present = this.#presentation.map();
    return sync === null || present === null
      ? null
      : { sync, present, correctionMs: this.#deps.correctionMs() };
  }

  #samplePresentation(): void {
    const ctx = this.#context;
    const perfNow = this.#deps.perfNow();
    if (this.#presentSource !== 'pairedSamples' && typeof ctx.getOutputTimestamp === 'function') {
      const stamp = ctx.getOutputTimestamp();
      const a = stamp.contextTime ?? 0;
      const p = stamp.performanceTime ?? 0;
      // broken implementations: zeros, or a presentation time further from now than any output
      // latency (in the future, or long past: another time origin)
      const plausible = a > 0 && p > 0 && Math.abs(p - perfNow) <= PLAUSIBLE_STAMP_MS;
      if (plausible) {
        this.#presentSource = 'outputTimestamp';
        this.#presentation.add({ audioSec: a, perfMs: p });
        return;
      }
      if (this.#presentSource === 'outputTimestamp' || a <= 0) return; // not running yet, or a glitch
    }
    if (this.#presentSource !== 'pairedSamples') {
      const latencyMs = ((ctx.baseLatency ?? 0) + (ctx.outputLatency ?? 0)) * 1000;
      this.#presentation = new PresentationMapEstimator({ mode: 'paired', latencyMs });
      this.#presentSource = 'pairedSamples';
    }
    this.#presentation.add({ audioSec: ctx.currentTime, perfMs: perfNow });
  }

  /** Brings the voices in line with the current epoch. */
  #apply(): void {
    const epoch = this.#epoch;
    const maps = this.#maps();
    if (epoch?.state !== 'playing') this.#blocked = 'idle';
    else if (maps === null) this.#blocked = 'waitingForClock';
    if (epoch === null || maps === null) return;
    const now = this.#context.currentTime;
    const old = this.#voice;
    if (old !== null && old.epoch === epoch) return;

    // the old voice stops where the new epoch takes effect
    const effectiveMs = epoch.state === 'playing' ? epoch.anchorServerMs : epoch.atServerMs;
    const switchAt = Math.max(now + GUARD_SEC / 2, audioSecForServerMs(maps, effectiveMs));
    if (old !== null) this.#fadeOut(old, switchAt);
    this.#voice = null;
    this.#lastErrorSec = null;
    if (epoch.state !== 'playing') return;

    const track = this.#deps.track(epoch.trackId);
    if (track === null) {
      this.#blocked = 'waitingForTrack'; // retried on the next tick
      return;
    }
    const plan = planStart(epoch, maps, now, GUARD_SEC, track.durationSec);
    if (plan === null) {
      this.#blocked = 'pastEnd';
      return;
    }
    const at = Math.max(plan.atAudioSec, old === null ? 0 : switchAt);
    const position = plan.positionSec + (at - plan.atAudioSec);
    this.#correction = { ...INITIAL_CORRECTION, integralSec2: this.#correction.integralSec2 };
    this.#voice = this.#startVoice(epoch, track, at, position, this.#correction.rate, false);
  }

  #startVoice(
    epoch: TimelineEpoch,
    track: PlayableTrack,
    atAudioSec: number,
    positionSec: number,
    rate: number,
    fadeIn: boolean,
  ): Voice {
    const ctx = this.#context;
    const source = ctx.createBufferSource();
    source.buffer = track.buffer;
    const gain = ctx.createGain();
    source.connect(gain);
    gain.connect(ctx.destination);
    const level = this.#deps.gain();
    if (fadeIn) {
      gain.gain.setValueCurveAtTime(
        equalPower(true).map((v) => v * level),
        atAudioSec,
        CROSSFADE_SEC,
      );
    } else {
      gain.gain.setValueAtTime(level, atAudioSec);
    }
    source.playbackRate.setValueAtTime(rate, atAudioSec);
    source.start(atAudioSec, Math.max(0, positionSec + track.decodeOffsetSec));
    return {
      source,
      gain,
      epoch,
      segments: [{ atAudioSec, positionSec, rate }],
      stopAtSec: null,
      level,
    };
  }

  /** Host volume/mute changes: a short ramp, so there is no click. */
  #followGain(voice: Voice): void {
    const level = this.#deps.gain();
    if (level === voice.level) return;
    const at = this.#context.currentTime + RATE_LEAD_SEC;
    const from = voice.level;
    const ramp = Float32Array.from({ length: 16 }, (_, i) => from + ((level - from) * i) / 15);
    voice.gain.gain.setValueCurveAtTime(ramp, at, CROSSFADE_SEC);
    voice.level = level;
  }

  #setRate(rate: number): void {
    const voice = this.#voice;
    if (voice === null) return;
    const quantum = 128 / this.#context.sampleRate;
    const at = Math.ceil((this.#context.currentTime + RATE_LEAD_SEC) / quantum) * quantum;
    const position = this.renderedPositionAt(at);
    if (position === null) return;
    voice.source.playbackRate.setValueAtTime(rate, at);
    voice.segments.push({ atAudioSec: at, positionSec: position, rate });
  }

  #reseek(byPositionSec: number, rate: number): void {
    const voice = this.#voice;
    const epoch = this.#epoch;
    if (voice === null || epoch === null) return;
    const track = this.#deps.track(epoch.trackId);
    const at = this.#context.currentTime + GUARD_SEC / 2;
    const position = this.renderedPositionAt(at);
    if (track === null || position === null) return;
    this.#fadeOut(voice, at, CROSSFADE_SEC);
    this.#voice = this.#startVoice(epoch, track, at, position + byPositionSec, rate, true);
  }

  #fadeOut(voice: Voice, atAudioSec: number, fadeSec = STOP_FADE_SEC): void {
    const level = voice.level;
    voice.gain.gain.setValueCurveAtTime(
      equalPower(false).map((v) => v * level),
      atAudioSec,
      fadeSec,
    );
    voice.source.stop(atAudioSec + fadeSec);
    voice.stopAtSec = atAudioSec + fadeSec;
    this.#fading.push(voice);
  }

  #reapFaded(): void {
    const now = this.#context.currentTime;
    this.#fading = this.#fading.filter((v) => {
      if (v.stopAtSec !== null && v.stopAtSec < now - 0.1) {
        v.source.disconnect();
        v.gain.disconnect();
        return false;
      }
      return true;
    });
  }
}
