// @ts-check
import js from '@eslint/js';
import prettier from 'eslint-config-prettier';
import { defineConfig, globalIgnores } from 'eslint/config';
import reactHooks from 'eslint-plugin-react-hooks';
import globals from 'globals';
import { builtinModules } from 'node:module';
import tseslint from 'typescript-eslint';

const nodeBuiltins = builtinModules.filter((name) => !name.startsWith('_'));

/**
 * Import bans that keep package boundaries (ARCHITECTURE §2). `groups` are gitignore-style patterns
 * (e.g. `node:*`); `exact` are bare module names matched exactly. Bare builtin names must be exact:
 * as a pattern, `http` would also match a local `./http/…` folder.
 */
const banImports = (
  /** @type {{ groups: string[], exact?: string[] }} */ { groups, exact = [] },
  /** @type {string} */ message,
) => ({
  'no-restricted-imports': [
    'error',
    {
      paths: exact.map((name) => ({ name, message })),
      patterns: [{ group: groups, message }],
    },
  ],
});

export default defineConfig(
  globalIgnores([
    '**/node_modules/',
    '**/dist/',
    'coverage/',
    'playwright-report/',
    'test-results/',
    'blob-report/',
    'sim-reports/',
    'fixtures/generated/',
    'docs/',
    // Kotlin/C++ with its own linters (ktlint, Android Lint); Gradle writes JS reports here too.
    'android/',
    'build/',
  ]),

  js.configs.recommended,
  tseslint.configs.strictTypeChecked,
  tseslint.configs.stylisticTypeChecked,
  {
    languageOptions: {
      parserOptions: {
        project: [
          './tsconfig.json',
          './packages/core/tsconfig.test.json',
          './packages/server/tsconfig.json',
          './packages/sim/tsconfig.json',
          './packages/web/tsconfig.json',
          './packages/web/tsconfig.node.json',
        ],
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      '@typescript-eslint/consistent-type-imports': 'error',
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
      eqeqeq: ['error', 'always'],
      'no-console': 'error',
    },
  },

  // Plain JS config files are not part of any tsconfig.
  {
    files: ['**/*.js'],
    extends: [tseslint.configs.disableTypeChecked],
    languageOptions: { globals: globals.node },
  },

  // core: pure and sans-IO (D-005). No Node, no DOM, no clocks, no ambient randomness, no other packages.
  {
    files: ['packages/core/src/**/*.ts'],
    ignores: ['packages/core/src/**/*.test.ts'],
    rules: {
      ...banImports(
        { groups: ['node:*', '@fortissimo/*'], exact: nodeBuiltins },
        'core is pure TypeScript: no Node APIs and no other workspace packages (D-005).',
      ),
      'no-restricted-globals': [
        'error',
        ...[
          'window',
          'document',
          'navigator',
          'self',
          'globalThis',
          'process',
          'Buffer',
          'performance',
        ].map((name) => ({
          name,
          message: 'core is sans-IO: inject environment values instead (D-005).',
        })),
        ...[
          'setTimeout',
          'setInterval',
          'setImmediate',
          'queueMicrotask',
          'requestAnimationFrame',
        ].map((name) => ({
          name,
          message: 'core is sans-IO: return effects instead of scheduling (D-005).',
        })),
      ],
      'no-restricted-properties': [
        'error',
        { object: 'Math', property: 'random', message: 'Use the seeded RNG from core/rng.' },
        { object: 'Date', property: 'now', message: 'core is sans-IO: take `now` as a parameter.' },
      ],
    },
  },

  {
    files: ['packages/server/src/**/*.ts'],
    rules: banImports(
      { groups: ['@fortissimo/web', '@fortissimo/sim'] },
      'server may depend only on core.',
    ),
  },
  {
    files: ['packages/sim/src/**/*.ts'],
    rules: banImports(
      { groups: ['@fortissimo/web', '@fortissimo/server'] },
      'sim may depend only on core.',
    ),
  },
  {
    files: ['packages/web/src/**/*.{ts,tsx}'],
    extends: [reactHooks.configs.flat['recommended-latest']],
    languageOptions: { globals: globals.browser },
    rules: banImports(
      { groups: ['@fortissimo/server', '@fortissimo/sim', 'node:*'], exact: nodeBuiltins },
      'web runs in the browser and may depend only on core.',
    ),
  },

  // Tests may use whatever they need.
  {
    files: ['**/*.test.ts', '**/*.test.tsx', 'e2e/**/*.ts'],
    rules: { 'no-console': 'off' },
  },

  prettier,
);
