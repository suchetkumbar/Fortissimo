/** Descriptive statistics over plain arrays. All functions reject empty input. */

function requireValues(values: readonly number[], name: string): void {
  if (values.length === 0) throw new RangeError(`${name}: empty input`);
}

const sortedCopy = (values: readonly number[]) => [...values].sort((a, b) => a - b);

/** Quantile with linear interpolation between order statistics (R type 7, NumPy default). */
export function quantile(values: readonly number[], q: number): number {
  requireValues(values, 'quantile');
  if (!(q >= 0 && q <= 1)) throw new RangeError(`quantile: q must be in [0, 1], got ${String(q)}`);
  return quantileOfSorted(sortedCopy(values), q);
}

function quantileOfSorted(sorted: readonly number[], q: number): number {
  const position = (sorted.length - 1) * q;
  const lowerIndex = Math.floor(position);
  const lower = sorted[lowerIndex] ?? Number.NaN;
  const upper = sorted[Math.min(lowerIndex + 1, sorted.length - 1)] ?? lower;
  return lower + (upper - lower) * (position - lowerIndex);
}

export function median(values: readonly number[]): number {
  requireValues(values, 'median');
  return quantile(values, 0.5);
}

export function mean(values: readonly number[]): number {
  requireValues(values, 'mean');
  let sum = 0;
  for (const v of values) sum += v;
  return sum / values.length;
}

/** Sample standard deviation (n − 1); 0 for a single value. */
export function stddev(values: readonly number[]): number {
  requireValues(values, 'stddev');
  if (values.length === 1) return 0;
  const m = mean(values);
  let sumSquares = 0;
  for (const v of values) sumSquares += (v - m) ** 2;
  return Math.sqrt(sumSquares / (values.length - 1));
}

export function rms(values: readonly number[]): number {
  requireValues(values, 'rms');
  let sumSquares = 0;
  for (const v of values) sumSquares += v * v;
  return Math.sqrt(sumSquares / values.length);
}

/** Median of absolute deviations from the median: a spread measure that ignores outliers. */
export function medianAbsoluteDeviation(values: readonly number[]): number {
  requireValues(values, 'medianAbsoluteDeviation');
  const m = median(values);
  return median(values.map((v) => Math.abs(v - m)));
}

export interface Summary {
  readonly count: number;
  readonly mean: number;
  readonly median: number;
  readonly p95: number;
  readonly p99: number;
  readonly min: number;
  readonly max: number;
}

export function summarize(values: readonly number[]): Summary {
  requireValues(values, 'summarize');
  const sorted = sortedCopy(values);
  return {
    count: sorted.length,
    mean: mean(sorted),
    median: quantileOfSorted(sorted, 0.5),
    p95: quantileOfSorted(sorted, 0.95),
    p99: quantileOfSorted(sorted, 0.99),
    min: sorted[0] ?? Number.NaN,
    max: sorted[sorted.length - 1] ?? Number.NaN,
  };
}
