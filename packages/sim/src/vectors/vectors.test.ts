import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { generateVectors } from './generate.ts';

const dir = resolve(import.meta.dirname, '../../../../fixtures/vectors');

describe('golden vectors (D-026, D-033)', () => {
  const generated = generateVectors();

  it.each(Object.keys(generated))(
    '%s is committed and up to date (run `pnpm vectors` if not)',
    (name) => {
      const committed = JSON.parse(readFileSync(resolve(dir, name), 'utf8')) as Record<
        string,
        unknown
      >;
      const content = generated[name];
      const expected = {
        generator: 'pnpm vectors',
        ...(Array.isArray(content) ? { cases: content } : (content as object)),
      };
      expect(committed).toEqual(JSON.parse(JSON.stringify(expected)));
    },
  );

  it('is deterministic', () => {
    expect(JSON.stringify(generateVectors())).toBe(JSON.stringify(generated));
  });
});
