import { describe, expect, it } from 'vitest';
import { loadConfig } from './config.ts';

describe('loadConfig', () => {
  it('uses LAN-friendly defaults', () => {
    const config = loadConfig({});
    expect(config.host).toBe('0.0.0.0');
    expect(config.port).toBe(8443);
    expect(config.logLevel).toBe('info');
    expect(config.certDir).toMatch(/\.certs$/);
    expect(config.webDistDir).toMatch(/dist$/);
  });

  it('reads overrides from the environment', () => {
    const config = loadConfig({
      FORTISSIMO_HOST: '127.0.0.1',
      FORTISSIMO_PORT: '9443',
      FORTISSIMO_LOG_LEVEL: 'debug',
      FORTISSIMO_CERT_DIR: '/tmp/certs',
      FORTISSIMO_WEB_DIST_DIR: '/tmp/web',
    });
    expect(config).toEqual({
      host: '127.0.0.1',
      port: 9443,
      logLevel: 'debug',
      certDir: '/tmp/certs',
      webDistDir: '/tmp/web',
      trustProxy: false,
    });
  });

  it.each(['0', '65536', 'abc', '80.5', ''])('rejects port %j', (port) => {
    expect(() => loadConfig({ FORTISSIMO_PORT: port })).toThrow(/FORTISSIMO_PORT/);
  });

  it('rejects an unknown log level', () => {
    expect(() => loadConfig({ FORTISSIMO_LOG_LEVEL: 'loud' })).toThrow(/FORTISSIMO_LOG_LEVEL/);
  });
});

describe('FORTISSIMO_TRUST_PROXY', () => {
  it('is off unless set to 1 or true', () => {
    expect(loadConfig({}).trustProxy).toBe(false);
    expect(loadConfig({ FORTISSIMO_TRUST_PROXY: '1' }).trustProxy).toBe(true);
    expect(loadConfig({ FORTISSIMO_TRUST_PROXY: 'true' }).trustProxy).toBe(true);
    expect(loadConfig({ FORTISSIMO_TRUST_PROXY: '0' }).trustProxy).toBe(false);
  });
});
