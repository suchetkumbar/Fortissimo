import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { argv, exit, stdout } from 'node:process';
import { generateVectors } from './generate.ts';

/**
 * `pnpm vectors`: writes the golden vectors to fixtures/vectors/ (committed, D-033).
 * `pnpm vectors --check`: regenerates in memory and fails if any committed file differs.
 */
const OUT_DIR = resolve(import.meta.dirname, '../../../../fixtures/vectors');
const check = argv.includes('--check');

let stale = 0;
mkdirSync(OUT_DIR, { recursive: true });
for (const [name, content] of Object.entries(generateVectors())) {
  const path = resolve(OUT_DIR, name);
  const text = `${JSON.stringify({ generator: 'pnpm vectors', ...asObject(content) }, null, 1)}\n`;
  if (check) {
    let current = '';
    try {
      current = readFileSync(path, 'utf8');
    } catch {
      // missing counts as stale
    }
    const same = current.replace(/\r\n/g, '\n') === text;
    if (!same) stale += 1;
    stdout.write(`${same ? 'ok   ' : 'STALE'} ${name}\n`);
  } else {
    writeFileSync(path, text);
    stdout.write(`${name.padEnd(22)} ${(text.length / 1024).toFixed(1).padStart(7)} KiB\n`);
  }
}
if (check && stale > 0) {
  stdout.write(
    `${String(stale)} vector file(s) are out of date: run \`pnpm vectors\` and commit the result.\n`,
  );
  exit(1);
}

function asObject(content: unknown): Record<string, unknown> {
  return Array.isArray(content) ? { cases: content } : (content as Record<string, unknown>);
}
