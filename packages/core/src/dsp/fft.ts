/**
 * FFT, cross-correlation and sub-sample peak finding (BRIEF Phase 1 decode alignment; reused by
 * the Phase 2 matched filter). Plain TypeScript over typed arrays (D-001).
 */

export function nextPow2(n: number): number {
  let p = 1;
  while (p < n) p *= 2;
  return p;
}

/** In-place iterative radix-2 FFT. `inverse` computes the inverse transform, scaled by 1/n. */
export function fft(re: Float64Array, im: Float64Array, inverse = false): void {
  const n = re.length;
  if (im.length !== n || (n & (n - 1)) !== 0) {
    throw new RangeError(`fft: length must be a power of two (got ${String(n)})`);
  }
  // bit-reversal permutation
  for (let i = 1, j = 0; i < n; i += 1) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      const tr = re[i] ?? 0;
      re[i] = re[j] ?? 0;
      re[j] = tr;
      const ti = im[i] ?? 0;
      im[i] = im[j] ?? 0;
      im[j] = ti;
    }
  }
  const sign = inverse ? 1 : -1;
  for (let size = 2; size <= n; size *= 2) {
    const angle = (sign * 2 * Math.PI) / size;
    const wRe = Math.cos(angle);
    const wIm = Math.sin(angle);
    const half = size / 2;
    for (let start = 0; start < n; start += size) {
      let curRe = 1;
      let curIm = 0;
      for (let k = 0; k < half; k += 1) {
        const a = start + k;
        const b = a + half;
        const bRe = re[b] ?? 0;
        const bIm = im[b] ?? 0;
        const tRe = bRe * curRe - bIm * curIm;
        const tIm = bRe * curIm + bIm * curRe;
        const aRe = re[a] ?? 0;
        const aIm = im[a] ?? 0;
        re[a] = aRe + tRe;
        im[a] = aIm + tIm;
        re[b] = aRe - tRe;
        im[b] = aIm - tIm;
        const nextRe = curRe * wRe - curIm * wIm;
        curIm = curRe * wIm + curIm * wRe;
        curRe = nextRe;
      }
    }
  }
  if (inverse) {
    for (let i = 0; i < n; i += 1) {
      re[i] = (re[i] ?? 0) / n;
      im[i] = (im[i] ?? 0) / n;
    }
  }
}

/**
 * r[lag] = Σₖ template[k] · signal[lag + k] for every lag where the template fits
 * (lag = 0 … signal.length − template.length), computed with one FFT size.
 */
export function crossCorrelate(signal: Float32Array, template: Float32Array): Float64Array {
  const n = signal.length;
  const m = template.length;
  if (m === 0 || m > n)
    throw new RangeError('crossCorrelate: template must be non-empty and fit in the signal');
  const size = nextPow2(n + m - 1);
  const sRe = new Float64Array(size);
  const sIm = new Float64Array(size);
  const tRe = new Float64Array(size);
  const tIm = new Float64Array(size);
  sRe.set(signal);
  tRe.set(template);
  fft(sRe, sIm);
  fft(tRe, tIm);
  // S · conj(T)
  for (let i = 0; i < size; i += 1) {
    const a = sRe[i] ?? 0;
    const b = sIm[i] ?? 0;
    const c = tRe[i] ?? 0;
    const d = tIm[i] ?? 0;
    sRe[i] = a * c + b * d;
    sIm[i] = b * c - a * d;
  }
  fft(sRe, sIm, true);
  return sRe.slice(0, n - m + 1);
}

/** Vertex offset (−0.5 … 0.5 for a true peak) of the parabola through three samples around a peak. */
export function parabolicPeakOffset(before: number, peak: number, after: number): number {
  const denominator = before - 2 * peak + after;
  if (denominator === 0) return 0;
  return (0.5 * (before - after)) / denominator;
}

export interface AlignmentResult {
  /** Where the excerpt starts in the signal, in (fractional) samples. */
  readonly offsetSamples: number;
  /** Normalized correlation at the peak: 1 = identical, ~0 = unrelated. */
  readonly confidence: number;
}

/**
 * Finds where `excerpt` occurs in `signal`, searching lags expected ± radius. Used to check where a
 * browser's or phone's decoder put the start of a track (BRIEF Phase 1, pitfall 6).
 */
export function alignByCorrelation(
  signal: Float32Array,
  excerpt: Float32Array,
  expectedOffsetSamples: number,
  searchRadiusSamples: number,
): AlignmentResult {
  const m = excerpt.length;
  const first = Math.max(0, Math.floor(expectedOffsetSamples - searchRadiusSamples));
  const last = Math.min(signal.length - m, Math.ceil(expectedOffsetSamples + searchRadiusSamples));
  if (last < first) throw new RangeError('alignByCorrelation: search window is outside the signal');
  const window = signal.subarray(first, last + m);
  const r = crossCorrelate(window, excerpt);

  let best = 0;
  for (let i = 1; i < r.length; i += 1) if ((r[i] ?? 0) > (r[best] ?? 0)) best = i;
  const fraction =
    best > 0 && best < r.length - 1
      ? parabolicPeakOffset(r[best - 1] ?? 0, r[best] ?? 0, r[best + 1] ?? 0)
      : 0;

  let excerptEnergy = 0;
  let windowEnergy = 0;
  for (let k = 0; k < m; k += 1) {
    excerptEnergy += (excerpt[k] ?? 0) ** 2;
    windowEnergy += (window[best + k] ?? 0) ** 2;
  }
  const norm = Math.sqrt(excerptEnergy * windowEnergy);
  return {
    offsetSamples: first + best + fraction,
    confidence: norm === 0 ? 0 : (r[best] ?? 0) / norm,
  };
}
