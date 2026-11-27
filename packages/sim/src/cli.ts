import { evaluate, formatReport, type Report, type Scenario } from './scenario.ts';

export interface CliDeps {
  readonly scenarios: readonly Scenario[];
  readonly write: (text: string) => void;
  /** Persists a JSON report and returns where it went. */
  readonly saveReport: (name: string, json: string) => string;
}

const USAGE = `usage:
  pnpm sim list                      list scenarios
  pnpm sim <scenario> [--seeds N]    run seeds 1..N (default: the scenario's CI seed count)
  pnpm sim <scenario> --seed S       run one seed
  pnpm sim:ci                        run every CI scenario; exit 1 if any threshold fails
`;

const range = (count: number) => Array.from({ length: count }, (_, i) => i + 1);

function parseCount(raw: string | undefined, flag: string): number {
  const value = Number(raw);
  if (raw === undefined || !Number.isInteger(value) || value < 1) {
    throw new Error(`${flag} needs a positive integer, got ${String(raw)}`);
  }
  return value;
}

function parseSeed(raw: string | undefined): number {
  const value = Number(raw);
  if (raw === undefined || raw.trim() === '' || !Number.isFinite(value)) {
    throw new Error(`--seed needs a number, got ${String(raw)}`);
  }
  return value;
}

function runAndSave(scenario: Scenario, seeds: readonly number[], deps: CliDeps): Report {
  const report = evaluate(scenario, seeds);
  deps.write(formatReport(report));
  const path = deps.saveReport(scenario.name, `${JSON.stringify(report, null, 2)}\n`);
  deps.write(`report: ${path}\n\n`);
  return report;
}

function runCi(deps: CliDeps): number {
  const selected = deps.scenarios.filter((s) => s.ciSeeds > 0);
  const results = selected.map((s) => ({
    name: s.name,
    pass: runAndSave(s, range(s.ciSeeds), deps).pass,
  }));
  const failed = results.filter((r) => !r.pass);
  deps.saveReport(
    'ci-summary',
    `${JSON.stringify({ pass: failed.length === 0, scenarios: results }, null, 2)}\n`,
  );
  const total = `${String(results.length)} scenario${results.length === 1 ? '' : 's'}`;
  deps.write(
    failed.length === 0
      ? `sim:ci: ${total} passed\n`
      : `sim:ci: ${String(failed.length)} of ${total} failed: ${failed.map((f) => f.name).join(', ')}\n`,
  );
  return failed.length === 0 ? 0 : 1;
}

/** Returns the process exit code: 0 pass, 1 threshold failure, 2 usage error. */
export function runCli(args: readonly string[], deps: CliDeps): number {
  try {
    if (args.includes('--ci')) return runCi(deps);

    const name = args.find((a, i) => !a.startsWith('--') && !(args[i - 1] ?? '').startsWith('--'));
    if (name === undefined) {
      deps.write(USAGE);
      return 2;
    }
    if (name === 'list') {
      const width = Math.max(...deps.scenarios.map((s) => s.name.length));
      for (const s of deps.scenarios) deps.write(`${s.name.padEnd(width)}  ${s.description}\n`);
      return 0;
    }

    const scenario = deps.scenarios.find((s) => s.name === name);
    if (scenario === undefined) {
      deps.write(`unknown scenario: ${name}\n${USAGE}`);
      return 2;
    }

    const seedIndex = args.indexOf('--seed');
    const seedsIndex = args.indexOf('--seeds');
    const seeds =
      seedIndex >= 0
        ? [parseSeed(args[seedIndex + 1])]
        : range(
            seedsIndex >= 0
              ? parseCount(args[seedsIndex + 1], '--seeds')
              : Math.max(1, scenario.ciSeeds),
          );
    return runAndSave(scenario, seeds, deps).pass ? 0 : 1;
  } catch (error) {
    deps.write(`error: ${error instanceof Error ? error.message : String(error)}\n`);
    return 2;
  }
}
