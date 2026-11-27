import { expect, test, type Page } from '@playwright/test';
import { platform } from 'node:process';

const row = (page: Page, id: string) => page.locator(`[data-check="${id}"]`);

/**
 * Playwright's WebKit build for Windows ships without Web Audio and media devices
 * (AudioContext, AudioWorkletNode and navigator.mediaDevices are undefined). The Linux build used
 * in CI has them, so audio tests run there (D-019).
 */
const NO_WEBKIT_AUDIO_ON_WINDOWS = 'Playwright WebKit on Windows has no Web Audio (D-019)';
const webkitLacksAudio = (browserName: string) => browserName === 'webkit' && platform === 'win32';

async function readReport(page: Page): Promise<Record<string, unknown>> {
  const text = await page.getByTestId('report').textContent();
  return JSON.parse(text ?? '{}') as Record<string, unknown>;
}

test.describe('device check page', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/');
    await page.getByRole('link', { name: 'Check this device' }).click();
    await expect(page.getByRole('heading', { name: 'Device check' })).toBeVisible();
  });

  test('reports a secure, cross-origin isolated context', async ({ page }) => {
    for (const id of ['secureContext', 'crossOriginIsolated', 'sharedArrayBuffer']) {
      await expect(row(page, id), id).toHaveAttribute('data-status', 'ok');
    }
    const report = await readReport(page);
    expect(report['timerResolutionMs']).toEqual(expect.any(Number));
  });

  test('reports Web Audio and AudioWorklet support', async ({ page, browserName }) => {
    test.skip(webkitLacksAudio(browserName), NO_WEBKIT_AUDIO_ON_WINDOWS);
    for (const id of ['audioContext', 'audioWorklet', 'getUserMedia']) {
      await expect(row(page, id), id).toHaveAttribute('data-status', 'ok');
    }
  });

  test('measures the audio output after a tap', async ({ page, browserName }) => {
    test.skip(webkitLacksAudio(browserName), NO_WEBKIT_AUDIO_ON_WINDOWS);
    await page.getByRole('button', { name: 'Run audio checks' }).click();
    await expect(row(page, 'sampleRate')).toBeVisible({ timeout: 10_000 });
    await expect(row(page, 'workletModule')).toHaveAttribute('data-status', 'ok');

    const audio = (await readReport(page))['audio'] as Record<string, unknown>;
    expect(audio['sampleRateHz']).toBeGreaterThanOrEqual(8_000);
    expect(audio['sampleRateHz']).toBeLessThanOrEqual(192_000);
    expect(audio['outputTimestamp']).toHaveProperty('status');
    test.info().annotations.push({ type: 'audio', description: JSON.stringify(audio) });
  });

  test('checks the microphone with processing off', async ({ page, browserName }) => {
    test.skip(browserName !== 'chromium', 'only the Chromium project has a fake capture device');
    await page.getByRole('button', { name: 'Test microphone' }).click();
    await expect(row(page, 'micPermission')).toHaveAttribute('data-status', 'ok');
    for (const id of ['echoCancellation', 'noiseSuppression', 'autoGainControl']) {
      await expect(row(page, id), id).toHaveAttribute('data-status', 'ok');
    }
  });

  test('reports missing audio honestly where the browser has none', async ({
    page,
    browserName,
  }) => {
    test.skip(!webkitLacksAudio(browserName), 'only meaningful where Web Audio is missing');
    await expect(row(page, 'audioContext')).toHaveAttribute('data-status', 'fail');
    await page.getByRole('button', { name: 'Run audio checks' }).click();
    await expect(page.getByText(/Audio check failed/)).toBeVisible();
  });
});
