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
