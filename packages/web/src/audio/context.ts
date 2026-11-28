/**
 * The page's single AudioContext. Browsers only start audio after a user gesture (pitfall 2), so
 * `unlockAudio` must be called from the Join tap; it creates the context and resumes it.
 */
let context: AudioContext | null = null;

export function unlockAudio(): AudioContext | null {
  if (typeof AudioContext !== 'function') return null;
  context ??= new AudioContext({ latencyHint: 'interactive' });
  void context.resume();
  return context;
}

export function currentAudioContext(): AudioContext | null {
  return context;
}

/** Maps the browser's state to the protocol's audio states. */
export function audioState(): 'suspended' | 'running' | 'closed' | 'interrupted' {
  const state: string = context?.state ?? 'suspended';
  if (state === 'running' || state === 'closed' || state === 'interrupted') return state;
  return 'suspended';
}
