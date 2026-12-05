/**
 * Live caption graphics — configurable on-air caption rendering
 * (ChatScream Assembly Bible Phase 3, item 14: professional production
 * tools).
 *
 * Speech recognition itself lives in hooks/useAutoCaption.ts (browser
 * SpeechRecognition); this module owns everything about how the live
 * caption *looks* on the program feed: position, size, colors, line
 * wrapping and the CSS the overlay component applies. Pure functions, so
 * the wrapping and style rules are unit-tested without a DOM.
 */

import type { CSSProperties } from 'react';

export type CaptionPosition = 'top' | 'center' | 'bottom';

export interface CaptionGraphicsSettings {
  enabled: boolean;
  position: CaptionPosition;
  /** Font size in px on a 1080p program frame. */
  fontSize: number;
  fontFamily: string;
  textColor: string;
  backgroundColor: string;
  /** 0..1 opacity of the background pill behind the text. */
  backgroundOpacity: number;
  /** Maximum lines shown at once (oldest lines scroll off). */
  maxLines: number;
  /** Maximum characters per wrapped line. */
  maxCharsPerLine: number;
  /** Draw a dark outline so text stays readable over bright video. */
  outline: boolean;
  /** Prefix the caption with the speaker's name when set. */
  speakerName: string;
}

export const DEFAULT_CAPTION_GRAPHICS: CaptionGraphicsSettings = {
  enabled: false,
  position: 'bottom',
  fontSize: 28,
  fontFamily: 'sans-serif',
  textColor: '#ffffff',
  backgroundColor: '#000000',
  backgroundOpacity: 0.7,
  maxLines: 2,
  maxCharsPerLine: 60,
  outline: true,
  speakerName: '',
};

export const CAPTION_POSITIONS: Array<{ id: CaptionPosition; label: string }> = [
  { id: 'top', label: 'Top' },
  { id: 'center', label: 'Center' },
  { id: 'bottom', label: 'Bottom' },
];

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

/** Clamp user-supplied settings into their valid ranges. */
export function normalizeCaptionGraphics(
  settings: Partial<CaptionGraphicsSettings>,
): CaptionGraphicsSettings {
  const merged = { ...DEFAULT_CAPTION_GRAPHICS, ...settings };
  return {
    ...merged,
    fontSize: clamp(Math.round(merged.fontSize), 12, 72),
    backgroundOpacity: clamp(merged.backgroundOpacity, 0, 1),
    maxLines: clamp(Math.round(merged.maxLines), 1, 4),
    maxCharsPerLine: clamp(Math.round(merged.maxCharsPerLine), 20, 120),
  };
}

/**
 * Word-wrap caption text into at most `maxLines` lines of at most
 * `maxCharsPerLine` characters. A single word longer than the line limit
 * is hard-split. When the text overflows, the *last* lines are kept — the
 * viewer sees the most recent words, not the start of the sentence.
 */
export function wrapCaptionLines(
  text: string,
  maxCharsPerLine: number,
  maxLines: number,
): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let current = '';
  const pushLine = (line: string) => {
    if (line) lines.push(line);
  };
  for (const word of words) {
    // Hard-split an over-long word across lines.
    let remaining = word;
    while (remaining.length > maxCharsPerLine) {
      const head = remaining.slice(0, maxCharsPerLine);
      if (current) {
        pushLine(current);
        current = '';
      }
      pushLine(head);
      remaining = remaining.slice(maxCharsPerLine);
    }
    const candidate = current ? `${current} ${remaining}` : remaining;
    if (candidate.length <= maxCharsPerLine) {
      current = candidate;
    } else {
      pushLine(current);
      current = remaining;
    }
  }
  pushLine(current);
  return lines.slice(-Math.max(1, maxLines));
}

/** The caption text as shown, with the speaker prefix when configured. */
export function formatCaptionText(text: string, settings: CaptionGraphicsSettings): string {
  const trimmed = text.trim();
  if (!trimmed) return '';
  return settings.speakerName ? `${settings.speakerName}: ${trimmed}` : trimmed;
}

/**
 * CSS for the caption overlay box on the program canvas. Position is
 * expressed as a flex alignment so the same style works on the 16:9
 * program feed and the 9:16 vertical feed.
 */
export function captionOverlayStyle(settings: CaptionGraphicsSettings): CSSProperties {
  const vertical =
    settings.position === 'top'
      ? 'flex-start'
      : settings.position === 'center'
        ? 'center'
        : 'flex-end';
  return {
    position: 'absolute',
    left: 0,
    right: 0,
    top: 0,
    bottom: 0,
    display: 'flex',
    flexDirection: 'column',
    justifyContent: vertical,
    alignItems: 'center',
    padding: '24px',
    pointerEvents: 'none',
    fontFamily: settings.fontFamily,
    fontSize: `${settings.fontSize}px`,
    lineHeight: 1.35,
    color: settings.textColor,
    textAlign: 'center',
    textShadow: settings.outline ? '0 2px 4px rgba(0,0,0,0.9), 0 0 2px rgba(0,0,0,0.9)' : 'none',
  };
}

/** CSS for the background pill behind each caption line. */
export function captionLineStyle(settings: CaptionGraphicsSettings): CSSProperties {
  return {
    display: 'inline-block',
    backgroundColor: settings.backgroundColor,
    opacity: settings.backgroundOpacity,
    borderRadius: '6px',
    padding: '2px 12px',
    marginTop: '4px',
  };
}
