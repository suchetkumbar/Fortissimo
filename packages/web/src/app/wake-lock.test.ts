import { describe, expect, it } from 'vitest';
import { ScreenWakeLock, type WakeLockEnv, type WakeLockSentinelLike } from './wake-lock.ts';

class FakeSentinel implements WakeLockSentinelLike {
  released = false;
  readonly #listeners: (() => void)[] = [];
  release(): Promise<void> {
    this.released = true;
    for (const l of this.#listeners) l();
    return Promise.resolve();
  }
  addEventListener(_type: 'release', listener: () => void): void {
    this.#listeners.push(listener);
  }
}

function fakeEnv(options: { supported?: boolean; deny?: boolean } = {}) {
  let visible = true;
  let deny = options.deny ?? false;
  const sentinels: FakeSentinel[] = [];
  const listeners = new Set<() => void>();
  const env: WakeLockEnv = {
    request:
      options.supported === false
        ? null
        : () => {
            if (deny) return Promise.reject(new Error('NotAllowedError'));
            const s = new FakeSentinel();
            sentinels.push(s);
            return Promise.resolve(s);
          },
    visible: () => visible,
    onVisibilityChange: (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
  };
  const setVisible = (v: boolean) => {
    visible = v;
    for (const l of listeners) l();
  };
  return {
    env,
    sentinels,
    setVisible,
    listeners,
    allow: () => {
      deny = false;
    },
  };
}

const settle = () => new Promise((r) => setTimeout(r, 0));

describe('ScreenWakeLock', () => {
  it('holds the lock while started and asks again after the page was hidden', async () => {
    const f = fakeEnv();
    const lock = new ScreenWakeLock(f.env);
    lock.start();
    await settle();
    expect(lock.state).toBe('held');

    // hiding the page releases the lock (the browser does this)
    await f.sentinels[0]?.release();
    f.setVisible(false);
    await settle();
    expect(lock.state).toBe('released');
    expect(f.sentinels).toHaveLength(1);

    f.setVisible(true);
    await settle();
    expect(lock.state).toBe('held');
    expect(f.sentinels).toHaveLength(2);
  });

  it('does not stack requests while it holds the lock', async () => {
    const f = fakeEnv();
    const lock = new ScreenWakeLock(f.env);
    lock.start();
    await settle();
    f.setVisible(true);
    await settle();
    expect(f.sentinels).toHaveLength(1);
  });

  it('releases on stop and stops listening', async () => {
    const f = fakeEnv();
    const lock = new ScreenWakeLock(f.env);
    lock.start();
    await settle();
    lock.stop();
    expect(f.sentinels[0]?.released).toBe(true);
    expect(f.listeners.size).toBe(0);
    expect(lock.state).toBe('released');
  });

  it('reports denial and retries on the next visibility change', async () => {
    const f = fakeEnv({ deny: true });
    const lock = new ScreenWakeLock(f.env);
    lock.start();
    await settle();
    expect(lock.state).toBe('denied');
    f.allow();
    f.setVisible(true);
    await settle();
    expect(lock.state).toBe('held');
  });

  it('says so when the browser has no Wake Lock', () => {
    const lock = new ScreenWakeLock(fakeEnv({ supported: false }).env);
    lock.start();
    expect(lock.state).toBe('unsupported');
  });

  it('releases a lock that arrives after stop', async () => {
    let resolve: ((s: WakeLockSentinelLike) => void) | null = null;
    const sentinel = new FakeSentinel();
    const env: WakeLockEnv = {
      request: () =>
        new Promise((r) => {
          resolve = r;
        }),
      visible: () => true,
      onVisibilityChange: () => () => undefined,
    };
    const lock = new ScreenWakeLock(env);
    lock.start();
    lock.stop();
    (resolve as ((s: WakeLockSentinelLike) => void) | null)?.(sentinel);
    await settle();
    expect(sentinel.released).toBe(true);
    expect(lock.state).toBe('released');
  });
});
