/**
 * Virtual-anchor sources (ChatScream Assembly Bible Phase 6, item 23).
 *
 * The pure domain layer for avatar sources: the built-in studio
 * personas, the deterministic registry ids, scene-source construction,
 * virtual-studio layouts, the script feed into the teleprompter, and
 * per-avatar audio config. Nothing here touches the network, the DOM or
 * a provider SDK — providers live in services/avatarProviders.ts and
 * the live feed is a MediaStream attached to the source registry.
 *
 * Item 22 seam: the AI producer (a separate item) does not build avatars
 * and this module does not build a producer. It only exposes
 * `AvatarDirectorState` / `AvatarProducerSeam` — the calls a producer
 * makes to feed a script, cue an avatar and track who is speaking.
 * Item 22 imports those; nothing here imports item 22.
 */

import type {
  AvatarAudioConfig,
  AvatarFeedTransport,
  AvatarPersona,
  AvatarProviderId,
  AvatarSourceConfig,
  Scene,
  SceneSource,
} from '../types';
import { parseTeleprompterScript, postTeleprompterCommand } from './teleprompter';
import { sourceRegistry, avatarSourceId } from './sourceRegistry';

export { avatarSourceId, parseAvatarSourceId } from './sourceRegistry';

// ── Built-in studio personas ─────────────────────────────────────────────

/**
 * The studio's own virtual anchors. Marcus Cole is the WTP News lead
 * anchor; Hank Vance hosts Bad Actors. They are personas, not provider
 * accounts: the same persona can be rendered by the mock feed today
 * and by Anam (or a LiveKit room) once a provider is configured, just
 * by changing `provider` / `transport` on the source.
 */
export const STUDIO_PERSONAS: readonly AvatarPersona[] = [
  {
    id: 'marcus-cole',
    name: 'Marcus Cole',
    title: 'Lead Anchor, We The People News',
    description: 'WTP News lead anchor — investigations, interviews, live desk.',
    provider: 'mock',
    color: '#1d4ed8',
  },
  {
    id: 'hank-vance',
    name: 'Hank Vance',
    title: 'Host, Bad Actors',
    description: 'Bad Actors host — call-ins, rapid-fire segments, tag-team desk.',
    provider: 'mock',
    color: '#b45309',
  },
  {
    id: 'victoria-hayes',
    name: 'Victoria Hayes',
    title: 'Correspondent, We The People News',
    provider: 'anam',
  },
  {
    id: 'wtp-reporter',
    name: 'WTP Reporter',
    title: 'Reporter, We The People News',
    provider: 'anam',
  },
] as const;

export function getStudioPersona(personaId: string): AvatarPersona | null {
  return STUDIO_PERSONAS.find((p) => p.id === personaId) ?? null;
}

export function isStudioPersona(personaId: string): boolean {
  return getStudioPersona(personaId) !== null;
}

// ── Registry identity ────────────────────────────────────────────────────

/** Mixer channel id for an avatar's audio. */
export const avatarChannelId = (personaId: string): string => `avatar:${personaId}`;

// ── Audio config ─────────────────────────────────────────────────────────

export const DEFAULT_AVATAR_VOLUME = 0.8;

export function defaultAvatarAudio(): AvatarAudioConfig {
  return { volume: DEFAULT_AVATAR_VOLUME, isMuted: false, solo: false };
}

export function clampAvatarAudio(audio: Partial<AvatarAudioConfig>): AvatarAudioConfig {
  const volume = typeof audio.volume === 'number' && Number.isFinite(audio.volume)
    ? Math.min(1, Math.max(0, audio.volume))
    : DEFAULT_AVATAR_VOLUME;
  return {
    volume,
    isMuted: audio.isMuted === true,
    solo: audio.solo === true,
  };
}

// ── Avatar source config / scene sources ─────────────────────────────────

export function buildAvatarSourceConfig(
  persona: AvatarPersona,
  overrides: Partial<AvatarSourceConfig> = {},
): AvatarSourceConfig {
  return {
    personaId: persona.id,
    provider: overrides.provider ?? persona.provider,
    transport: overrides.transport ?? 'mock',
    feedUrl: overrides.feedUrl,
    roomName: overrides.roomName,
    avatarId: overrides.avatarId ?? persona.avatarId,
    audio: clampAvatarAudio(overrides.audio ?? defaultAvatarAudio()),
  };
}

