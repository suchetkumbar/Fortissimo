import { expect, test } from '@playwright/test';
import { ProtocolClient } from '@fortissimo/server/testing';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

interface CreatedRoom {
  roomToken: string;
  hostToken: string;
  code: string;
  joinPath: string;
}

const ca = readFileSync(resolve(import.meta.dirname, '../.certs/ca.crt'), 'utf8');

test.describe('web guest join (fallback client)', () => {
  test('a browser guest joins a room hosted by the test host and syncs its clock', async ({
    page,
    request,
  }) => {
    const created = (await (await request.post('/api/rooms')).json()) as CreatedRoom;
    const host = await ProtocolClient.connect('wss://localhost:8443/ws', { ca });
    try {
      await host.join({
        roomToken: created.roomToken,
        deviceName: 'Test host',
        hostToken: created.hostToken,
      });

      await page.goto(created.joinPath);
      await expect(page.getByRole('heading', { name: 'Join the party' })).toBeVisible();
      await page.getByLabel('Name for this device').fill('E2E guest');
      await page.getByRole('button', { name: 'Join', exact: true }).click();

      await expect(page.getByTestId('sync-status')).toHaveText(/^In sync · ±\d+\.\d ms$/, {
        timeout: 10_000,
      });
      await expect(page.getByRole('heading', { name: `Party ${created.code}` })).toBeVisible();

      const state = await host.waitFor('roomState', (m) =>
        m.room.devices.some((d) => d.name === 'E2E guest' && d.connected && d.role === 'guest'),
      );
      expect(state.room.devices).toHaveLength(2);

      await page.getByRole('button', { name: 'Show details' }).click();
      await expect(page.locator('[data-field="Clock offset"]')).toHaveText(/^-?\d+\.\d{3} ms$/);
      await expect(page.locator('[data-field="Invalid frames"]')).toHaveText('0');
      expect(host.invalidFrames).toEqual([]);
    } finally {
      host.close();
    }
  });

  test('an expired or wrong link says so in plain words', async ({ page }) => {
    await page.goto(`/r/${'x'.repeat(22)}`);
    await page.getByRole('button', { name: 'Join', exact: true }).click();
    await expect(page.getByTestId('sync-status')).toHaveText(/doesn’t work any more/);
  });
});

test.describe('opening the Android app from the web join page', () => {
  const token = 'AbCdEfGhIjKlMnOpQrStUv';

  test('Android browsers get an "Open in the Fortissimo app" intent link', async ({ browser }) => {
    const context = await browser.newContext({
      ignoreHTTPSErrors: true,
      userAgent:
        'Mozilla/5.0 (Linux; Android 14; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
    });
    const page = await context.newPage();
    await page.goto(`https://localhost:5173/r/${token}`);
    const link = page.getByRole('link', { name: 'Open in the Fortissimo app' });
    await expect(link).toHaveAttribute(
      'href',
      `intent://join?server=${encodeURIComponent('https://localhost:5173')}&token=${token}` +
        '#Intent;scheme=fortissimo;package=dev.fortissimo.app;' +
        `S.browser_fallback_url=${encodeURIComponent(`https://localhost:5173/r/${token}`)};end`,
    );
    await context.close();
  });

  test('other browsers do not see it', async ({ browser }) => {
    const context = await browser.newContext({
      ignoreHTTPSErrors: true,
      userAgent:
        'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 Version/18.1 Mobile Safari/604.1',
    });
    const page = await context.newPage();
    await page.goto(`https://localhost:5173/r/${token}`);
    await expect(page.getByRole('heading', { name: 'Join the party' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Open in the Fortissimo app' })).toHaveCount(0);
    await context.close();
  });
});
