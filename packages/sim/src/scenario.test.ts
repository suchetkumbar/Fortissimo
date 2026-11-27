import { describe, expect, it } from 'vitest';
import { evaluate, formatReport, type Scenario } from './scenario.ts';

const scenario = (overrides: Partial<Scenario> = {}): Scenario => ({
  name: 'demo',
  description: 'a demo',
  ciSeeds: 3,
  params: { k: 1 },
  metrics: [
    { name: 'err.median', sample: 'errMs', stat: 'median', unit: 'ms' },
    { name: 'err.p95Abs', sample: 'errMs', stat: 'p95Abs', unit: 'ms' },
    { name: 'flag.rate', sample: 'flag', stat: 'fraction', unit: '' },
  ],
  thresholds: [
    { metric: 'err.median', op: '<', value: 0.5 },
    { metric: 'err.p95Abs', op: '<=', value: 2 },
  ],
  run: (seed) => ({ errMs: [seed * 0.1, -seed * 0.1, 0], flag: [1, 0, 0, 0] }),
  ...overrides,
});

describe('evaluate', () => {
  it('pools samples across seeds and computes every metric', () => {
    const report = evaluate(scenario(), [1, 2, 3]);
    const value = (name: string) => report.metrics.find((m) => m.name === name)?.value;
    expect(report.seeds).toEqual([1, 2, 3]);
    expect(value('err.median')).toBe(0);
    expect(value('err.p95Abs')).toBeCloseTo(0.3, 12);
    expect(value('flag.rate')).toBe(0.25);
    expect(report.metrics.find((m) => m.name === 'err.median')?.n).toBe(9);
  });

  it('passes when every threshold holds', () => {
    const report = evaluate(scenario(), [1, 2, 3]);
    expect(report.pass).toBe(true);
    expect(report.checks.every((c) => c.pass)).toBe(true);
  });

  it('fails when any threshold is broken, and says which', () => {
    const report = evaluate(scenario({ run: () => ({ errMs: [5, 5, 5], flag: [0] }) }), [1]);
    expect(report.pass).toBe(false);
    expect(report.checks.filter((c) => !c.pass).map((c) => c.metric)).toEqual([
      'err.median',
      'err.p95Abs',
    ]);
  });

  it('rejects thresholds on unknown metrics and metrics on missing samples', () => {
    expect(() =>
      evaluate(scenario({ thresholds: [{ metric: 'nope', op: '<', value: 1 }] }), [1]),
    ).toThrow(/unknown metric/);
    expect(() => evaluate(scenario({ run: () => ({ errMs: [1] }) }), [1])).toThrow(/flag/);
  });

  it('is deterministic for the same seeds', () => {
    expect(evaluate(scenario(), [4, 5])).toEqual(evaluate(scenario(), [4, 5]));
  });
});

describe('formatReport', () => {
  it('prints each metric with its threshold and result', () => {
    const text = formatReport(evaluate(scenario(), [1, 2, 3]));
    expect(text).toContain('demo');
    expect(text).toMatch(/err\.median\s+0\.000\s+ms\s+< 0\.5\s+PASS/);
    expect(text).toMatch(/flag\.rate\s+0\.250\s+—\s+PASS|flag\.rate\s+0\.250\s+—/);
    expect(text).toContain('PASS');
  });

  it('marks failures', () => {
    const text = formatReport(evaluate(scenario({ run: () => ({ errMs: [5], flag: [0] }) }), [1]));
    expect(text).toContain('FAIL');
  });
});