const newSceneSourceId = () =>
  `src_avatar_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;

/**
 * A first-class scene source for an avatar, ready for
 * `useScenes().addSourceToScene`. Binds to the registry id
 * `avatar:<personaId>` so the compositor resolves the live feed and the
 * audio pipeline resolves the avatar's mixer channel. Rect is in scene
 * pixels (1280x720 canvas); pass a layout rect from
 * `virtualStudioLayoutRects` for multi-anchor scenes.
 */
export function createAvatarSceneSource(
  persona: AvatarPersona,
  rect: { x: number; y: number; width: number; height: number },
  overrides: Partial<AvatarSourceConfig> = {},
  zIndex = 2,
): SceneSource {
  const config = buildAvatarSourceConfig(persona, overrides);
  return {
    id: newSceneSourceId(),
    type: 'avatar',
    name: persona.name,
    deviceId: avatarSourceId(persona.id),
    x: rect.x,
    y: rect.y,
    width: rect.width,
    height: rect.height,
    zIndex,
    opacity: 1,
    isVisible: true,
    volume: config.audio.volume,
    isMuted: config.audio.isMuted,
    avatar: config,
  };
}

/** Register (or re-register) an avatar in the source registry. */
export function registerAvatarSource(
  persona: AvatarPersona,
  overrides: Partial<AvatarSourceConfig> = {},
) {
  const config = buildAvatarSourceConfig(persona, overrides);
  return sourceRegistry.registerAvatarSource(persona.id, persona.name, config);
}

/**
 * Attach a live remote feed (WebRTC peer stream, or a LiveKit room's
 * subscribed track wrapped as a MediaStream) to an avatar source. The
 * registry owns the stream from here; the compositor and the audio
 * pipeline both resolve it by the `avatar:<personaId>` id. Returns
 * false when the persona has no registered avatar source yet.
 */
export function attachAvatarFeed(personaId: string, stream: MediaStream): boolean {
  const id = avatarSourceId(personaId);
  if (!sourceRegistry.getSource(id)) return false;
  sourceRegistry.attachLiveStream(id, stream);
  return true;
}

/** Detach (and stop) an avatar's live feed; the registry entry stays so
 * the avatar can reconnect under the same id. */
export function releaseAvatarFeed(personaId: string): boolean {
  return sourceRegistry.releaseSource(avatarSourceId(personaId));
}

// ── LiveKit-compatible feed descriptor ────────────────────────────────────

/**
 * What a LiveKit-compatible feed needs before anything joins a room:
 * a wss room URL and a server-minted token. There is no `livekit-client`
 * dependency in the repo yet, so this validator is the seam: it fails
 * closed with the list of problems instead of letting a join attempt
 * throw somewhere the director cannot see it. Tokens are minted
 * server-side; a token must never be pasted into a scene or stored in
 * localStorage.
 */
export interface LiveKitFeedDescriptor {
  roomUrl?: string;
  roomName?: string;
  token?: string;
}

export function validateLiveKitFeedDescriptor(
  descriptor: LiveKitFeedDescriptor,
): { valid: boolean; problems: string[] } {
  const problems: string[] = [];
  const url = (descriptor.roomUrl ?? '').trim();
  if (!url) {
    problems.push('LiveKit room URL is missing');
  } else if (!/^wss?:\/\//i.test(url) && !/^https?:\/\//i.test(url)) {
    problems.push('LiveKit room URL must be a ws(s) or http(s) URL');
  }
  if (!(descriptor.roomName ?? '').trim()) problems.push('LiveKit room name is missing');
  if (!(descriptor.token ?? '').trim()) {
    problems.push('LiveKit token is missing (mint it server-side; never paste a token into a scene)');
  }
  return { valid: problems.length === 0, problems };
}

// ── Virtual-studio layouts ───────────────────────────────────────────────

/**
 * Multi-anchor virtual-studio layouts. Rects are in scene pixels on a
 * 1280x720 canvas (the scene coordinate space); `placeAvatarsInScene`
 * scales them when the canvas differs.
 *
 * - `solo`: one anchor full-frame.
 * - `duo`: two anchors side by side, equal weight.
 * - `interview`: the avatar interviews a guest — avatar left (lead),
 *   guest right. The rects are slots: slot 0 is the avatar, slot 1 is
 *   the guest (a `guest` scene source, not an avatar).
 * - `grid`: up to four anchors, 2x2; extra anchors overflow to a second
 *   row of the same cell size and are still inside the canvas.
 */
export type VirtualStudioLayoutId = 'corner' | 'solo' | 'duo' | 'interview' | 'grid';

export const VIRTUAL_STUDIO_LAYOUTS: readonly {
  id: VirtualStudioLayoutId;
  label: string;
  description: string;
}[] = [
  { id: 'corner', label: 'Corner', description: 'Keep your scene full size and add the anchor in a corner.' },
  { id: 'solo', label: 'Solo anchor', description: 'One avatar, full frame.' },
  { id: 'duo', label: 'Two anchors', description: 'Two avatars side by side.' },
  { id: 'interview', label: 'Interview', description: 'Avatar left, guest right, side by side.' },
  { id: 'grid', label: 'Anchor grid', description: 'Up to four anchors in a 2×2 grid.' },
];

export interface StudioRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export const STUDIO_CANVAS_WIDTH = 1280;
export const STUDIO_CANVAS_HEIGHT = 720;

export function virtualStudioLayoutRects(
  layout: VirtualStudioLayoutId,
  slotCount: number,
  canvasWidth = STUDIO_CANVAS_WIDTH,
  canvasHeight = STUDIO_CANVAS_HEIGHT,
): StudioRect[] {
  const count = Math.max(0, Math.floor(slotCount));
  if (count === 0) return [];
  const scaleX = canvasWidth / STUDIO_CANVAS_WIDTH;
  const scaleY = canvasHeight / STUDIO_CANVAS_HEIGHT;
  const rect = (x: number, y: number, w: number, h: number): StudioRect => ({
    x: Math.round(x * scaleX),
    y: Math.round(y * scaleY),
    width: Math.round(w * scaleX),
    height: Math.round(h * scaleY),
  });
  switch (layout) {
    case 'corner':
      return Array.from({ length: Math.min(count, 4) }, (_, index) =>
        rect(28 + index * 306, 508, 286, 161),
      );
    case 'solo':
      return [rect(0, 0, 1280, 720)];
    case 'duo':
    case 'interview': {
      // Two equal halves with a small gutter. More than two slots does
      // not fit side by side, so fall back to the 2x2 grid rather than
      // stacking avatars on top of each other.
      if (count > 2) return virtualStudioLayoutRects('grid', count, canvasWidth, canvasHeight);
      return [rect(0, 0, 632, 720), rect(648, 0, 632, 720)].slice(0, count);
    }
    case 'grid': {
      const cells = [
        rect(0, 0, 632, 352),
        rect(648, 0, 632, 352),
        rect(0, 368, 632, 352),
        rect(648, 368, 632, 352),
      ];
      const rects: StudioRect[] = [];
      for (let i = 0; i < count; i++) rects.push(cells[i % cells.length]);
      return rects;
    }
  }
}

/**
 * Re-stage a set of avatar (and, for `interview`, guest) scene sources
 * into a virtual-studio layout. Sources keep their id, zIndex order and
 * visibility; only their rects move. Extra sources beyond the layout's
 * slots keep their current rect so nothing is silently hidden.
 */
export function placeAvatarsInScene(
  sources: SceneSource[],
  layout: VirtualStudioLayoutId,
  canvasWidth = STUDIO_CANVAS_WIDTH,
  canvasHeight = STUDIO_CANVAS_HEIGHT,
): SceneSource[] {
  const rects = virtualStudioLayoutRects(layout, sources.length, canvasWidth, canvasHeight);
  return sources.map((source, i) =>
    rects[i] ? { ...source, ...rects[i] } : source,
  );
}

/** Compose the live anchor layer on top of the selected scene for this session. */
export function buildAnchorProgram(
  scene: Scene | null,
  anchors: { persona: AvatarPersona; connected: boolean; speaking: boolean }[],
  layout: VirtualStudioLayoutId,
  guest?: { id: string; displayName: string },
): Scene | null {
  const ready = anchors.filter((anchor) => anchor.connected);
  if (!ready.length) return scene;

  const lead = ready.find((anchor) => anchor.speaking) ?? ready[0];
  const showGuest = layout === 'interview' && Boolean(guest);
  const effectiveLayout = layout === 'corner' && scene ? 'corner'
    : showGuest ? 'interview'
    : ready.length === 1 || layout === 'solo' || layout === 'interview' ? 'solo'
    : layout === 'corner' ? 'duo' : layout;
  const selected = effectiveLayout === 'solo' || showGuest ? [lead] : ready;
  const base = effectiveLayout === 'corner'
    ? (scene?.sources ?? []).filter((source) => source.type !== 'avatar' || !ready.some(
      ({ persona }) => source.deviceId === avatarSourceId(persona.id),
    ))
    : [];
  const zIndex = base.reduce((highest, source) => Math.max(highest, source.zIndex), 0) + 1;
  const rects = virtualStudioLayoutRects(effectiveLayout, selected.length + Number(showGuest));
  const anchorSources = selected.slice(0, rects.length).map(({ persona }, index) => ({
    ...createAvatarSceneSource(persona, rects[index], { provider: 'anam', transport: 'webrtc' }, zIndex + index),
    id: avatarSourceId(persona.id),
  }));
  const guestSource: SceneSource[] = showGuest && guest ? [{
    ...rects[1], id: `guest:${guest.id}`, deviceId: `guest:${guest.id}`, type: 'guest',
    name: guest.displayName, zIndex: zIndex + 1, opacity: 1, isVisible: true,
  }] : [];

  return {
    id: scene?.id ?? 'studio-anchors',
    name: scene?.name ?? 'AI anchors',
    transition: scene?.transition,
    sources: [...base, ...anchorSources, ...guestSource],
  };
}

// ── Script feed (teleprompter) ───────────────────────────────────────────

export interface AvatarScriptFeed {
  personaId: string;
  /** Cue lines, split the same way the teleprompter splits a script. */
  cues: string[];
  /** The teleprompter command that puts this script on the prompter. */
  command: { type: 'set-script'; text: string };
}

/** Build the script feed for one avatar. Pure — no broadcast yet. */
export function buildAvatarScriptFeed(personaId: string, scriptText: string): AvatarScriptFeed {
  const text = scriptText.trim();
  return {
    personaId,
    cues: parseTeleprompterScript(text),
    command: { type: 'set-script', text },
  };
}

/**
 * Send an avatar's script to the shared teleprompter (the prompter shows
 * the active avatar's script; switching avatars re-sends). Returns the
 * feed, or null when the script is empty — an empty script never clears
 * the prompter out from under a live read.
 */
export function sendAvatarScript(personaId: string, scriptText: string): AvatarScriptFeed | null {
  const feed = buildAvatarScriptFeed(personaId, scriptText);
  if (feed.cues.length === 0) return null;
  postTeleprompterCommand(feed.command);
  return feed;
}

// ── Director state + item-22 AI-producer seam ────────────────────────────

export type AvatarSpeakingState = 'idle' | 'speaking' | 'listening';

export interface AvatarDirectorEntry {
  personaId: string;
  status: AvatarSpeakingState;
  /** Script cues currently fed to this avatar. */
  cues: string[];
  /** Index of the cue the avatar is on, or -1 when none. */
  cueIndex: number;
  /** Last script line the avatar was fed, for the director log. */
  lastLine?: string;
}

/**
 * The seam the AI producer (Assembly Bible item 22) calls. It owns no
 * model, no scheduling and no provider calls — it is the director-side
 * record of which avatars exist, who is speaking, and what script each
 * one holds, so the producer can cue an avatar without reaching into
 * React state or the compositor. Item 22 imports this interface; this
 * module never imports item 22.
 */
export interface AvatarProducerSeam {
  /** Feed a script to an avatar (also pushes it to the teleprompter). */
  feedScript(personaId: string, scriptText: string): AvatarScriptFeed | null;
  /** Mark an avatar as the one speaking; all others go idle. */
  cueAvatar(personaId: string): boolean;
  /** Mark an avatar speaking / listening / idle without changing others. */
  setAvatarSpeaking(personaId: string, status: AvatarSpeakingState): boolean;
  /** Advance an avatar to its next cue. Null when it has no next cue. */
  nextCue(personaId: string): string | null;
  /** Current director record for one avatar, or null when unknown. */
  getAvatarState(personaId: string): AvatarDirectorEntry | null;
  /** All avatars the director is tracking, in add order. */
  listAvatars(): AvatarDirectorEntry[];
}

export class AvatarDirectorState implements AvatarProducerSeam {
  private entries = new Map<string, AvatarDirectorEntry>();

  addAvatar(personaId: string): AvatarDirectorEntry {
    const existing = this.entries.get(personaId);
    if (existing) return existing;
    const entry: AvatarDirectorEntry = { personaId, status: 'idle', cues: [], cueIndex: -1 };
    this.entries.set(personaId, entry);
    return entry;
  }

  removeAvatar(personaId: string): boolean {
    return this.entries.delete(personaId);
  }

  feedScript(personaId: string, scriptText: string): AvatarScriptFeed | null {
    const feed = buildAvatarScriptFeed(personaId, scriptText);
    if (feed.cues.length === 0) return null;
    const entry = this.addAvatar(personaId);
    entry.cues = feed.cues;
    entry.cueIndex = 0;
    entry.lastLine = feed.cues[0];
    postTeleprompterCommand(feed.command);
    return feed;
  }

  cueAvatar(personaId: string): boolean {
    const entry = this.entries.get(personaId);
    if (!entry) return false;
    for (const other of this.entries.values()) {
      if (other.personaId !== personaId && other.status === 'speaking') other.status = 'idle';
    }
    entry.status = 'speaking';
    return true;
  }

  setAvatarSpeaking(personaId: string, status: AvatarSpeakingState): boolean {
    const entry = this.entries.get(personaId);
    if (!entry) return false;
    entry.status = status;
    return true;
  }

  nextCue(personaId: string): string | null {
    const entry = this.entries.get(personaId);
    if (!entry || entry.cues.length === 0) return null;
    const next = entry.cueIndex + 1;
    if (next >= entry.cues.length) return null;
    entry.cueIndex = next;
    entry.lastLine = entry.cues[next];
    return entry.cues[next];
  }

  getAvatarState(personaId: string): AvatarDirectorEntry | null {
    return this.entries.get(personaId) ?? null;
  }

  listAvatars(): AvatarDirectorEntry[] {
    return [...this.entries.values()];
  }
}
