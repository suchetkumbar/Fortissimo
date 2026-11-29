import { describe, expect, it } from 'vitest';
import { audioNotice } from './GuestJoinScreen.tsx';

describe('audioNotice', () => {
  it('is quiet while audio runs and the screen is kept on', () => {
    expect(audioNotice('running', 'held')).toBeNull();
    expect(audioNotice('running', 'released')).toBeNull();
  });

  it('asks for a tap when the browser paused audio', () => {
    expect(audioNotice('suspended', 'held')).toMatch(/Resume audio/);
    expect(audioNotice('interrupted', null)).toMatch(/Resume audio/);
  });

  it('warns about screen lock when the screen cannot be kept on', () => {
    expect(audioNotice('running', 'unsupported')).toMatch(/screen on/);
    expect(audioNotice('running', 'denied')).toMatch(/screen on/);
  });

  it('explains when there is no audio at all', () => {
    expect(audioNotice(null, null)).toMatch(/can’t play audio/);
    expect(audioNotice('closed', 'held')).toMatch(/Reload/);
  });
});
