import { defineConfig, devices } from '@playwright/test';
import { env } from 'node:process';

const isCi = env['CI'] !== undefined;
const webUrl = 'https://localhost:5173';
const apiUrl = 'https://localhost:8443/api/health';

// Both servers need the dev certificate: run `pnpm cert` once (CI does it before e2e).
export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  forbidOnly: isCi,
  retries: 0,
  reporter: isCi ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: webUrl,
    // Playwright's browsers don't trust the local dev CA.
    ignoreHTTPSErrors: true,
    trace: 'retain-on-failure',
  },
  projects: [
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
        // A fake microphone (a test tone) with the permission pre-granted.
        permissions: ['microphone'],
        launchOptions: {
          args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
        },
      },
    },
    { name: 'webkit', use: { ...devices['Desktop Safari'] } },
  ],
  webServer: [
    {
      command: 'pnpm --filter @fortissimo/server start',
      url: apiUrl,
      ignoreHTTPSErrors: true,
      reuseExistingServer: !isCi,
      timeout: 60_000,
    },
    {
      command: 'pnpm --filter @fortissimo/web dev',
      url: webUrl,
      ignoreHTTPSErrors: true,
      reuseExistingServer: !isCi,
      timeout: 60_000,
    },
  ],
});
