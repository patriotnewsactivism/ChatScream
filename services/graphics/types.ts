/**
 * Graphics engine types (ChatScream Assembly Bible Phase 3, item 12 —
 * graphics and overlay engine).
 *
 * The engine is the editable production graphics system layered on top of
 * the legacy `GraphicsState` (scoreboard / timer / lower-third / images in
 * components/GraphicsOverlay.tsx). Every graphic is a `GraphicItem`: a
 * typed, named, z-ordered element that can be created, edited, saved and
 * reused, and that renders into the program output through the compositor
 * (`services/compositor/render2d.ts` → `drawEngineGraphics`), so the local
 * preview shows the exact same composition as the broadcast.
 *
 * Coordinates are expressed against the 1920x1080 reference frame: each
 * item has an anchor plus pixel offsets, and the renderer scales them to
 * the active output profile.
 */

export type GraphicAnchor =
  | 'top-left'
  | 'top-right'
  | 'bottom-left'
  | 'bottom-right'
  | 'top-center'
  | 'bottom-center'
  | 'center';

export type GraphicFontFamily = 'sans' | 'serif' | 'mono' | 'condensed' | 'display';

export type GraphicAnimation = 'none' | 'fade' | 'slide-in' | 'pulse' | 'flash';

/** CSS font stack for a graphic font family. */
export function fontFamilyCss(font: GraphicFontFamily): string {
  switch (font) {
    case 'serif':
      return 'Georgia, "Times New Roman", serif';
    case 'mono':
      return '"JetBrains Mono", ui-monospace, Menlo, monospace';
    case 'condensed':
      return '"Arial Narrow", "Helvetica Neue Condensed", sans-serif';
    case 'display':
      return 'Impact, "Arial Black", sans-serif';
    case 'sans':
    default:
      return '"Inter", "Helvetica Neue", Arial, sans-serif';
  }
}

export type GraphicItemKind =
  | 'lower-third'
  | 'breaking-banner'
  | 'ticker'
  | 'logo'
  | 'countdown'
  | 'scoreboard'
  | 'comment'
  | 'image'
  | 'stinger'
  | 'chroma-key';

export const GRAPHIC_ITEM_KINDS: GraphicItemKind[] = [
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
];

export const GRAPHIC_ITEM_LABELS: Record<GraphicItemKind, string> = {
  'lower-third': 'Lower Third',
  'breaking-banner': 'Breaking News Banner',
  ticker: 'Scrolling Ticker',
  logo: 'Animated Logo',
  countdown: 'Countdown Timer',
  scoreboard: 'Scoreboard',
  comment: 'Audience Comment',
  image: 'PNG Overlay',
  stinger: 'Animated Stinger',
  'chroma-key': 'Chroma Key Source',
};

interface GraphicItemBase {
  id: string;
  kind: GraphicItemKind;
  /** Operator-facing name, shown in the item list. */
  name: string;
  visible: boolean;
  /** Draw order, low → high. Normalised to 0..n-1 by the engine. */
  zIndex: number;
  anchor: GraphicAnchor;
  /** Pixel offsets from the anchor, at the 1920x1080 reference frame. */
  offsetX: number;
  offsetY: number;
  /** Overall opacity, 0..1. */
  opacity: number;
  fontFamily: GraphicFontFamily;
  primaryColor: string;
  accentColor: string;
  animation: GraphicAnimation;
  /** In/out animation length, ms. */
  animationDurationMs: number;
  /** Epoch ms the item was last shown (drives in-animations). Null = never. */
  shownAt: number | null;
}

export interface LowerThirdItem extends GraphicItemBase {
  kind: 'lower-third';
  line1: string;
  line2: string;
}

export interface BreakingBannerItem extends GraphicItemBase {
  kind: 'breaking-banner';
  headline: string;
  subhead: string;
  /** Flash the accent bar while visible. */
  flashing: boolean;
}

export interface TickerItem extends GraphicItemBase {
  kind: 'ticker';
  items: string[];
  separator: string;
  /** Scroll speed, px per frame at 60fps reference. */
  speed: number;
  label: string;
}

export interface LogoItem extends GraphicItemBase {
  kind: 'logo';
  imageUrl: string;
  /** Logo width in px at the 1920x1080 reference frame. */
  width: number;
}

export interface CountdownItem extends GraphicItemBase {
  kind: 'countdown';
  mode: 'countdown' | 'countup';
  /** Total length in seconds. */
  durationSeconds: number;
  /** Epoch ms the timer was (re)started, or null when idle. */
  startedAt: number | null;
  running: boolean;
  label: string;
}

export interface ScoreboardItem extends GraphicItemBase {
  kind: 'scoreboard';
  team1: { name: string; score: number; color: string };
  team2: { name: string; score: number; color: string };
  period: string;
  clock: string;
}

export interface CommentItem extends GraphicItemBase {
  kind: 'comment';
  author: string;
  text: string;
  platform: string;
  avatarColor: string;
  /** Seconds the comment stays on screen once shown. */
  durationSeconds: number;
}

export interface ImageItem extends GraphicItemBase {
  kind: 'image';
  imageUrl: string;
  /** Scale relative to the source image's natural size, 0.05..2. */
  scale: number;
}

export interface StingerItem extends GraphicItemBase {
  kind: 'stinger';
  text: string;
  /** Full sweep length, ms. */
  durationMs: number;
  /** Epoch ms the stinger was last triggered, or null when idle. */
  triggeredAt: number | null;
  direction: 'left' | 'right';
}

export interface ChromaKeyItem extends GraphicItemBase {
  kind: 'chroma-key';
  sourceUrl: string;
  sourceKind: 'image' | 'video';
  /** Key colour as #rrggbb. */
  keyColor: string;
  /** Colour distance below which a pixel is fully transparent, 0..1. */
  similarity: number;
  /** Blend width above the similarity threshold, 0..1. */
  smoothness: number;
  /** Drawn width in px at the 1920x1080 reference frame. */
  width: number;
}

export type GraphicItem =
  | LowerThirdItem
  | BreakingBannerItem
  | TickerItem
  | LogoItem
  | CountdownItem
  | ScoreboardItem
  | CommentItem
  | ImageItem
  | StingerItem
  | ChromaKeyItem;

/** A reusable branding kit: colours + font applied to every graphic item. */
export interface BrandingKit {
  id: string;
  name: string;
  /** Built-in kits ship with the app; custom kits are saved by the user. */
  builtin: boolean;
  primaryColor: string;
  accentColor: string;
  fontFamily: GraphicFontFamily;
  /** Default lower-third background colour. */
  lowerThirdBg: string;
  /** Default ticker background colour. */
  tickerBg: string;
  /** Default breaking-banner background colour. */
  bannerBg: string;
  /** Optional logo URL applied to logo items when the kit is applied. */
  logoUrl?: string;
}

/** The full editable graphics state: items + kits + the active kit. */
export interface GraphicsEngineState {
  version: 1;
  items: GraphicItem[];
  /** Custom (user-saved) kits. Built-ins live in `kits.ts`. */
  kits: BrandingKit[];
  activeKitId: string | null;
}

/** Per-item mutable render state owned by the compositor, not the editor. */
export interface GraphicsRuntime {
  /** Ticker scroll offset per ticker item id, px. */
  tickerX: Record<string, number>;
  /** Last frame timestamp per item id, for animation progress. */
  lastFrameAt: Record<string, number>;
}
