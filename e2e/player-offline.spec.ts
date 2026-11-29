import { expect, test } from '@playwright/test';
import { platform } from 'node:process';
import type * as Core from '../packages/core/src/index.ts';
import type * as Player from '../packages/web/src/audio/player.ts';

/**
 * The web player against real Web Audio: an OfflineAudioContext renders 20 s while the player is
 * ticked every 250 ms of render time (via suspend()). The server clock runs 200 ppm fast relative
 * to the device, so the controller must trim playbackRate. Each 1-sample click in the track must
 * come out exactly where the player's own position accounting says (± 1 sample).
 */
test('web player: rendered position matches its accounting through rate trims', async ({
  page,
  browserName,
}) => {
  test.skip(
    browserName === 'webkit' && platform === 'win32',
    'Playwright WebKit on Windows has no Web Audio (D-019)',
  );
  await page.goto('/');
  const result = await page.evaluate(async () => {
    const playerPath = '/src/audio/player.ts';
    const corePath = '/@id/@fortissimo/core';
    const { WebPlayer } = (await import(/* @vite-ignore */ playerPath)) as typeof Player;
    const core = (await import(/* @vite-ignore */ corePath)) as typeof Core;

    const rate = 48_000;
    const seconds = 20;
    const ctx = new OfflineAudioContext({
      numberOfChannels: 1,
      length: rate * seconds,
      sampleRate: rate,
    });
    // the track: a click at 0.5 s and then every 0.75 s of track time
    const trackSec = 30;
    const buffer = ctx.createBuffer(1, rate * trackSec, rate);
    const clicks: number[] = [];
    for (let t = 0.5; t < trackSec; t += 0.75) {
      clicks.push(t);
      buffer.getChannelData(0)[Math.round(t * rate)] = 1;
    }
    const base = 1.8e12;
    const player = new WebPlayer(ctx, {
      perfNow: () => ctx.currentTime * 1000,
      // server time runs 200 ppm fast: S = base + P·(1 + 200e-6)
      syncMap: () => core.linearMap(0 as never, base as never, 1 + 200e-6),
      correctionMs: () => 0,
      gain: () => 1,
      track: () => ({ buffer, decodeOffsetSec: 0, durationSec: trackSec }),
    });
    const segments: { a: number; pos: number | null }[] = [];
    for (let t = 0.25; t < seconds; t += 0.25) {
      void ctx.suspend(t).then(() => {
        if (Math.abs(t - 1) < 1e-9) {
          player.setEpoch({
            state: 'playing',
            epochId: 1,
            trackId: 'a'.repeat(64),
            anchorServerMs: base + 2_000,
            anchorPositionSec: 0,
          });
        }
        player.tick();
        segments.push({ a: ctx.currentTime, pos: player.renderedPositionAt(ctx.currentTime) });
        void ctx.resume();
      });
    }
    const rendered = await ctx.startRendering();
    const out = rendered.getChannelData(0);

    // predicted audio time of each click: solve renderedPositionAt(A) = click by bisection
    const predict = (click: number) => {
      let lo = 0;
      let hi = seconds;
      for (let i = 0; i < 80; i += 1) {
        const mid = (lo + hi) / 2;
        const pos = player.renderedPositionAt(mid);
        if (pos === null || pos < click) lo = mid;
        else hi = mid;
      }
      return hi;
    };
    const errors: number[] = [];
    for (const click of clicks) {
      const at = predict(click);
      if (at > seconds - 0.1 || player.renderedPositionAt(at) === null) continue;
      // centroid of the (interpolated) click around the prediction
      const center = Math.round(at * rate);
      let sum = 0;
      let weighted = 0;
      for (let i = center - 8; i <= center + 8; i += 1) {
        const v = Math.abs(out[i] ?? 0);
        sum += v;
        weighted += v * i;
      }
      errors.push(sum > 0.5 ? weighted / sum - at * rate : Number.NaN);
    }
    return { errors, rate: player.rate, finalPos: segments[segments.length - 1]?.pos ?? null };
  });

  expect(result.errors.length).toBeGreaterThan(15);
  for (const e of result.errors) expect(Math.abs(e)).toBeLessThan(1);
  // the controller did trim (the track ran ~200 ppm fast against this device's clock)
  expect(result.rate).toBeGreaterThan(1.00005);
});
