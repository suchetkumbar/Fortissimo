import { expect, test } from '@playwright/test';

test('the app runs in a secure, cross-origin isolated context', async ({ page }) => {
  await page.goto('/');
  const context = await page.evaluate(() => ({
    isSecureContext: window.isSecureContext,
    crossOriginIsolated: window.crossOriginIsolated,
    sharedArrayBuffer: typeof SharedArrayBuffer === 'function',
  }));
  expect(context).toEqual({
    isSecureContext: true,
    crossOriginIsolated: true,
    sharedArrayBuffer: true,
  });
});

test('the API is reachable through the dev proxy', async ({ request }) => {
  const res = await request.get('/api/health');
  expect(res.ok()).toBe(true);
  expect(await res.json()).toMatchObject({ ok: true, protocolVersion: 1 });
});
