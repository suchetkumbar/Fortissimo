/** The parts of the Screen Wake Lock API this uses, so tests can substitute fakes. */
export interface WakeLockSentinelLike {
  readonly released: boolean;
  release(): Promise<void>;
  addEventListener(type: 'release', listener: () => void): void;
}

export interface WakeLockEnv {
  readonly request: ((type: 'screen') => Promise<WakeLockSentinelLike>) | null;
  readonly visible: () => boolean;
  readonly onVisibilityChange: (listener: () => void) => () => void;
}

export type WakeLockState = 'unsupported' | 'held' | 'released' | 'denied';

/**
 * Keeps the screen on while joined (BRIEF Phase 1). The browser drops the lock whenever the page
 * is hidden, so it is requested again each time the page becomes visible.
 */
export class ScreenWakeLock {
  readonly #env: WakeLockEnv;
  readonly #onChange: () => void;
  #sentinel: WakeLockSentinelLike | null = null;
  #state: WakeLockState;
  #active = false;
  #unlisten: (() => void) | null = null;

  constructor(env: WakeLockEnv, onChange: () => void = () => undefined) {
    this.#env = env;
    this.#onChange = onChange;
    this.#state = env.request === null ? 'unsupported' : 'released';
  }

  get state(): WakeLockState {
    return this.#state;
  }

  start(): void {
    if (this.#env.request === null || this.#active) return;
    this.#active = true;
    this.#unlisten = this.#env.onVisibilityChange(() => {
      if (this.#env.visible()) void this.#acquire();
    });
    void this.#acquire();
  }

  stop(): void {
    this.#active = false;
    this.#unlisten?.();
    this.#unlisten = null;
    const sentinel = this.#sentinel;
    this.#sentinel = null;
    if (sentinel !== null && !sentinel.released) void sentinel.release().catch(() => undefined);
    if (this.#state === 'held') this.#set('released');
  }

  async #acquire(): Promise<void> {
    const request = this.#env.request;
    if (request === null || !this.#active || !this.#env.visible()) return;
    if (this.#sentinel !== null && !this.#sentinel.released) return;
    try {
      const sentinel = await request('screen');
      if (!this.#isActive()) {
        // stopped while the request was pending
        void sentinel.release().catch(() => undefined);
        return;
      }
      this.#sentinel = sentinel;
      sentinel.addEventListener('release', () => {
        if (this.#sentinel === sentinel) this.#set('released');
      });
      this.#set('held');
    } catch {
      // not allowed right now (battery saver, not visible): tried again on the next visibility
      this.#set('denied');
    }
  }

  /** A method, not the field, so the check after an await is not narrowed away. */
  #isActive(): boolean {
    return this.#active;
  }

  #set(state: WakeLockState): void {
    if (state === this.#state) return;
    this.#state = state;
    this.#onChange();
  }
}

/** The real browser environment. */
export function browserWakeLockEnv(): WakeLockEnv {
  // missing on older Safari and Firefox, whatever the DOM typings say
  const wakeLock = (
    navigator as { wakeLock?: { request(type: 'screen'): Promise<WakeLockSentinelLike> } }
  ).wakeLock;
  return {
    request: wakeLock === undefined ? null : (type) => wakeLock.request(type),
    visible: () => document.visibilityState === 'visible',
    onVisibilityChange: (listener) => {
      document.addEventListener('visibilitychange', listener);
      return () => {
        document.removeEventListener('visibilitychange', listener);
      };
    },
  };
}
