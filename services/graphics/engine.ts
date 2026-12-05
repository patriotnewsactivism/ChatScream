/**
 * Graphics engine — pure create/edit/save/reuse operations for graphic
 * items and branding kits (Assembly Bible Phase 3, item 12).
 *
 * All functions are pure and immutable: they take a `GraphicsEngineState`
 * and return a new one, so the React shell can hold the state in
 * `useState` and the compositor can read a stable snapshot per frame.
 * Nothing here touches the DOM, the network or localStorage — persistence
 * lives in `storage.ts`.
 */

import type {
  BrandingKit,
  CountdownItem,
  GraphicAnchor,
  GraphicFontFamily,
  GraphicItem,
  GraphicItemKind,
  GraphicsEngineState,
} from './types';
import { BUILTIN_KITS, findKit } from './kits';

export const ENGINE_STATE_VERSION = 1 as const;

let idCounter = 0;

/** Collision-resistant item id (crypto.randomUUID when available). */
export function newGraphicId(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
  } catch {
    // Fall through to the counter fallback.
  }
  idCounter += 1;
  return `gfx-${Date.now().toString(36)}-${idCounter}`;
}

function baseItem(kind: GraphicItemKind, zIndex: number): {
  id: string;
  kind: GraphicItemKind;
  name: string;
  visible: boolean;
  zIndex: number;
  anchor: GraphicAnchor;
  offsetX: number;
  offsetY: number;
  opacity: number;
  fontFamily: GraphicFontFamily;
  primaryColor: string;
  accentColor: string;
  animation: 'fade';
  animationDurationMs: number;
  shownAt: number | null;
} {
  return {
    id: newGraphicId(),
    kind,
    name: '',
    visible: false,
    zIndex,
    anchor: 'bottom-left',
    offsetX: 60,
    offsetY: 160,
    opacity: 1,
    fontFamily: 'sans',
    primaryColor: '#1e293b',
    accentColor: '#f97316',
    animation: 'fade',
    animationDurationMs: 400,
    shownAt: null,
  };
}

/** Default field values per kind. `overrides` patch any field. */
export function createGraphicItem(
  kind: GraphicItemKind,
  zIndex = 0,
  overrides: Partial<GraphicItem> = {},
): GraphicItem {
  const base = baseItem(kind, zIndex);
  switch (kind) {
    case 'lower-third':
      return {
        ...base,
        kind,
        name: overrides.name ?? 'New Lower Third',
        anchor: 'bottom-left',
        line1: '',
        line2: '',
        ...overrides,
      } as GraphicItem;
    case 'breaking-banner':
      return {
        ...base,
        kind,
        name: overrides.name ?? 'Breaking News',
        anchor: 'top-center',
        offsetX: 0,
        offsetY: 24,
        primaryColor: '#7f1d1d',
        accentColor: '#ef4444',
        headline: 'BREAKING NEWS',
        subhead: '',
        flashing: true,
        ...overrides,
      } as GraphicItem;
    case 'ticker':
      return {
        ...base,
        kind,
        name: overrides.name ?? 'News Ticker',
        anchor: 'bottom-center',
        offsetX: 0,
        offsetY: 0,
        primaryColor: '#1e293b',
        accentColor: '#f97316',
        items: [],
        separator: '  •  ',
        speed: 2,
        label: 'NEWS',
        ...overrides,
      } as GraphicItem;
    case 'logo':
      return {
        ...base,
        kind,
        name: overrides.name ?? 'Animated Logo',
        anchor: 'top-left',
        offsetX: 30,
        offsetY: 30,
        imageUrl: '',
        width: 120,
        ...overrides,
      } as GraphicItem;
    case 'countdown':
      return {
        ...base,
        kind,
        name: overrides.name ?? 'Countdown',
        anchor: 'center',
        offsetX: 0,
        offsetY: 0,
        mode: 'countdown',
        durationSeconds: 300,
        startedAt: null,
        running: false,
        label: 'Starting Soon',
        ...overrides,
      } as GraphicItem;
    case 'scoreboard':
      return {
        ...base,
        kind,
        name: overrides.name ?? 'Scoreboard',
        anchor: 'top-center',
        offsetX: 0,
        offsetY: 20,
        team1: { name: 'HOME', score: 0, color: '#dc2626' },
        team2: { name: 'AWAY', score: 0, color: '#2563eb' },
        period: 'Q1',
        clock: '12:00',
        ...overrides,
      } as GraphicItem;
    case 'comment':
      return {
        ...base,
        kind,
        name: overrides.name ?? 'Audience Comment',
        anchor: 'bottom-right',
        offsetX: 30,
        offsetY: 90,
        author: '',
        text: '',
        platform: 'Chat',
        avatarColor: '#6366f1',
        durationSeconds: 12,
        ...overrides,
      } as GraphicItem;
    case 'image':
      return {
        ...base,
        kind,
        name: overrides.name ?? 'PNG Overlay',
        anchor: 'top-right',
        offsetX: 20,
        offsetY: 20,
        imageUrl: '',
        scale: 0.2,
        ...overrides,
      } as GraphicItem;
    case 'stinger':
      return {
        ...base,
        kind,
        name: overrides.name ?? 'Stinger',
        anchor: 'center',
        offsetX: 0,
        offsetY: 0,
        text: '',
        durationMs: 1200,
        triggeredAt: null,
        direction: 'left',
        primaryColor: '#7f1d1d',
        accentColor: '#fbbf24',
        ...overrides,
      } as GraphicItem;
    case 'chroma-key':
      return {
        ...base,
        kind,
        name: overrides.name ?? 'Chroma Key Source',
        anchor: 'bottom-right',
        offsetX: 20,
        offsetY: 20,
        sourceUrl: '',
        sourceKind: 'video',
        keyColor: '#00ff00',
        similarity: 0.35,
        smoothness: 0.08,
        width: 480,
        ...overrides,
      } as GraphicItem;
    default:
      throw new Error(`Unknown graphic item kind: ${String(kind)}`);
  }
}

