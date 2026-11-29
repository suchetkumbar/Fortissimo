import { describe, expect, it } from 'vitest';
import { playerStatusText } from './GuestJoinScreen.tsx';
import { stageLabel } from './PulseStage.tsx';

describe('playerStatusText', () => {
  it('says nothing while the room is not playing', () => {
    expect(playerStatusText('idle', false)).toBeNull();
    expect(playerStatusText('playing', false)).toBeNull();
  });

  it('tells the guest whether this device is making sound', () => {
    expect(playerStatusText('playing', true)).toBe('This device is playing');
    expect(playerStatusText('scheduled', true)).toBe('Starting…');
    expect(playerStatusText('waitingForTrack', true)).toBe('Getting the song…');
    expect(playerStatusText('waitingForClock', true)).toBe('Syncing the clock…');
    expect(playerStatusText('idle', true)).toBe('Not playing on this device');
  });
});

describe('stageLabel', () => {
  it('counts the speakers for screen readers', () => {
    expect(stageLabel([{ self: true, state: 'ok' }])).toBe('1 speaker in the room');
    expect(
      stageLabel([
        { self: true, state: 'ok' },
        { self: false, state: 'known' },
      ]),
    ).toBe('2 speakers in the room');
  });
});
