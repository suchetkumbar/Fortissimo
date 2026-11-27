import { mkdirSync, writeFileSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import { stdout } from 'node:process';
import { FIXTURES, renderFixture } from './catalog.ts';

/** `pnpm fixtures`: writes every fixture to fixtures/generated/ plus a manifest of parameters and hashes. */
const REPO_ROOT = resolve(import.meta.dirname, '../../../..');
const OUT_DIR = resolve(REPO_ROOT, 'fixtures/generated');

mkdirSync(OUT_DIR, { recursive: true });
const entries = FIXTURES.map((def) => {
  const { bytes, entry } = renderFixture(def);
  writeFileSync(resolve(OUT_DIR, entry.file), bytes);
  stdout.write(
    `${entry.file.padEnd(32)} ${(entry.bytes / 1e6).toFixed(2).padStart(7)} MB  ${entry.sha256.slice(0, 16)}…\n`,
  );
  return entry;
});
const manifestPath = resolve(OUT_DIR, 'manifest.json');
writeFileSync(
  manifestPath,
  `${JSON.stringify({ generator: 'pnpm fixtures', fixtures: entries }, null, 2)}\n`,
);
stdout.write(`manifest: ${relative(REPO_ROOT, manifestPath)}\n`);
