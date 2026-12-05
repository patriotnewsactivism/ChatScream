/**
 * Teleprompter — script model, scroll math and remote-control protocol
 * (ChatScream Assembly Bible Phase 3, item 14: professional production
 * tools).
 *
 * The React component (components/Teleprompter.tsx) owns the DOM and the
 * animation loop; everything here is pure and unit-tested without a DOM:
 * - a script is plain text, one line per cue;
 * - scrolling is a linear function of elapsed time and speed (px/second),
 *   so the position is deterministic and resumable;
 * - remote control (a second device, or the remote director) speaks the
 *   same command objects over a BroadcastChannel / the director link.
 */

export const TELEPROMPTER_CHANNEL = 'chatscream-teleprompter';

/** Speed presets, px scrolled per second at the default font size. */
export const TELEPROMPTER_SPEEDS = [
  { id: 'slow', label: 'Slow', pxPerSecond: 15 },
  { id: 'normal', label: 'Normal', pxPerSecond: 30 },
  { id: 'fast', label: 'Fast', pxPerSecond: 60 },
  { id: 'turbo', label: 'Turbo', pxPerSecond: 120 },
] as const;

export type TeleprompterSpeedId = (typeof TELEPROMPTER_SPEEDS)[number]['id'];

export const MIN_TELEPROMPTER_SPEED = 5;
export const MAX_TELEPROMPTER_SPEED = 240;

export const clampTeleprompterSpeed = (speed: number): number =>
  Math.min(MAX_TELEPROMPTER_SPEED, Math.max(MIN_TELEPROMPTER_SPEED, speed));

export const teleprompterSpeedLabel = (speed: number): string => {
  const preset = TELEPROMPTER_SPEEDS.find((p) => p.pxPerSecond === speed);
  return preset ? preset.label : `${speed} px/s`;
};

/** Split raw script text into cue lines. Blank lines are dropped; a script
 * with no cues is an empty array, never null. */
export function parseTeleprompterScript(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

/**
 * Scroll offset (px) after `elapsedMs` of scrolling at `speedPxPerSecond`
 * from `startOffset`. Pure linear motion — the component stores the
 * offset on pause and resumes from it, so the position never jumps.
 */
export function scrollOffsetAt(
  elapsedMs: number,
  speedPxPerSecond: number,
  startOffset = 0,
): number {
  if (elapsedMs <= 0 || speedPxPerSecond <= 0) return startOffset;
  return startOffset + (elapsedMs / 1000) * speedPxPerSecond;
}

/**
 * Fraction of the script scrolled (0..1), for the progress bar. `maxOffset`
 * is the scrollable distance (content height minus viewport height).
 */
export function scrollProgress(offset: number, maxOffset: number): number {
  if (maxOffset <= 0) return 0;
  return Math.min(1, Math.max(0, offset / maxOffset));
}

/** Estimated read-through time for a script at a given speed. */
export function estimateScriptDurationMs(
  lineCount: number,
  lineHeightPx: number,
  viewportHeightPx: number,
  speedPxPerSecond: number,
): number {
  if (speedPxPerSecond <= 0) return 0;
  const distance = Math.max(0, lineCount * lineHeightPx - viewportHeightPx);
  return (distance / speedPxPerSecond) * 1000;
}

// ── Remote control protocol ──────────────────────────────────────────────

export type TeleprompterCommand =
  | { type: 'play' }
  | { type: 'pause' }
  | { type: 'set-speed'; speed: number }
  | { type: 'jump'; offset: number }
  | { type: 'reset' }
  | { type: 'set-script'; text: string };

export function isTeleprompterCommand(value: unknown): value is TeleprompterCommand {
  if (!value || typeof value !== 'object') return false;
  const cmd = value as { type?: unknown; speed?: unknown; offset?: unknown; text?: unknown };
  switch (cmd.type) {
    case 'play':
    case 'pause':
    case 'reset':
      return true;
    case 'set-speed':
      return typeof cmd.speed === 'number' && Number.isFinite(cmd.speed);
    case 'jump':
      return typeof cmd.offset === 'number' && Number.isFinite(cmd.offset);
    case 'set-script':
      return typeof cmd.text === 'string';
    default:
      return false;
  }
}

export function serializeTeleprompterCommand(cmd: TeleprompterCommand): string {
  return JSON.stringify({ channel: 'teleprompter', command: cmd });
}

/**
 * Post a command to the prompter's BroadcastChannel (the Teleprompter
 * component listens there). Used by the remote-director dispatcher to
 * bridge a director command onto the local prompter.
 */
export function postTeleprompterCommand(cmd: TeleprompterCommand): void {
  if (typeof BroadcastChannel === 'undefined') return;
  const channel = new BroadcastChannel(TELEPROMPTER_CHANNEL);
  channel.postMessage(serializeTeleprompterCommand(cmd));
  channel.close();
}

/** Parse a raw channel message. Null when it is not a teleprompter command. */
export function parseTeleprompterMessage(raw: string): TeleprompterCommand | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    const envelope = parsed as { channel?: unknown; command?: unknown };
    if (envelope.channel !== 'teleprompter') return null;
    return isTeleprompterCommand(envelope.command) ? envelope.command : null;
  } catch {
    return null;
  }
}
