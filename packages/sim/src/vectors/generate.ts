import {
  alignByCorrelation,
  decodeWav,
  encodeWav,
  checkDecodeAlignment,
  applyMap,
  crossCorrelate,
  fft,
  CLIENT_EXAMPLES,
  ClockSyncEstimator,
  composeMaps,
  createRng,
  INVALID_SERVER_FRAMES,
  invertMap,
  linearMap,
  lowerEnvelopeSlope,
  MAX_FRAME_CHARS,
  ntpSample,
  parseServerMessage,
  perfMs,
  PingScheduler,
  SERVER_EXAMPLES,
  serverMs,
  type NtpSample,
  type PingSchedulerOptions,
  type Rng,
} from '@fortissimo/core';

/**
 * Golden vectors: inputs and the TS core's outputs, which the Kotlin (and later C++) ports must
 * reproduce (D-026). Everything is deterministic, so `pnpm vectors --check` can detect drift.
 */
export type VectorFiles = Readonly<Record<string, unknown>>;

function protocolVectors() {
  return {
    maxFrameChars: MAX_FRAME_CHARS,
    clientValid: CLIENT_EXAMPLES,
    serverValid: SERVER_EXAMPLES,
    serverInvalid: INVALID_SERVER_FRAMES.map(({ label, raw }) => {
      const parsed = parseServerMessage(raw);
      if (parsed.ok) throw new Error(`invalid server frame "${label}" was accepted`);
      return { label, raw, code: parsed.code };
    }),
  };
}

function timeVectors(rng: Rng) {
  const map = () => ({
    inRef: rng.uniform(0, 1e9),
    outRef: rng.uniform(1.6e12, 2.1e12),
    rate: rng.uniform(1 - 500e-6, 1 + 500e-6),
  });
  const apply = Array.from({ length: 50 }, () => {
    const m = map();
    const lm = linearMap(perfMs(m.inRef), serverMs(m.outRef), m.rate);
    const x = rng.uniform(0, 1e9);
    const y = applyMap(lm, perfMs(x));
    return { ...m, x, y, back: applyMap(invertMap(lm), y) };
  });
  const compose = Array.from({ length: 20 }, () => {
    const a = map();
    const b = {
      inRef: a.outRef,
      outRef: rng.uniform(0, 100),
      rate: rng.uniform(0.999, 1.001) / 1000,
    };
    const x = rng.uniform(0, 1e9);
    const composed = composeMaps(
      linearMap(perfMs(a.inRef), serverMs(a.outRef), a.rate),
      linearMap(serverMs(b.inRef), b.outRef, b.rate),
    );
    return { a, b, x, y: applyMap(composed, perfMs(x)), composed };
  });
  return { apply, compose };
}

function ntpVectors(rng: Rng) {
  const cases = Array.from({ length: 60 }, () => {
    const t1 = rng.uniform(0, 1e8);
    const offset = rng.uniform(-1e12, 1e12);
    const t2 = t1 + offset + rng.uniform(0, 50);
    const t3 = t2 + rng.uniform(0, 5);
    const t4 = t3 - offset + rng.uniform(0, 50);
    return { t1, t2, t3, t4 };
  });
  const edge = [
    // zero delays at a large offset: rounding makes the RTT a hair negative (clamped to 0)
    { t1: 1e6, t2: 1e6 + 347357.59850436694, t3: 1e6 + 347357.59850436694, t4: 1e6 },
    // coarse client timer on loopback: t1 = t4 although the server took 0.3 ms
    { t1: 5_000, t2: 9_000.1, t3: 9_000.4, t4: 5_000 },
    // impossible: server processing negative
    { t1: 10, t2: 100, t3: 99, t4: 20 },
    // impossible: RTT far below zero
    { t1: 10, t2: 100, t3: 150, t4: 20 },
  ];
  return [...cases, ...edge].map((c) => {
    try {
      return {
        ...c,
        expected: ntpSample(perfMs(c.t1), serverMs(c.t2), serverMs(c.t3), perfMs(c.t4)),
      };
    } catch {
      return { ...c, throws: true };
    }
  });
}

