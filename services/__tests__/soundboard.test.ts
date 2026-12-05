import { describe, it, expect, vi } from 'vitest';
import { Soundboard, BUILTIN_SOUND_EFFECTS, SOUNDBOARD_CHANNEL_ID } from '../soundboard';
import { FakeAudioContext, nodesOf } from './fakeAudio';

const makeBoard = () => {
  const ctx = new FakeAudioContext();
  const board = new Soundboard({ createContext: () => ctx as unknown as AudioContext });
  return { board, ctx };
};

describe('soundboard', () => {
  it('ships eight built-in effects', () => {
    expect(BUILTIN_SOUND_EFFECTS).toHaveLength(8);
    expect(BUILTIN_SOUND_EFFECTS.map((e) => e.id)).toContain('airhorn');
    expect(BUILTIN_SOUND_EFFECTS.map((e) => e.id)).toContain('rimshot');
    expect(SOUNDBOARD_CHANNEL_ID).toBe('soundboard');
  });

  it('initializes into a stream the mixer can attach', () => {
    const { board } = makeBoard();
    expect(board.initialized).toBe(false);
    const stream = board.initialize();
    expect(board.initialized).toBe(true);
    expect(board.getStream()).toBe(stream);
    expect(stream.getAudioTracks()).toHaveLength(1);
    // A second initialize returns the same stream.
    expect(board.initialize()).toBe(stream);
  });

  it('refuses to play unknown effects or an uninitialized board', () => {
    const { board } = makeBoard();
    expect(board.play('airhorn')).toBe(false);
    expect(board.play('not-a-sound')).toBe(false);
    board.initialize();
    expect(board.play('not-a-sound')).toBe(false);
  });

  it('builds the synth graph for each effect', () => {
    const { board, ctx } = makeBoard();
    board.initialize();
    for (const effect of BUILTIN_SOUND_EFFECTS) {
      expect(board.play(effect.id)).toBe(true);
      expect(board.listActive()).toContain(effect.id);
      board.stop(effect.id);
      expect(board.listActive()).not.toContain(effect.id);
    }
    // Every effect created oscillators and/or buffer sources.
    expect(nodesOf(ctx, 'oscillator').length).toBeGreaterThan(0);
    expect(nodesOf(ctx, 'bufferSource').length).toBeGreaterThan(0);
    expect(board.totalPlays).toBe(BUILTIN_SOUND_EFFECTS.length);
  });

  it('routes effects through one master gain into the destination', () => {
    const { board, ctx } = makeBoard();
    board.initialize();
    const gains = nodesOf(ctx, 'gain');
    expect(gains.length).toBeGreaterThan(0);
    const master = gains[0];
    const destination = nodesOf(ctx, 'destination')[0];
    expect(master.outputs).toContain(destination);
    board.setMasterVolume(0.5);
    expect(board.getMasterVolume()).toBe(0.5);
    expect(master.gain.value).toBe(0.5);
  });

  it('restarts an effect that is already sounding', () => {
    const { board } = makeBoard();
    board.initialize();
    expect(board.play('buzzer')).toBe(true);
    expect(board.play('buzzer')).toBe(true);
    expect(board.listActive()).toEqual(['buzzer']);
    expect(board.totalPlays).toBe(2);
  });

  it('stops all effects and disposes the context', () => {
    const { board, ctx } = makeBoard();
    board.initialize();
    board.play('airhorn');
    board.play('cheer');
    expect(board.listActive()).toHaveLength(2);
    board.stop();
    expect(board.listActive()).toEqual([]);
    board.dispose();
    expect(board.initialized).toBe(false);
    expect(ctx.close).toHaveBeenCalled();
  });

  it('clamps master volume to 0..1', () => {
    const { board } = makeBoard();
    board.setMasterVolume(5);
    expect(board.getMasterVolume()).toBe(1);
    board.setMasterVolume(-1);
    expect(board.getMasterVolume()).toBe(0);
  });
});
