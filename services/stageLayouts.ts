/**
 * Guest stage layouts — one-tap placement of a linked guest camera.
 *
 * Pure functions only (no React, no DOM), so placement is unit-testable.
 * A layout preset stages the host camera and one guest into a scene. Each
 * preset has separate geometry for the 16:9 landscape program and the 9:16
 * vertical composition: landscape rects are written into the source's
 * x/y/width/height (scene pixels, 1280x720 — the same space useScenes
 * uses), vertical rects into SceneSource.portraitRect (normalized), which
 * the portrait re-stage in services/dualFormat.ts honours.
 *
 * Staging never touches the user's own scenes: the result is a dedicated
 * "Guest Stage" scene cloned from whatever was on air, so taking a guest
 * live and back off is non-destructive.
 */

import type { NormalizedRect, Scene, SceneSource, SceneTransition } from '../types';

export type GuestLayoutPreset = 'side-by-side' | 'pip' | 'guest-full' | 'host-only';
export type PipCorner = 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right';
export type GuestSide = 'left' | 'right';

export interface GuestPlacement {
  preset: GuestLayoutPreset;
  /** PiP only. Defaults to bottom-right. */
  corner?: PipCorner;
  /** Side by side only: which window the guest takes. Defaults to right. */
  side?: GuestSide;
}

export const DEFAULT_GUEST_PLACEMENT: GuestPlacement = { preset: 'side-by-side', side: 'right' };

export const GUEST_STAGE_SCENE_ID = 'guest-stage';
export const GUEST_STAGE_SCENE_NAME = 'Guest Stage';

/** Scene pixel space (matches CANVAS_W/H in hooks/useScenes.ts). */
export const STAGE_W = 1280;
export const STAGE_H = 720;

export const GUEST_LAYOUT_LABELS: Record<GuestLayoutPreset, string> = {
  'side-by-side': 'Side by side',
  pip: 'PiP corner',
  'guest-full': 'Guest full',
  'host-only': 'Host only',
};

export const PIP_CORNERS: PipCorner[] = ['top-left', 'top-right', 'bottom-left', 'bottom-right'];

/** Transitions offered for a take. Fade is the default. */
export const STAGE_TRANSITION_TYPES: Array<SceneTransition['type']> = ['fade', 'cut', 'slide', 'wipe', 'zoom'];

export const STAGE_TRANSITION_LABELS: Record<string, string> = {
  fade: 'Fade',
  cut: 'Cut',
  slide: 'Slide',
  wipe: 'Wipe',
  zoom: 'Zoom',
};

export const DEFAULT_STAGE_TRANSITION: SceneTransition = { type: 'fade', duration: 400, easing: 'ease-in-out' };

export function stageTransition(type: SceneTransition['type']): SceneTransition {
  if (type === 'cut') return { type: 'cut', duration: 0, easing: 'linear' };
  return { type, duration: 400, easing: 'ease-in-out' };
}

const FULL: NormalizedRect = { x: 0, y: 0, width: 1, height: 1 };

// ── preset geometry ─────────────────────────────────────────────────────

/** Two cutout windows, 16:9 program. Left / right window rects. */
const LANDSCAPE_SIDE = {
  left: { x: 0.025, y: 0.19, width: 0.46, height: 0.62 },
  right: { x: 0.515, y: 0.19, width: 0.46, height: 0.62 },
};

/** Two cutout windows, 9:16 vertical: stacked top / bottom. */
const PORTRAIT_SIDE = {
  left: { x: 0.05, y: 0.06, width: 0.9, height: 0.43 },
  right: { x: 0.05, y: 0.51, width: 0.9, height: 0.43 },
};

function pipRect(corner: PipCorner, w: number, h: number, margin: number, marginY: number): NormalizedRect {
  const x = corner.endsWith('left') ? margin : 1 - margin - w;
  const y = corner.startsWith('top') ? marginY : 1 - marginY - h;
  return { x, y, width: w, height: h };
}

export interface PresetRects {
  /** Null = the host is hidden. */
  host: NormalizedRect | null;
  /** Null = the guest is off stage. */
  guest: NormalizedRect | null;
}

/** Normalized host/guest rects for a placement in one format. */
export function presetRects(placement: GuestPlacement, format: 'landscape' | 'portrait'): PresetRects {
  const side = placement.side ?? 'right';
  const other: GuestSide = side === 'right' ? 'left' : 'right';
  switch (placement.preset) {
    case 'side-by-side': {
      const table = format === 'landscape' ? LANDSCAPE_SIDE : PORTRAIT_SIDE;
      return { host: table[other], guest: table[side] };
    }
    case 'pip': {
      const corner = placement.corner ?? 'bottom-right';
      return {
        host: FULL,
        guest:
          format === 'landscape'
            ? pipRect(corner, 0.28, 0.28, 0.03, 0.04)
            : pipRect(corner, 0.42, 0.24, 0.04, 0.03),
      };
    }
    case 'guest-full':
      return { host: null, guest: FULL };
    case 'host-only':
    default:
      return { host: FULL, guest: null };
  }
}

// ── scene helpers ───────────────────────────────────────────────────────

export const guestDeviceId = (guestId: string): string => 'guest:' + guestId;

const toStagePx = (r: NormalizedRect) => ({
  x: Math.round(r.x * STAGE_W),
  y: Math.round(r.y * STAGE_H),
  width: Math.round(r.width * STAGE_W),
  height: Math.round(r.height * STAGE_H),
});

