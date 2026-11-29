import { expect, test } from '@playwright/test';
import { createRng, encodeWav } from '@fortissimo/core';
import { ProtocolClient } from '@fortissimo/server/testing';
import { readFileSync } from 'node:fs';
import { platform } from 'node:process';
import { resolve } from 'node:path';

// Needs ffmpeg where the server runs (CI installs it; locally: README, "Prerequisites").

const ca = readFileSync(resolve(import.meta.dirname, '../.certs/ca.crt'), 'utf8');

/** 3 s of smoothed noise at 44.1 kHz, so the browser must resample to its context rate. */
function testTrack(): Buffer {
  const rateHz = 44_100;
  const rng = createRng(7);
  let a = 0;
  const left = Float32Array.from({ length: 3 * rateHz }, () => (a = 0.9 * a + rng.normal(0, 0.05)));
  return Buffer.from(encodeWav({ sampleRateHz: rateHz, channels: [left, left.map((v) => -v)] }));
}

test.describe('track delivery and decode alignment (web fallback)', () => {
  test('a browser guest downloads, verifies, decodes and aligns an uploaded track', async ({
    page,
    request,
    browserName,
  }) => {
    test.skip(
      browserName === 'webkit' && platform === 'win32',
      'Playwright WebKit on Windows has no Web Audio (D-019)',
    );
    const created = (await (await request.post('/api/rooms')).json()) as {
      roomToken: string;
      hostToken: string;
      joinPath: string;
    };
    const host = await ProtocolClient.connect('wss://localhost:8443/ws', { ca });
    try {
      await host.join({
        roomToken: created.roomToken,
        deviceName: 'Test host',
        hostToken: created.hostToken,
      });

      await page.goto(created.joinPath);
      await page.getByLabel('Name for this device').fill('E2E guest');
      await page.getByRole('button', { name: 'Join', exact: true }).click();
      await expect(page.getByTestId('sync-status')).toHaveText(/^In sync/, { timeout: 10_000 });

      const upload = await request.post(`/api/rooms/${created.roomToken}/tracks`, {
        headers: { authorization: `Bearer ${created.hostToken}` },
        multipart: { file: { name: 'E2E Noise.wav', mimeType: 'audio/wav', buffer: testTrack() } },
      });
      expect(upload.status()).toBe(201);
      const track = (await upload.json()) as { trackId: string; title: string };
      expect(track.title).toBe('E2E Noise');

      await expect(page.getByTestId('tracks-status')).toHaveText('1 track ready', {
        timeout: 20_000,
      });
      const state = await host.waitFor('roomState', (m) =>
        m.room.devices.some(
          (d) => d.name === 'E2E guest' && d.readyTrackIds.includes(track.trackId),
        ),
      );
      expect(state.room.queue.map((q) => q.title)).toEqual(['E2E Noise']);
      expect(host.invalidFrames).toEqual([]);
    } finally {
      host.close();
    }
  });
});
