import { defineConfig, devices } from '@playwright/test';
import { env } from 'node:process';

const isCi = env['CI'] !== undefined;
const webUrl = 'http://localhost:5173';

export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  forbidOnly: isCi,
  retries: 0,
  reporter: isCi ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: webUrl,
    trace: 'retain-on-failure',
  },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    { name: 'webkit', use: { ...devices['Desktop Safari'] } },
  ],
  webServer: {
    command: 'pnpm --filter @fortissimo/web dev',
    url: webUrl,
    reuseExistingServer: !isCi,
    timeout: 60_000,
  },
});
