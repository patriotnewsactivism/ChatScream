import { describe, it, expect } from 'vitest';
import {
  captionLineStyle,
  captionOverlayStyle,
  DEFAULT_CAPTION_GRAPHICS,
  formatCaptionText,
  normalizeCaptionGraphics,
  wrapCaptionLines,
} from '../captionGraphics';

describe('captionGraphics', () => {
  it('wraps words to the line limit and keeps the last lines', () => {
    const lines = wrapCaptionLines('one two three four five six', 10, 2);
    expect(lines).toEqual(['three four', 'five six']);
    expect(wrapCaptionLines('', 10, 2)).toEqual([]);
  });

  it('hard-splits a single over-long word', () => {
    expect(wrapCaptionLines('abcdefghijklmno', 5, 3)).toEqual(['abcde', 'fghij', 'klmno']);
  });

  it('prefixes the speaker name when set', () => {
    expect(formatCaptionText('hello', { ...DEFAULT_CAPTION_GRAPHICS, speakerName: 'Marcus' })).toBe(
      'Marcus: hello',
    );
    expect(formatCaptionText('  hello  ', DEFAULT_CAPTION_GRAPHICS)).toBe('hello');
    expect(formatCaptionText('   ', DEFAULT_CAPTION_GRAPHICS)).toBe('');
  });

  it('clamps settings into valid ranges', () => {
    const normalized = normalizeCaptionGraphics({
      fontSize: 500,
      backgroundOpacity: 2,
      maxLines: 99,
      maxCharsPerLine: 5,
    });
    expect(normalized.fontSize).toBe(72);
    expect(normalized.backgroundOpacity).toBe(1);
    expect(normalized.maxLines).toBe(4);
    expect(normalized.maxCharsPerLine).toBe(20);
  });

  it('builds a bottom-anchored overlay style by default', () => {
    const style = captionOverlayStyle(DEFAULT_CAPTION_GRAPHICS);
    expect(style.justifyContent).toBe('flex-end');
    expect(style.fontSize).toBe('28px');
    expect(captionOverlayStyle({ ...DEFAULT_CAPTION_GRAPHICS, position: 'top' }).justifyContent).toBe(
      'flex-start',
    );
    expect(captionOverlayStyle({ ...DEFAULT_CAPTION_GRAPHICS, position: 'center' }).justifyContent).toBe(
      'center',
    );
  });

  it('styles the background pill from the settings', () => {
    const style = captionLineStyle({ ...DEFAULT_CAPTION_GRAPHICS, backgroundOpacity: 0.5 });
    expect(style.backgroundColor).toBe('#000000');
    expect(style.opacity).toBe(0.5);
  });
});