/** Guest ids visible (on stage) in a scene. */
export function onStageGuestIds(scene: Scene | null | undefined): string[] {
  if (!scene) return [];
  return scene.sources
    .filter((s) => s.type === 'guest' && s.isVisible && (s.deviceId ?? '').startsWith('guest:'))
    .map((s) => (s.deviceId as string).slice('guest:'.length));
}

/** Connected guests that are not on stage in the program scene. */
export function offStageGuestIds(connectedIds: string[], programScene: Scene | null | undefined): string[] {
  const on = new Set(onStageGuestIds(programScene));
  return connectedIds.filter((id) => !on.has(id));
}

/**
 * The base a new staging starts from: the guest stage itself when it is
 * already on air, else a clone of the on-air scene (or of the default
 * camera scene) under the guest-stage id.
 */
export function guestStageBase(onAir: Scene | null | undefined, fallback: Scene | null | undefined): Scene {
  if (onAir && onAir.id === GUEST_STAGE_SCENE_ID) return onAir;
  const from = onAir ?? fallback;
  const sources: SceneSource[] = from
    ? from.sources.map((s) => ({ ...s }))
    : [
        {
          id: 'cam-1',
          type: 'camera',
          x: 0,
          y: 0,
          width: STAGE_W,
          height: STAGE_H,
          zIndex: 1,
          opacity: 1,
          isVisible: true,
        },
      ];
  return {
    id: GUEST_STAGE_SCENE_ID,
    name: GUEST_STAGE_SCENE_NAME,
    description: from ? 'Guest layout staged from ' + from.name : 'Guest layout',
    sources,
    transition: { ...DEFAULT_STAGE_TRANSITION },
  };
}

export interface StageGuestInput {
  guestId: string;
  displayName?: string;
}

/**
 * Stage one guest into a scene with a layout preset. Returns a new scene
 * (input untouched). Other guests go off stage (hidden, kept in the scene
 * so a later swap is instant); the host camera is repositioned; every
 * other source (backgrounds, text, screen) is left as it was.
 * 'host-only' takes every guest off stage; guest may be null for it.
 */
export function applyGuestPlacement(
  scene: Scene,
  guest: StageGuestInput | null,
  placement: GuestPlacement,
): Scene {
  const land = presetRects(placement, 'landscape');
  const port = presetRects(placement, 'portrait');
  const targetDevice = guest ? guestDeviceId(guest.guestId) : null;
  let sources = scene.sources.map((s) => ({ ...s }));

  // Host camera: the first camera source, added if the scene has none.
  let host = sources.find((s) => s.type === 'camera');
  if (!host) {
    host = {
      id: 'stage-host-cam',
      type: 'camera',
      x: 0,
      y: 0,
      width: STAGE_W,
      height: STAGE_H,
      zIndex: 1,
      opacity: 1,
      isVisible: true,
    };
    sources = [...sources, host];
  }
  if (land.host && port.host) {
    Object.assign(host, toStagePx(land.host), { isVisible: true, portraitRect: { ...port.host } });
  } else {
    host.isVisible = false;
  }

  const maxZ = sources.reduce((m, s) => Math.max(m, s.zIndex), 0);

  // Every guest other than the target goes off stage.
  for (const s of sources) {
    if (s.type === 'guest' && s.deviceId !== targetDevice) s.isVisible = false;
  }

  if (targetDevice && guest) {
    let g = sources.find((s) => s.type === 'guest' && s.deviceId === targetDevice);
    if (!g) {
      g = {
        id: 'stage-' + targetDevice.replace(/[^a-zA-Z0-9_-]/g, '_'),
        type: 'guest',
        deviceId: targetDevice,
        name: guest.displayName ?? 'Guest',
        x: 0,
        y: 0,
        width: STAGE_W,
        height: STAGE_H,
        zIndex: maxZ + 1,
        opacity: 1,
        isVisible: false,
      };
      sources = [...sources, g];
    }
    if (guest.displayName) g.name = guest.displayName;
    if (land.guest && port.guest) {
      // The guest always draws above the host so a PiP corner is never hidden.
      Object.assign(g, toStagePx(land.guest), {
        isVisible: true,
        zIndex: Math.max(g.zIndex, host.zIndex + 1),
        portraitRect: { ...port.guest },
      });
    } else {
      g.isVisible = false;
    }
  }

  return { ...scene, sources, updatedAt: new Date().toISOString() };
}

/** Take one guest off stage, leaving the host full frame. */
export function removeGuestFromStage(scene: Scene, guestId: string): Scene {
  const onStage = onStageGuestIds(scene);
  if (!onStage.includes(guestId)) return scene;
  return applyGuestPlacement(scene, null, { preset: 'host-only' });
}

/** Map a stage drop-zone id ('full', 'side:left', 'pip:top-right'…) to a placement. */
export function placementForZone(zone: string): GuestPlacement | null {
  if (zone === 'full') return { preset: 'guest-full' };
  if (zone === 'side:left') return { preset: 'side-by-side', side: 'left' };
  if (zone === 'side:right') return { preset: 'side-by-side', side: 'right' };
  if (zone.startsWith('pip:')) {
    const corner = zone.slice(4) as PipCorner;
    if (PIP_CORNERS.includes(corner)) return { preset: 'pip', corner };
  }
  return null;
}

/** Short human description of a staged layout, for the pending bar. */
export function describePlacement(placement: GuestPlacement, guestName: string | null): string {
  if (placement.preset === 'host-only' || !guestName) return 'Host only';
  if (placement.preset === 'pip') return guestName + ' · PiP ' + (placement.corner ?? 'bottom-right').replace('-', ' ');
  if (placement.preset === 'guest-full') return guestName + ' · full frame';
  return 'You + ' + guestName + ' · side by side';
}
