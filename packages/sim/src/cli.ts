import { PROTOCOL_VERSION } from '@fortissimo/core';
import { argv, exit, stdout } from 'node:process';
import { pathToFileURL } from 'node:url';

/**
 * Simulator CLI. Scenarios, reports and threshold checks are added in M3.4;
 * until then `--ci` passes with nothing to check and any scenario name is unknown.
 */
export function runCli(args: readonly string[]): number {
  const ci = args.includes('--ci');
  const scenario = args.find((a) => !a.startsWith('--'));
  if (ci) {
    stdout.write(
      `sim:ci (protocol v${String(PROTOCOL_VERSION)}): no threshold checks registered yet\n`,
    );
    return 0;
  }
  if (scenario === undefined) {
    stdout.write('usage: pnpm sim <scenario> | pnpm sim:ci\n');
    return 2;
  }
  stdout.write(`unknown scenario: ${scenario} (none registered yet)\n`);
  return 2;
}

if (import.meta.url === pathToFileURL(argv[1] ?? '').href) {
  exit(runCli(argv.slice(2)));
}
