import { mkdirSync, writeFileSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import { argv, exit, stdout } from 'node:process';
import { runCli } from './cli.ts';
import { SCENARIOS } from './scenarios/index.ts';

const REPO_ROOT = resolve(import.meta.dirname, '../../..');
const REPORT_DIR = resolve(REPO_ROOT, 'sim-reports');

exit(
  runCli(argv.slice(2), {
    scenarios: SCENARIOS,
    write: (text) => stdout.write(text),
    saveReport: (name, json) => {
      mkdirSync(REPORT_DIR, { recursive: true });
      const path = resolve(REPORT_DIR, `${name}.json`);
      writeFileSync(path, json);
      return relative(REPO_ROOT, path);
    },
  }),
);
