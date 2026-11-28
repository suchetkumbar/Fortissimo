import { describe, expect, it } from 'vitest';
import { androidAppIntentUrl, isAndroid } from './app-link.ts';

describe('androidAppIntentUrl', () => {
  it('carries the same server and token as the app deep link expects', () => {
    const url = androidAppIntentUrl(
      'https://192.168.1.23:5173',
      'AbCdEfGhIjKlMnOpQrStUv',
      'https://192.168.1.23:5173/r/AbCdEfGhIjKlMnOpQrStUv',
    );
    expect(url).toBe(
      'intent://join?server=https%3A%2F%2F192.168.1.23%3A5173&token=AbCdEfGhIjKlMnOpQrStUv' +
        '#Intent;scheme=fortissimo;package=dev.fortissimo.app;' +
        'S.browser_fallback_url=https%3A%2F%2F192.168.1.23%3A5173%2Fr%2FAbCdEfGhIjKlMnOpQrStUv;end',
    );
  });

  it('detects Android browsers', () => {
    expect(isAndroid('Mozilla/5.0 (Linux; Android 14; K) Chrome/131 Mobile')).toBe(true);
    expect(isAndroid('Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X)')).toBe(false);
  });
});
