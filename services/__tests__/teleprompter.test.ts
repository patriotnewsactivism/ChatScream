import { describe, it, expect } from 'vitest';
import {
  clampTeleprompterSpeed,
  estimateScriptDurationMs,
  isTeleprompterCommand,
  parseTeleprompterMessage,
  parseTeleprompterScript,
  scrollOffsetAt,
  scrollProgress,
  serializeTeleprompterCommand,
  TELEPROMPTER_SPEEDS,
} from '../teleprompter';

describe('teleprompter', () => {
  it('parses a script into non-empty cue lines', () => {
    expect(parseTeleprompterScript('Hello\n\n  World  \n\n')).toEqual(['Hello', 'World']);
    expect(parseTeleprompterScript('')).toEqual([]);
  });

  it('scrolls linearly with time and speed', () => {
    expect(scrollOffsetAt(1000, 30)).toBe(30);
    expect(scrollOffsetAt(2000, 30, 10)).toBe(70);
    expect(scrollOffsetAt(0, 30)).toBe(0);
    expect(scrollOffsetAt(-500, 30)).toBe(0);
    expect(scrollOffsetAt(1000, 0)).toBe(0);
  });

  it('clamps speed to 5–240 px/s', () => {
    expect(clampTeleprompterSpeed(0)).toBe(5);
    expect(clampTeleprompterSpeed(500)).toBe(240);
    expect(clampTeleprompterSpeed(60)).toBe(60);
  });

  it('reports scroll progress as a 0..1 fraction', () => {
    expect(scrollProgress(50, 100)).toBe(0.5);
    expect(scrollProgress(150, 100)).toBe(1);
    expect(scrollProgress(0, 0)).toBe(0);
  });

  it('estimates script duration from line count and speed', () => {
    // 10 lines * 40px = 400px of content, 200px viewport → 200px to scroll
    // at 100 px/s → 2 seconds.
    expect(estimateScriptDurationMs(10, 40, 200, 100)).toBe(2000);
    expect(estimateScriptDurationMs(2, 40, 200, 100)).toBe(0);
    expect(estimateScriptDurationMs(10, 40, 200, 0)).toBe(0);
  });

  it('exposes speed presets', () => {
    expect(TELEPROMPTER_SPEEDS.map((p) => p.id)).toEqual(['slow', 'normal', 'fast', 'turbo']);
  });

  it('validates remote commands and rejects junk', () => {
    expect(isTeleprompterCommand({ type: 'play' })).toBe(true);
    expect(isTeleprompterCommand({ type: 'set-speed', speed: 42 })).toBe(true);
    expect(isTeleprompterCommand({ type: 'set-speed', speed: 'fast' })).toBe(false);
    expect(isTeleprompterCommand({ type: 'jump', offset: 120 })).toBe(true);
    expect(isTeleprompterCommand({ type: 'set-script', text: 'hi' })).toBe(true);
    expect(isTeleprompterCommand({ type: 'rewind' })).toBe(false);
    expect(isTeleprompterCommand(null)).toBe(false);
    expect(isTeleprompterCommand('play')).toBe(false);
  });

  it('round-trips commands through the channel envelope', () => {
    const raw = serializeTeleprompterCommand({ type: 'set-speed', speed: 60 });
    expect(parseTeleprompterMessage(raw)).toEqual({ type: 'set-speed', speed: 60 });
    expect(parseTeleprompterMessage('not json')).toBeNull();
    expect(parseTeleprompterMessage(JSON.stringify({ channel: 'other', command: { type: 'play' } }))).toBeNull();
    expect(parseTeleprompterMessage(JSON.stringify({ channel: 'teleprompter', command: { type: 'nope' } }))).toBeNull();
  });
});