/** Same driver as ping-scheduler.test.ts: 1 ms ticks, send when due, pongs after `rttMs` (or never). */
function pingTrace(
  options: Partial<PingSchedulerOptions>,
  rttMs: number | null,
  untilMs: number,
  burstAtMs?: number,
) {
  const scheduler = new PingScheduler(options);
  scheduler.start(0);
  const sentAt: number[] = [];
  const inFlight: { seq: number; arrivesMs: number }[] = [];
  for (let t = 0; t <= untilMs; t += 1) {
    if (t === burstAtMs) scheduler.burst(t);
    for (const p of inFlight.filter((f) => f.arrivesMs === t)) scheduler.onPong(p.seq, t);
    if (scheduler.isDue(t)) {
      const seq = scheduler.onSent(t);
      sentAt.push(t);
      if (rttMs !== null) inFlight.push({ seq, arrivesMs: t + rttMs });
    }
  }
  return {
    options,
    rttMs,
    untilMs,
    burstAtMs: burstAtMs ?? null,
    sentAt,
    outstandingAtEnd: scheduler.outstanding,
    nextDueAtEnd: scheduler.nextDueMs(),
  };
}

function pingVectors() {
  return [
    pingTrace({}, 5, 3_000),
    pingTrace({ maxOutstanding: 4, outstandingTimeoutMs: 2_000 }, null, 2_500),
    pingTrace({}, 5, 12_000, 10_001),
    pingTrace({ burstCount: 5, burstIntervalMs: 10, steadyIntervalMs: 333 }, 40, 4_000),
  ];
}

function envelopeVectors(rng: Rng) {
  return Array.from({ length: 30 }, (_, i) => {
    const drift = rng.uniform(-100e-6, 100e-6);
    const n = 2 + (i % 7) * 20;
    const points = Array.from({ length: n }, (_, k) => ({
      t: k * 500 + (i % 3 === 0 ? 0 : rng.uniform(0, 100)),
      y: drift * k * 500 + 1.25 + Math.abs(rng.normal(0, 2)) + (rng.bernoulli(0.05) ? 20 : 0),
    }));
    return { points, slope: lowerEnvelopeSlope(points) };
  }).concat([
    { points: [{ t: 1, y: 1 }], slope: null },
    {
      points: [
        { t: 1, y: 1 },
        { t: 1, y: 2 },
      ],
      slope: null,
    },
  ]);
}

interface StreamSpec {
  readonly name: string;
  readonly seed: number;
  readonly offsetMs: number;
  readonly driftPpm: number;
  readonly baseMs: number;
  readonly jitterMs: number;
  readonly spikeProbability: number;
  readonly durationMs: number;
  /** Offset step at this local time (a clock jump), if any. */
  readonly jumpAtMs?: number;
  readonly jumpMs?: number;
  /** Extra one-way uplink delay for a stretch of samples (spikes that must not count as a jump). */
  readonly spikeStretch?: { fromMs: number; toMs: number; extraMs: number };
}

function stream(spec: StreamSpec) {
  const rng = createRng(spec.seed);
  const samples: NtpSample[] = [];
  const times: number[] = [];
  for (let t = 0, i = 0; t <= spec.durationMs; i += 1, t += i <= 30 ? 25 : 500) times.push(t);
  for (const t of times) {
    const leg = () =>
      spec.baseMs +
      Math.abs(rng.normal(0, spec.jitterMs)) +
      (rng.bernoulli(spec.spikeProbability) ? 20 : 0);
    const stretch = spec.spikeStretch;
    const up =
      leg() +
      (stretch !== undefined && t >= stretch.fromMs && t <= stretch.toMs ? stretch.extraMs : 0);
    const down = leg();
    const jumped = spec.jumpAtMs !== undefined && t >= spec.jumpAtMs ? (spec.jumpMs ?? 0) : 0;
    const theta = spec.offsetMs + spec.driftPpm * 1e-6 * t + jumped;
    samples.push({
      localMs: perfMs(t),
      rttMs: up + down,
      offsetMs: theta + (up - down) / 2,
      forwardMs: theta + up,
      reverseMs: down - theta,
    });
  }

  const estimator = new ClockSyncEstimator();
  const checkpoints: unknown[] = [];
  samples.forEach((sample, i) => {
    estimator.addSample(sample);
    if (i % 10 === 9 || i === samples.length - 1) {
      const at = sample.localMs + 100;
      const e = estimator.estimate(perfMs(at));
      checkpoints.push({
        afterSample: i,
        atLocalMs: at,
        resets: estimator.resets,
        estimate:
          e === null
            ? null
            : {
                offsetMs: e.offsetMs,
                driftPpm: e.driftPpm,
                driftSource: e.driftSource,
                offsetUncertaintyMs: e.offsetUncertaintyMs,
                rttFloorMs: e.rttFloorMs,
                sampleCount: e.sampleCount,
                usedCount: e.usedCount,
              },
      });
    }
  });
  return { ...spec, samples, checkpoints };
}

