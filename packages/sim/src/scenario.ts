import { mean, quantile } from '@fortissimo/core';

/** Named sample arrays produced by one scenario run. */
export type Samples = Readonly<Record<string, readonly number[]>>;

export type Statistic =
  | 'mean'
  | 'median'
  | 'p95'
  | 'p99'
  | 'min'
  | 'max'
  | 'medianAbs'
  | 'p95Abs'
  | 'maxAbs'
  /** Mean of 0/1 flags. */
  | 'fraction';

export interface MetricDef {
  readonly name: string;
  readonly sample: string;
  readonly stat: Statistic;
  readonly unit: string;
}

export interface Threshold {
  readonly metric: string;
  readonly op: '<' | '<=' | '>' | '>=';
  readonly value: number;
}

export interface Scenario {
  readonly name: string;
  readonly description: string;
  /** Seeds 1..ciSeeds run in `pnpm sim:ci`; 0 keeps the scenario out of CI. */
  readonly ciSeeds: number;
  /** Parameters echoed into the report so results can be traced to their setup. */
  readonly params: Readonly<Record<string, unknown>>;
  readonly metrics: readonly MetricDef[];
  readonly thresholds: readonly Threshold[];
  run(seed: number): Samples;
}

export interface MetricResult extends MetricDef {
  readonly n: number;
  readonly value: number;
}

export interface CheckResult extends Threshold {
  readonly actual: number;
  readonly pass: boolean;
}

export interface Report {
  readonly scenario: string;
  readonly description: string;
  readonly params: Readonly<Record<string, unknown>>;
  readonly seeds: readonly number[];
  readonly metrics: readonly MetricResult[];
  readonly checks: readonly CheckResult[];
  readonly pass: boolean;
}

function compute(stat: Statistic, values: readonly number[]): number {
  const abs = () => values.map(Math.abs);
  switch (stat) {
    case 'mean':
    case 'fraction':
      return mean(values);
    case 'median':
      return quantile(values, 0.5);
    case 'p95':
      return quantile(values, 0.95);
    case 'p99':
      return quantile(values, 0.99);
    case 'min':
      return quantile(values, 0);
    case 'max':
      return quantile(values, 1);
    case 'medianAbs':
      return quantile(abs(), 0.5);
    case 'p95Abs':
      return quantile(abs(), 0.95);
    case 'maxAbs':
      return quantile(abs(), 1);
  }
}

function holds(actual: number, op: Threshold['op'], value: number): boolean {
  switch (op) {
    case '<':
      return actual < value;
    case '<=':
      return actual <= value;
    case '>':
      return actual > value;
    case '>=':
      return actual >= value;
  }
}

/** Runs a scenario once per seed, pools the samples, and checks every threshold. */
export function evaluate(scenario: Scenario, seeds: readonly number[]): Report {
  const metricNames = new Set(scenario.metrics.map((m) => m.name));
  for (const t of scenario.thresholds) {
    if (!metricNames.has(t.metric)) throw new Error(`${scenario.name}: unknown metric ${t.metric}`);
  }

  const pooled = new Map<string, number[]>();
  for (const seed of seeds) {
    for (const [name, values] of Object.entries(scenario.run(seed))) {
      const target = pooled.get(name) ?? [];
      for (const v of values) target.push(v);
      pooled.set(name, target);
    }
  }

  const metrics = scenario.metrics.map((def): MetricResult => {
    const values = pooled.get(def.sample);
    if (values === undefined || values.length === 0) {
      throw new Error(
        `${scenario.name}: metric ${def.name} needs sample "${def.sample}", which is empty`,
      );
    }
    return { ...def, n: values.length, value: compute(def.stat, values) };
  });

  const checks = scenario.thresholds.map((t): CheckResult => {
    const actual = metrics.find((m) => m.name === t.metric)?.value ?? Number.NaN;
    return { ...t, actual, pass: holds(actual, t.op, t.value) };
  });

  return {
    scenario: scenario.name,
    description: scenario.description,
    params: scenario.params,
    seeds,
    metrics,
    checks,
    pass: checks.every((c) => c.pass),
  };
}

const formatValue = (v: number) => (Math.abs(v) >= 1000 ? v.toFixed(1) : v.toFixed(3));

/** Plain-text table for terminals and CI logs. */
export function formatReport(report: Report): string {
  const first = report.seeds[0];
  const last = report.seeds[report.seeds.length - 1];
  const seedText =
    report.seeds.length === 1 ? `seed ${String(first)}` : `seeds ${String(first)}–${String(last)}`;
  const rows = report.metrics.map((m) => {
    const checks = report.checks.filter((c) => c.metric === m.name);
    const threshold =
      checks.length === 0 ? '—' : checks.map((c) => `${c.op} ${String(c.value)}`).join(', ');
    const result = checks.length === 0 ? '' : checks.every((c) => c.pass) ? 'PASS' : 'FAIL';
    return [
      m.name,
      formatValue(m.value),
      m.unit === '' ? '—' : m.unit,
      threshold,
      result,
      String(m.n),
    ];
  });
  const header = ['metric', 'value', 'unit', 'threshold', 'result', 'n'];
  const widths = header.map((h, i) => Math.max(h.length, ...rows.map((r) => (r[i] ?? '').length)));
  const line = (cells: readonly string[]) =>
    cells
      .map((c, i) => c.padEnd(widths[i] ?? 0))
      .join('  ')
      .trimEnd();
  return [
    `${report.scenario}: ${report.description}`,
    `${seedText} (${String(report.seeds.length)} run${report.seeds.length === 1 ? '' : 's'}) → ${report.pass ? 'PASS' : 'FAIL'}`,
    line(header),
    line(widths.map((w) => '-'.repeat(w))),
    ...rows.map(line),
    '',
  ].join('\n');
}
