import { expect, test, type Page } from '@playwright/test';
import { createRng, encodeWav, type TimelineEpoch } from '@fortissimo/core';
import { ProtocolClient } from '@fortissimo/server/testing';
import { readFileSync } from 'node:fs';
import { platform } from 'node:process';
import { resolve } from 'node:path';

// BRIEF Phase 1 acceptance: a host and 3 guests join, the fixture uploads, every guest receives
// the same schedule, and decode alignment passes (Chromium here; WebKit in CI, D-019).
// Needs ffmpeg where the server runs.

const ca = readFileSync(resolve(import.meta.dirname, '../.certs/ca.crt'), 'utf8');

/** 20 s of smoothed noise at 44.1 kHz (long enough to still play when the late guest joins). */
function fixture(): Buffer {
  const rateHz = 44_100;
  const rng = createRng(11);
  let a = 0;
  const left = Float32Array.from(
    { length: 20 * rateHz },
    () => (a = 0.9 * a + rng.normal(0, 0.05)),
  );
  return Buffer.from(encodeWav({ sampleRateHz: rateHz, channels: [left, left.map((v) => -v)] }));
}

async function joinAsGuest(page: Page, joinPath: string, name: string) {
  await page.goto(joinPath);
  await page.getByLabel('Name for this device').fill(name);
  await page.getByRole('button', { name: 'Join', exact: true }).click();
  await expect(page.getByTestId('sync-status')).toHaveText(/^In sync/, { timeout: 15_000 });
}

async function epochOn(page: Page): Promise<TimelineEpoch> {
  const raw = await page.getByTestId('now-playing').getAttribute('data-epoch');
  return JSON.parse(raw ?? 'null') as TimelineEpoch;
}

test.describe('a party: one host, three guests', () => {
  test('every guest prepares the track and gets the same schedule', async ({
    browser,
    request,
    browserName,
  }) => {
    test.skip(
      browserName === 'webkit' && platform === 'win32',
      'Playwright WebKit on Windows has no Web Audio (D-019)',
    );
    test.setTimeout(90_000);
    const created = (await (await request.post('/api/rooms')).json()) as {
      roomToken: string;
      hostToken: string;
      joinPath: string;
    };
    const host = await ProtocolClient.connect('wss://localhost:8443/ws', { ca });
    const contexts = await Promise.all([1, 2, 3].map(() => browser.newContext()));
    try {
      await host.join({
        roomToken: created.roomToken,
        deviceName: 'Test host',
        hostToken: created.hostToken,
      });
      const pages = await Promise.all(contexts.map((c) => c.newPage()));
      await Promise.all(
        pages.map((p, i) => joinAsGuest(p, created.joinPath, `Guest ${String(i + 1)}`)),
      );

      const upload = await request.post(`/api/rooms/${created.roomToken}/tracks`, {
        headers: { authorization: `Bearer ${created.hostToken}` },
        multipart: { file: { name: 'Party Noise.wav', mimeType: 'audio/wav', buffer: fixture() } },
      });
      expect(upload.status()).toBe(201);
      const track = (await upload.json()) as { trackId: string };

      // decode alignment passed on every guest: they report ready for this track
      for (const page of pages) {
        await expect(page.getByTestId('tracks-status')).toHaveText('1 track ready', {
          timeout: 30_000,
        });
      }
      await host.waitFor(
        'roomState',
        (m) =>
          m.room.devices.filter(
            (d) => d.role === 'guest' && d.readyTrackIds.includes(track.trackId),
          ).length === 3,
        10_000,
      );

      host.hostAction({ kind: 'play', trackId: track.trackId });
      const epoch = (await host.waitFor('timeline', (m) => m.epoch.state === 'playing')).epoch;
      for (const page of pages) {
        await expect(page.getByTestId('now-playing')).toHaveText('Party Noise');
        await expect(page.getByTestId('play-state')).toHaveText(/^Playing on \d speakers?$/);
        expect(await epochOn(page)).toEqual(epoch);
      }

      // a late joiner gets the same epoch in its welcome
      const late = await contexts[0]?.newPage();
      if (late === undefined) throw new Error('no context');
      await joinAsGuest(late, created.joinPath, 'Late guest');
      await expect(late.getByTestId('now-playing')).toHaveText('Party Noise');
      expect(await epochOn(late)).toEqual(epoch);
      expect(host.invalidFrames).toEqual([]);
    } finally {
      host.close();
      await Promise.all(contexts.map((c) => c.close()));
    }
  });
});
