/**
 * A friendly default name from the user agent, e.g. "Android phone (Chrome)". Modern browsers hide
 * the device model, so this names the kind of device and the browser; people can edit it.
 */
export function defaultDeviceName(userAgent: string): string {
  const device = deviceKind(userAgent);
  const browser = browserName(userAgent);
  if (device === null) return 'Web guest';
  return (browser === null ? device : `${device} (${browser})`).slice(0, 40);
}

function deviceKind(ua: string): string | null {
  if (/Android/i.test(ua)) return /Mobile/i.test(ua) ? 'Android phone' : 'Android tablet';
  if (/iPhone/i.test(ua)) return 'iPhone';
  if (/iPad/i.test(ua)) return 'iPad';
  if (/Macintosh|Mac OS X/i.test(ua)) return 'Mac';
  if (/Windows/i.test(ua)) return 'Windows PC';
  if (/CrOS/i.test(ua)) return 'Chromebook';
  if (/Linux|X11/i.test(ua)) return 'Linux PC';
  return null;
}

function browserName(ua: string): string | null {
  if (/Edg(A|iOS)?\//.test(ua)) return 'Edge';
  if (ua.includes('SamsungBrowser/')) return 'Samsung Internet';
  if (ua.includes('OPR/')) return 'Opera';
  if (/Firefox\/|FxiOS\//.test(ua)) return 'Firefox';
  if (/Chrome\/|CriOS\//.test(ua)) return 'Chrome';
  if (/Version\/[\d.]+.*Safari\//.test(ua)) return 'Safari';
  return null;
}