function estimatorVectors() {
  const lan = { baseMs: 1.25, jitterMs: 2, spikeProbability: 0.05 };
  return [
    stream({
      name: 'lan-drift',
      seed: 1,
      offsetMs: 1.8e12,
      driftPpm: -42,
      durationMs: 130_000,
      ...lan,
    }),
    stream({
      name: 'lan-no-drift',
      seed: 2,
      offsetMs: 5_000,
      driftPpm: 0,
      durationMs: 40_000,
      ...lan,
    }),
    stream({
      name: 'internet',
      seed: 3,
      offsetMs: -2e9,
      driftPpm: 80,
      baseMs: 25,
      jitterMs: 8,
      spikeProbability: 0,
      durationMs: 90_000,
    }),
    stream({
      name: 'clock-jump',
      seed: 4,
      offsetMs: 5_000,
      driftPpm: 0,
      durationMs: 40_000,
      jumpAtMs: 30_000,
      jumpMs: 30,
      ...lan,
    }),
    stream({
      name: 'spike-stretch',
      seed: 5,
      offsetMs: 0,
      driftPpm: 0,
      durationMs: 30_000,
      spikeStretch: { fromMs: 20_000, toMs: 23_000, extraMs: 40 },
      ...lan,
    }),
    stream({ name: 'short', seed: 6, offsetMs: 10, driftPpm: 0, durationMs: 200, ...lan }),
  ];
}

function dspVectors(rng: Rng) {
  const randomArray = (n: number) => Array.from({ length: n }, () => rng.uniform(-1, 1));
  const ffts = [1, 2, 8, 64, 512].map((n) => {
    const re = randomArray(n);
    const im = randomArray(n);
    const outRe = Float64Array.from(re);
    const outIm = Float64Array.from(im);
    fft(outRe, outIm);
    return { re, im, outRe: [...outRe], outIm: [...outIm] };
  });
  const correlations = [
    [64, 8],
    [300, 37],
    [200, 200],
  ].map(([n, m]) => {
    const signal = Float32Array.from(randomArray(n ?? 0));
    const template = Float32Array.from(randomArray(m ?? 0));
    return {
      signal: [...signal],
      template: [...template],
      r: [...crossCorrelate(signal, template)],
    };
  });
  const tone = (t: number) =>
    0.5 * Math.sin(0.19 * t) + 0.3 * Math.sin(0.48 * t + 1) + 0.2 * Math.sin(0.71 * t + 2);
  const alignments = [600, 1000.37, 377.81].map((delay) => {
    const signal = Float32Array.from({ length: 2048 }, (_, i) => tone(i) + rng.normal(0, 0.05));
    const excerpt = Float32Array.from({ length: 512 }, (_, k) => tone(k + delay));
    const expected = Math.round(delay) - 40;
    const radius = 200;
    return {
      signal: [...signal],
      excerpt: [...excerpt],
      expected,
      radius,
      result: alignByCorrelation(signal, excerpt, expected, radius),
    };
  });
  const rate = 2_000;
  const base = Float32Array.from({ length: rate }, (_, i) => tone(i * 0.7) + rng.normal(0, 0.05));
  const decodeAlignments = [0, 9, -5, 100].map((padding) => {
    const decoded = new Float32Array(base.length + Math.max(0, padding));
    if (padding >= 0) decoded.set(base, padding);
    else decoded.set(base.subarray(-padding));
    const excerptOffsetSec = 0.25;
    const excerpt = base.slice(excerptOffsetSec * rate, excerptOffsetSec * rate + 200);
    const input = { decoded, excerpt, sampleRateHz: rate, excerptOffsetSec, searchRadiusSec: 0.06 };
    return {
      decoded: [...decoded],
      excerpt: [...excerpt],
      sampleRateHz: rate,
      excerptOffsetSec,
      searchRadiusSec: 0.06,
      result: checkDecodeAlignment(input),
    };
  });
  return { ffts, correlations, alignments, decodeAlignments };
}

