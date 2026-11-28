/** The Android app's package (D-030 placeholder id; keep in sync with android/app/build.gradle.kts). */
export const ANDROID_PACKAGE = 'dev.fortissimo.app';

/**
 * Chrome-on-Android intent URL that opens fortissimo://join?server=…&token=… in the app, or stays
 * on `fallbackUrl` (this page) when the app isn't installed.
 */
export function androidAppIntentUrl(
  origin: string,
  roomToken: string,
  fallbackUrl: string,
): string {
  const query = `server=${encodeURIComponent(origin)}&token=${encodeURIComponent(roomToken)}`;
  return (
    `intent://join?${query}#Intent;scheme=fortissimo;package=${ANDROID_PACKAGE};` +
    `S.browser_fallback_url=${encodeURIComponent(fallbackUrl)};end`
  );
}

export function isAndroid(userAgent: string): boolean {
  return /Android/i.test(userAgent);
}