/** Empty engine state: no items, no custom kits, no active kit. */
export function createEngineState(): GraphicsEngineState {
  return { version: ENGINE_STATE_VERSION, items: [], kits: [], activeKitId: null };
}

/** Re-number zIndex values 0..n-1 in current draw order. */
function normalizeZ(items: GraphicItem[]): GraphicItem[] {
  return items.map((item, i) => (item.zIndex === i ? item : { ...item, zIndex: i }));
}

export function addGraphicItem(
  state: GraphicsEngineState,
  kind: GraphicItemKind,
  overrides: Partial<GraphicItem> = {},
): GraphicsEngineState {
  const item = createGraphicItem(kind, state.items.length, overrides);
  return { ...state, items: [...state.items, item] };
}

/** Replace one item by id. Returns the state unchanged when id is unknown. */
export function updateGraphicItem(
  state: GraphicsEngineState,
  id: string,
  patch: Partial<GraphicItem>,
): GraphicsEngineState {
  let changed = false;
  const items = state.items.map((item) => {
    if (item.id !== id) return item;
    changed = true;
    return { ...item, ...patch, id: item.id, kind: item.kind } as GraphicItem;
  });
  return changed ? { ...state, items } : state;
}

/** Remove one item by id. Returns the state unchanged when id is unknown. */
export function removeGraphicItem(state: GraphicsEngineState, id: string): GraphicsEngineState {
  if (!state.items.some((item) => item.id === id)) return state;
  return { ...state, items: normalizeZ(state.items.filter((item) => item.id !== id)) };
}

/** Copy an item (new id, "(copy)" name) and insert it right after the original. */
export function duplicateGraphicItem(
  state: GraphicsEngineState,
  id: string,
): GraphicsEngineState {
  const idx = state.items.findIndex((item) => item.id === id);
  if (idx < 0) return state;
  const original = state.items[idx];
  const copy: GraphicItem = {
    ...original,
    id: newGraphicId(),
    name: `${original.name} (copy)`,
    visible: false,
    shownAt: null,
  } as GraphicItem;
  const items = [...state.items];
  items.splice(idx + 1, 0, copy);
  return { ...state, items: normalizeZ(items) };
}

