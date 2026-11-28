// Runs the Android Gradle wrapper from the repo root on any OS: `node scripts/gradle.js check`.
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { argv, exit, platform } from 'node:process';

const androidDir = resolve(import.meta.dirname, '..', 'android');
const wrapper = resolve(androidDir, platform === 'win32' ? 'gradlew.bat' : 'gradlew');
const result = spawnSync(
  platform === 'win32' ? `"${wrapper}"` : wrapper,
  ['--console=plain', ...argv.slice(2)],
  { cwd: androidDir, stdio: 'inherit', shell: platform === 'win32' },
);
exit(result.status ?? 1);
