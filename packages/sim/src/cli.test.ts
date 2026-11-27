import { describe, expect, it } from 'vitest';
import { runCli, type CliDeps } from './cli.ts';
import type { Scenario } from './scenario.ts';

const makeScenario = (name: string, value: number, ciSeeds = 2): Scenario => ({
  name,
  description: `${name} scenario`,
  ciSeeds,
  params: {},
  metrics: [{ name: 'x', sample: 'x', stat: 'mean', unit: 'ms' }],
  thresholds: [{ metric: 'x', op: '<', value: 1 }],
  run: () => ({ x: [value] }),
});

function deps(scenarios: Scenario[]) {
  const output: string[] = [];
  const saved: { name: string; json: string }[] = [];
  const cliDeps: CliDeps = {
    scenarios,
    write: (text) => output.push(text),
    saveReport: (name, json) => {
      saved.push({ name, json });
      return `sim-reports/${name}.json`;
    },
  };
  return { cliDeps, output, saved };
}

describe('runCli', () => {
  it('lists scenarios', () => {
    const { cliDeps, output } = deps([makeScenario('a', 0), makeScenario('b', 0)]);
    expect(runCli(['list'], cliDeps)).toBe(0);
    expect(output.join('')).toMatch(/a\s+a scenario[\s\S]*b\s+b scenario/);
  });

  it('runs one scenario, prints a table and saves a JSON report', () => {
    const { cliDeps, output, saved } = deps([makeScenario('a', 0)]);
    expect(runCli(['a', '--seeds', '3'], cliDeps)).toBe(0);
    expect(output.join('')).toContain('PASS');
    expect(saved).toHaveLength(1);
    const report = JSON.parse(saved[0]?.json ?? '{}') as { seeds: number[]; pass: boolean };
    expect(report.seeds).toEqual([1, 2, 3]);
    expect(report.pass).toBe(true);
  });

  it('honours --seed for a single run', () => {
    const { cliDeps, saved } = deps([makeScenario('a', 0)]);
    runCli(['a', '--seed', '42'], cliDeps);
    expect((JSON.parse(saved[0]?.json ?? '{}') as { seeds: number[] }).seeds).toEqual([42]);
  });

  it('exits 1 when a scenario fails its thresholds', () => {
    const { cliDeps, output } = deps([makeScenario('bad', 5)]);
    expect(runCli(['bad'], cliDeps)).toBe(1);
    expect(output.join('')).toContain('FAIL');
  });

  it('--ci runs every CI scenario and fails if any fails', () => {
    const good = deps([makeScenario('a', 0), makeScenario('skipped', 5, 0)]);
    expect(runCli(['--ci'], good.cliDeps)).toBe(0);
    expect(good.saved.map((s) => s.name)).toEqual(['a', 'ci-summary']);

    const bad = deps([makeScenario('a', 0), makeScenario('b', 5)]);
    expect(runCli(['--ci'], bad.cliDeps)).toBe(1);
    expect(bad.output.join('')).toMatch(/1 of 2 scenarios failed/);
  });

  it('exits 2 for unknown scenarios and bad arguments', () => {
    const { cliDeps } = deps([makeScenario('a', 0)]);
    expect(runCli([], cliDeps)).toBe(2);
    expect(runCli(['nope'], cliDeps)).toBe(2);
    expect(runCli(['a', '--seeds', 'zero'], cliDeps)).toBe(2);
  });
});
