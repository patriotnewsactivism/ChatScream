import { describe, it, expect } from 'vitest';
import {
  computeTallyStates,
  diffTallyStates,
  guestActionToTally,
  tallyToGuestAction,
} from '../tally';

describe('tally', () => {
  it('marks program red, preview green, the rest off', () => {
    const states = computeTallyStates('camera', 'screen', ['camera', 'screen', 'guest:1']);
    expect(states).toEqual({ camera: 'program', screen: 'preview', 'guest:1': 'off' });
  });

  it('program wins when a source is on both buses', () => {
    expect(computeTallyStates('camera', 'camera', ['camera']).camera).toBe('program');
  });

  it('handles empty buses', () => {
    expect(computeTallyStates(null, null, ['camera', 'screen'])).toEqual({
      camera: 'off',
      screen: 'off',
    });
  });

  it('maps tally states to guest-control actions and back', () => {
    expect(tallyToGuestAction('program')).toBe('tally-program');
    expect(tallyToGuestAction('preview')).toBe('tally-preview');
    expect(tallyToGuestAction('off')).toBe('tally-off');
    expect(guestActionToTally('tally-program')).toBe('program');
    expect(guestActionToTally('tally-preview')).toBe('preview');
    expect(guestActionToTally('tally-off')).toBe('off');
    expect(guestActionToTally('mute-mic')).toBeNull();
  });

  it('diffs tally maps into only the changed sources', () => {
    const changes = diffTallyStates(
      { camera: 'program', screen: 'off' },
      { camera: 'program', screen: 'preview' },
    );
    expect(changes).toEqual([{ sourceId: 'screen', state: 'preview' }]);
    expect(diffTallyStates({ camera: 'program' }, { camera: 'program' })).toEqual([]);
  });
});