/** Move an item one step up (later = drawn on top) or down in draw order. */
export function moveGraphicItem(
  state: GraphicsEngineState,
  id: string,
  direction: 'up' | 'down',
): GraphicsEngineState {
  const idx = state.items.findIndex((item) => item.id === id);
  if (idx < 0) return state;
  const target = direction === 'up' ? idx + 1 : idx - 1;
  if (target < 0 || target >= state.items.length) return state;
  const items = [...state.items];
  [items[idx], items[target]] = [items[target], items[idx]];
  return { ...state, items: normalizeZ(items) };
}

/** Toggle visibility; stamping `shownAt` starts the in-animation. */
export function setGraphicItemVisible(
  state: GraphicsEngineState,
  id: string,
  visible: boolean,
  now: number = Date.now(),
): GraphicsEngineState {
  return updateGraphicItem(state, id, {
    visible,
    shownAt: visible ? now : null,
  } as Partial<GraphicItem>);
}

/** (Re)start a countdown item's clock. */
export function startCountdown(
  state: GraphicsEngineState,
  id: string,
  now: number = Date.now(),
): GraphicsEngineState {
  const item = state.items.find((i) => i.id === id);
  if (!item || item.kind !== 'countdown') return state;
  return updateGraphicItem(state, id, {
    running: true,
    startedAt: now,
    visible: true,
    shownAt: now,
  } as Partial<GraphicItem>);
}

/** Stop a countdown item's clock (display freezes at the current value). */
export function stopCountdown(state: GraphicsEngineState, id: string): GraphicsEngineState {
  const item = state.items.find((i) => i.id === id);
  if (!item || item.kind !== 'countdown') return state;
  return updateGraphicItem(state, id, { running: false } as Partial<GraphicItem>);
}

/** Fire a stinger (its sweep runs for `durationMs` from `now`). */
export function triggerStinger(
  state: GraphicsEngineState,
  id: string,
  now: number = Date.now(),
): GraphicsEngineState {
  const item = state.items.find((i) => i.id === id);
  if (!item || item.kind !== 'stinger') return state;
  return updateGraphicItem(state, id, {
    triggeredAt: now,
    visible: true,
    shownAt: now,
  } as Partial<GraphicItem>);
}

/**
 * Seconds a countdown item should display at `now`.
 * Countdown counts down to 0 and holds; count-up counts up and holds at
 * the duration. An idle timer shows its full duration.
 */
export function countdownRemaining(item: CountdownItem, now: number): number {
  if (!item.running || item.startedAt === null) return item.durationSeconds;
  const elapsed = Math.max(0, (now - item.startedAt) / 1000);
  if (item.mode === 'countdown') return Math.max(0, item.durationSeconds - elapsed);
  return Math.min(item.durationSeconds, elapsed);
}