/** WAV files (base64) and what decodeWav makes of them, including the awkward layouts. */
function wavVectors(rng: Rng) {
  const samples = (n: number) => Float32Array.from({ length: n }, () => rng.uniform(-1.2, 1.2));
  const files: { label: string; bytes: Uint8Array }[] = [
    {
      label: 'pcm16 stereo',
      bytes: encodeWav({ sampleRateHz: 48_000, channels: [samples(37), samples(37)] }),
    },
    {
      label: 'float32 mono',
      bytes: encodeWav({ sampleRateHz: 44_100, channels: [samples(21)] }, 'float32'),
    },
  ];
  // an odd-sized unknown chunk (+ pad byte) between fmt and data
  const plain = encodeWav({ sampleRateHz: 8_000, channels: [samples(5)] });
  const junk = Uint8Array.from([0x6a, 0x75, 0x6e, 0x6b, 3, 0, 0, 0, 1, 2, 3, 0]);
  const withJunk = new Uint8Array(plain.length + junk.length);
  withJunk.set(plain.subarray(0, 36), 0);
  withJunk.set(junk, 36);
  withJunk.set(plain.subarray(36), 36 + junk.length);
  new DataView(withJunk.buffer).setUint32(4, withJunk.length - 8, true);
  files.push({ label: 'odd junk chunk', bytes: withJunk });
  // WAVE_FORMAT_EXTENSIBLE, 24-bit PCM, data size larger than the file (streaming writer)
  const ext = new Uint8Array(68 + 9);
  const view = new DataView(ext.buffer);
  const put = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i += 1) view.setUint8(offset + i, text.charCodeAt(i));
  };
  put(0, 'RIFF');
  view.setUint32(4, ext.length - 8, true);
  put(8, 'WAVE');
  put(12, 'fmt ');
  view.setUint32(16, 40, true);
  view.setUint16(20, 0xfffe, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, 16_000, true);
  view.setUint32(28, 48_000, true);
  view.setUint16(32, 3, true);
  view.setUint16(34, 24, true);
  view.setUint16(36, 22, true);
  view.setUint16(38, 24, true);
  view.setUint32(40, 4, true);
  view.setUint16(44, 1, true);
  put(60, 'data');
  view.setUint32(64, 0xffffffff, true);
  ext.set([0x00, 0x00, 0x40, 0x00, 0x00, 0xc0, 0xff, 0xff, 0x7f], 68);
  files.push({ label: 'extensible pcm24, oversized data', bytes: ext });

  const cases = files.map(({ label, bytes }) => {
    const decoded = decodeWav(bytes);
    return {
      label,
      base64: Buffer.from(bytes).toString('base64'),
      sampleRateHz: decoded.sampleRateHz,
      format: decoded.format,
      channels: decoded.channels.map((c) => [...c]),
    };
  });
  const invalid = [
    { label: 'not RIFF', base64: Buffer.from('hello world, not a wav file').toString('base64') },
    {
      label: 'pcm8 unsupported',
      base64: Buffer.from(
        Uint8Array.from([...plain.subarray(0, 34), 8, 0, ...plain.subarray(36)]),
      ).toString('base64'),
    },
  ];
  return { cases, invalid };
}

export function generateVectors(): VectorFiles {
  return {
    'protocol.json': protocolVectors(),
    'time.json': timeVectors(createRng(101)),
    'ntp.json': ntpVectors(createRng(102)),
    'ping-scheduler.json': pingVectors(),
    'envelope.json': envelopeVectors(createRng(103)),
    'estimator.json': estimatorVectors(),
    'dsp.json': dspVectors(createRng(104)),
    'wav.json': wavVectors(createRng(105)),
  };
}
