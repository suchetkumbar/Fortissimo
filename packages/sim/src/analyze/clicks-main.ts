import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { argv, env, exit, stdout } from 'node:process';
import { runAnalyzeClicks } from './clicks.ts';

exit(
  runAnalyzeClicks(argv.slice(2), {
    readFile: (path) => new Uint8Array(readFileSync(path)),
    convert: (path) => {
      const out = join(mkdtempSync(join(tmpdir(), 'fortissimo-clicks-')), 'recording.wav');
      const ffmpeg = env['FORTISSIMO_FFMPEG'] ?? 'ffmpeg';
      const r = spawnSync(ffmpeg, [
        '-nostdin',
        '-v',
        'error',
        '-i',
        path,
        '-ac',
        '1',
        '-ar',
        '48000',
        '-c:a',
        'pcm_s16le',
        out,
      ]);
      if (r.status !== 0) {
        throw new Error(
          `ffmpeg could not read ${path}: ${r.stderr.toString().trim() || 'is ffmpeg installed?'}`,
        );
      }
      return out;
    },
    write: (text) => stdout.write(text),
  }),
);