/** Format seconds as M:SS or H:MM:SS. */
export function formatCountdown(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const mm = h > 0 ? String(m).padStart(2, '0') : String(m);
  const ss = String(sec).padStart(2, '0');
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

/** Stinger sweep progress 0..1 at `now`, or null when idle/expired. */
export function stingerProgress(
  item: Extract<GraphicItem, { kind: 'stinger' }>,
  now: number,
): number | null {
  if (item.triggeredAt === null) return null;
  const p = (now - item.triggeredAt) / item.durationMs;
  if (p < 0 || p > 1) return null;
  return p;
}

/** Whether a comment item is inside its on-screen window at `now`. */
export function isCommentActive(
  item: Extract<GraphicItem, { kind: 'comment' }>,
  now: number,
): boolean {
  if (!item.visible || item.shownAt === null) return false;
  return now - item.shownAt <= item.durationSeconds * 1000;
}

// ── Branding kits ──────────────────────────────────────────────────────────

/** Apply a kit: colours + font flow into every item; kit becomes active. */
export function applyKit(state: GraphicsEngineState, kit: BrandingKit): GraphicsEngineState {
  const items = state.items.map((item) => {
    const patch: Partial<GraphicItem> = {
      fontFamily: kit.fontFamily,
      accentColor: kit.accentColor,
    };
    if (item.kind === 'lower-third') {
      patch.primaryColor = kit.lowerThirdBg;
    } else if (item.kind === 'ticker') {
      patch.primaryColor = kit.tickerBg;
    } else if (item.kind === 'breaking-banner' || item.kind === 'stinger') {
      patch.primaryColor = kit.bannerBg;
    } else if (item.kind === 'logo' && kit.logoUrl) {
      (patch as Partial<Extract<GraphicItem, { kind: 'logo' }>>).imageUrl = kit.logoUrl;
    } else {
      patch.primaryColor = kit.primaryColor;
    }
    return { ...item, ...patch } as GraphicItem;
  });
  return { ...state, items, activeKitId: kit.id };
}

/** Apply a kit by id (built-in or custom). Unknown id → state unchanged. */
export function applyKitById(state: GraphicsEngineState, kitId: string): GraphicsEngineState {
  const kit = findKit([...BUILTIN_KITS, ...state.kits], kitId);
  if (!kit) return state;
  return applyKit(state, kit);
}

/** Save a custom kit (replaces any custom kit with the same id). */
export function saveCustomKit(
  state: GraphicsEngineState,
  kit: BrandingKit,
): GraphicsEngineState {
  const custom: BrandingKit = { ...kit, builtin: false };
  const kits = state.kits.some((k) => k.id === custom.id)
    ? state.kits.map((k) => (k.id === custom.id ? custom : k))
    : [...state.kits, custom];
  return { ...state, kits };
}

/** Delete a custom kit. Built-ins cannot be deleted. */
export function removeCustomKit(state: GraphicsEngineState, kitId: string): GraphicsEngineState {
  if (!state.kits.some((k) => k.id === kitId)) return state;
  return {
    ...state,
    kits: state.kits.filter((k) => k.id !== kitId),
    activeKitId: state.activeKitId === kitId ? null : state.activeKitId,
  };
}

// ── Serialization ──────────────────────────────────────────────────────────

export function serializeEngineState(state: GraphicsEngineState): string {
  return JSON.stringify(state);
}

export interface DeserializeResult {
  state: GraphicsEngineState;
  /** Non-fatal problems found while validating (unknown kinds dropped, …). */
  errors: string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const KNOWN_KINDS = new Set<string>([
  'lower-third',
  'breaking-banner',
  'ticker',
  'logo',
  'countdown',
  'scoreboard',
  'comment',
  'image',
  'stinger',
  'chroma-key',
]);

/**
 * Parse persisted engine state defensively: unknown item kinds and
 * malformed entries are dropped (reported in `errors`) instead of
 * crashing the studio on load.
 */
export function deserializeEngineState(raw: string): DeserializeResult {
  const errors: string[] = [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { state: createEngineState(), errors: ['Graphics state is not valid JSON'] };
  }
  if (!isRecord(parsed)) {
    return { state: createEngineState(), errors: ['Graphics state is not an object'] };
  }
  const state = createEngineState();
  if (Array.isArray(parsed.items)) {
    for (const entry of parsed.items) {
      if (!isRecord(entry) || typeof entry.id !== 'string' || typeof entry.kind !== 'string') {
        errors.push('Dropped a malformed graphic item');
        continue;
      }
      if (!KNOWN_KINDS.has(entry.kind)) {
        errors.push(`Dropped unknown graphic kind: ${entry.kind}`);
        continue;
      }
      state.items.push(entry as unknown as GraphicItem);
    }
    state.items = normalizeZ(state.items);
  }
  if (Array.isArray(parsed.kits)) {
    for (const entry of parsed.kits) {
      if (isRecord(entry) && typeof entry.id === 'string' && typeof entry.name === 'string') {
        state.kits.push({ ...entry, builtin: false } as BrandingKit);
      } else {
        errors.push('Dropped a malformed branding kit');
      }
    }
  }
  if (typeof parsed.activeKitId === 'string') state.activeKitId = parsed.activeKitId;
  return { state, errors };
}
