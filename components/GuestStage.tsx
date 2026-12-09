/**
 * Guest stage UI (guest-to-stage feature): the Guests tray, the drag drop
 * zones over the stage, and the pending "staged" bar with Take.
 *
 * Mobile-first: a tap stages the default layout (side by side), a
 * long-press (or the chevron) opens the preset strip, and dragging a tile
 * up onto the stage shows drop zones (corners = PiP, halves = side by
 * side, centre = guest full). Nothing goes to air until Take.
 */
import React, { useEffect, useRef, useState } from 'react';
import { ChevronDown, X, ArrowRight, UserMinus } from 'lucide-react';
import type { Scene, SceneTransition } from '../types';
import type { ConnectionQuality, GuestConnection } from '../services/webrtcGuestService';
import type { GuestStageState } from '../hooks/useGuestStage';
import {
  DEFAULT_GUEST_PLACEMENT,
  GUEST_LAYOUT_LABELS,
  PIP_CORNERS,
  placementForZone,
  STAGE_H,
  STAGE_TRANSITION_LABELS,
  STAGE_TRANSITION_TYPES,
  STAGE_W,
  type GuestPlacement,
  type PipCorner,
} from '../services/stageLayouts';

const LONG_PRESS_MS = 500;
const DRAG_START_PX = 8;

export interface GuestDragState {
  guestId: string;
  x: number;
  y: number;
  /** Drop zone currently under the pointer, if any. */
  zone: string | null;
}

const zoneAt = (x: number, y: number): string | null => {
  if (typeof document === 'undefined' || !document.elementFromPoint) return null;
  const el = document.elementFromPoint(x, y);
  const zoneEl = el?.closest?.('[data-stage-drop]') as HTMLElement | null | undefined;
  return zoneEl?.dataset.stageDrop ?? null;
};

// ── tile ────────────────────────────────────────────────────────────────

const GuestThumb: React.FC<{ stream: MediaStream }> = ({ stream }) => {
  const ref = useRef<HTMLVideoElement | null>(null);
  useEffect(() => {
    const v = ref.current;
    if (!v) return;
    if (v.srcObject !== stream) {
      v.srcObject = stream;
      void v.play?.()?.catch?.(() => undefined);
    }
  }, [stream]);
  return <video ref={ref} muted playsInline autoPlay className="w-full h-full object-cover pointer-events-none" />;
};

interface GuestTileProps {
  guest: GuestConnection;
  quality?: ConnectionQuality;
  status: 'program' | 'staged' | 'off';
  onTap: () => void;
  onMenu: () => void;
  onDrag: (drag: GuestDragState | null) => void;
  onDrop: (zone: string) => void;
}

const GuestTile: React.FC<GuestTileProps> = ({ guest, quality, status, onTap, onMenu, onDrag, onDrop }) => {
  const press = useRef<{ x: number; y: number; dragging: boolean; long: boolean; timer: ReturnType<typeof setTimeout> | null } | null>(null);

  const reset = () => {
    if (press.current?.timer) clearTimeout(press.current.timer);
    press.current = null;
  };

  const ring =
    status === 'program'
      ? 'ring-2 ring-red-500'
      : status === 'staged'
        ? 'ring-2 ring-yellow-400'
        : 'ring-1 ring-gray-700';

  return (
    <div className={'relative shrink-0 w-28 rounded-lg overflow-hidden bg-dark-950 select-none ' + ring}>
      <button
        type="button"
        data-testid={'guest-tile-' + guest.id}
        aria-label={(status === 'off' ? 'Stage ' : 'Take off stage: ') + guest.displayName}
        className="block w-full aspect-video bg-black"
        style={{ touchAction: 'pan-x' }}
        onPointerDown={(e) => {
          reset();
          try {
            (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
          } catch {
            // Pointer capture is best-effort (unsupported in some test envs).
          }
          const timer = setTimeout(() => {
            if (press.current && !press.current.dragging) {
              press.current.long = true;
              onMenu();
            }
          }, LONG_PRESS_MS);
          press.current = { x: e.clientX, y: e.clientY, dragging: false, long: false, timer };
        }}
        onPointerMove={(e) => {
          const p = press.current;
          if (!p || p.long) return;
          if (!p.dragging && Math.hypot(e.clientX - p.x, e.clientY - p.y) > DRAG_START_PX) {
            p.dragging = true;
            if (p.timer) clearTimeout(p.timer);
          }
          if (p.dragging) onDrag({ guestId: guest.id, x: e.clientX, y: e.clientY, zone: zoneAt(e.clientX, e.clientY) });
        }}
        onPointerUp={(e) => {
          const p = press.current;
          reset();
          if (!p) return;
          if (p.dragging) {
            const zone = zoneAt(e.clientX, e.clientY);
            onDrag(null);
            if (zone) onDrop(zone);
            return;
          }
          if (!p.long) onTap();
        }}
        onPointerCancel={() => {
          reset();
          onDrag(null);
        }}
        onContextMenu={(e) => e.preventDefault()}
      >
        <GuestThumb stream={guest.stream} />
      </button>
      <div className="flex items-center gap-1 px-1.5 py-1 text-[10px]">
        <span className={'w-1.5 h-1.5 rounded-full shrink-0 ' + (!quality ? 'bg-gray-500' : quality.offline || quality.level === 'poor' ? 'bg-red-500' : quality.level === 'fair' ? 'bg-yellow-400' : 'bg-green-400')} />
        <span className="flex-1 truncate text-gray-200">{guest.displayName}</span>
        <button type="button" onClick={onMenu} className="p-0.5 rounded hover:bg-gray-700" aria-label={'Layouts for ' + guest.displayName}>
          <ChevronDown size={12} />
        </button>
      </div>
      {status !== 'off' && (
        <span className={'absolute top-1 left-1 px-1 rounded text-[9px] font-bold ' + (status === 'program' ? 'bg-red-600' : 'bg-yellow-500 text-black')}>
          {status === 'program' ? 'LIVE' : 'PREVIEW'}
        </span>
      )}
    </div>
  );
};

// ── tray ────────────────────────────────────────────────────────────────

export interface GuestTrayProps {
  guests: GuestConnection[];
  quality: Record<string, ConnectionQuality>;
  stage: GuestStageState;
  onDrag: (drag: GuestDragState | null) => void;
}

export const GuestTray: React.FC<GuestTrayProps> = ({ guests, quality, stage, onDrag }) => {
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const [corner, setCorner] = useState<PipCorner>('bottom-right');
  if (guests.length === 0) return null;

  // Tap toggles against what the director will see next: the staged layout
  // when one is pending, otherwise what is on air.
  const effectiveOnStage = new Set(stage.staged ? stage.stagedGuestIds : stage.programGuestIds);
  const menuGuest = guests.find((g) => g.id === menuFor) ?? null;

  const place = (g: GuestConnection, placement: GuestPlacement) => {
    stage.placeGuest(g.id, g.displayName, placement);
    setMenuFor(null);
  };

  return (
    <div className="w-full space-y-2" data-testid="guest-tray">
      <div className="flex items-center justify-between px-1">
        <p className="text-[10px] uppercase tracking-wide text-gray-500">Guests · tap to stage, hold for layouts, drag onto the stage</p>
      </div>
      <div className="flex gap-2 overflow-x-auto pb-1 px-1">
        {guests.map((g) => (
          <GuestTile
            key={g.id}
            guest={g}
            quality={quality[g.id]}
            status={stage.stagedGuestIds.includes(g.id) ? 'staged' : stage.programGuestIds.includes(g.id) ? 'program' : 'off'}
            onTap={() =>
              effectiveOnStage.has(g.id) ? stage.removeGuest(g.id) : stage.placeGuest(g.id, g.displayName, DEFAULT_GUEST_PLACEMENT)
            }
            onMenu={() => setMenuFor((cur) => (cur === g.id ? null : g.id))}
            onDrag={onDrag}
            onDrop={(zone) => {
              const placement = placementForZone(zone);
              if (placement) stage.placeGuest(g.id, g.displayName, placement);
            }}
          />
        ))}
      </div>
      {menuGuest && (
        <div className="flex flex-wrap items-center gap-1.5 bg-dark-900 border border-gray-700 rounded-lg p-2" data-testid="guest-preset-strip">
          <span className="text-[11px] text-gray-400 mr-1 truncate max-w-[8rem]">{menuGuest.displayName}:</span>
          <button type="button" className="px-2 py-1 rounded bg-brand-500 text-[11px] font-bold" onClick={() => place(menuGuest, { preset: 'side-by-side', side: 'right' })}>
            {GUEST_LAYOUT_LABELS['side-by-side']}
          </button>
          <span className="inline-flex items-center gap-1">
            <button type="button" className="px-2 py-1 rounded bg-gray-700 text-[11px] font-bold" onClick={() => place(menuGuest, { preset: 'pip', corner })}>
              {GUEST_LAYOUT_LABELS.pip}
            </button>
            <span className="grid grid-cols-2 gap-0.5" role="radiogroup" aria-label="PiP corner">
              {PIP_CORNERS.map((c) => (
                <button
                  key={c}
                  type="button"
                  role="radio"
                  aria-checked={corner === c}
                  aria-label={c.replace('-', ' ')}
                  onClick={() => setCorner(c)}
                  className={'w-3 h-2 rounded-sm ' + (corner === c ? 'bg-brand-400' : 'bg-gray-600')}
                />
              ))}
            </span>
          </span>
          <button type="button" className="px-2 py-1 rounded bg-gray-700 text-[11px] font-bold" onClick={() => place(menuGuest, { preset: 'guest-full' })}>
            {GUEST_LAYOUT_LABELS['guest-full']}
          </button>
          <button type="button" className="px-2 py-1 rounded bg-gray-700 text-[11px] font-bold" onClick={() => place(menuGuest, { preset: 'host-only' })}>
            {GUEST_LAYOUT_LABELS['host-only']}
          </button>
          {effectiveOnStage.has(menuGuest.id) && (
            <button
              type="button"
              className="inline-flex items-center gap-1 px-2 py-1 rounded bg-red-900/60 text-red-200 text-[11px] font-bold"
              onClick={() => {
                stage.removeGuest(menuGuest.id);
                setMenuFor(null);
              }}
            >
              <UserMinus size={12} /> Off stage
            </button>
          )}
          <button type="button" className="ml-auto p-1 rounded hover:bg-gray-700" aria-label="Close layouts" onClick={() => setMenuFor(null)}>
            <X size={13} />
          </button>
        </div>
      )}
    </div>
  );
};

// ── drop zones ──────────────────────────────────────────────────────────

const ZONES: Array<{ id: string; label: string; style: React.CSSProperties }> = [
  { id: 'pip:top-left', label: 'PiP', style: { left: 0, top: 0, width: '30%', height: '30%' } },
  { id: 'pip:top-right', label: 'PiP', style: { right: 0, top: 0, width: '30%', height: '30%' } },
  { id: 'pip:bottom-left', label: 'PiP', style: { left: 0, bottom: 0, width: '30%', height: '30%' } },
  { id: 'pip:bottom-right', label: 'PiP', style: { right: 0, bottom: 0, width: '30%', height: '30%' } },
  { id: 'side:left', label: 'Left', style: { left: 0, top: '32%', width: '30%', height: '36%' } },
  { id: 'side:right', label: 'Right', style: { right: 0, top: '32%', width: '30%', height: '36%' } },
  { id: 'full', label: 'Full', style: { left: '32%', top: '25%', width: '36%', height: '50%' } },
];

export const StageDropZones: React.FC<{ drag: GuestDragState | null }> = ({ drag }) => {
  if (!drag) return null;
  return (
    <div className="absolute inset-0 z-30" data-testid="stage-drop-zones">
      {ZONES.map((z) => (
        <div
          key={z.id}
          data-stage-drop={z.id}
          style={z.style}
          className={
            'absolute m-1 rounded-lg border-2 border-dashed flex items-center justify-center text-[10px] font-bold uppercase ' +
            (drag.zone === z.id ? 'border-yellow-300 bg-yellow-400/30 text-yellow-100' : 'border-white/40 bg-black/30 text-white/70')
          }
        >
          {z.label}
        </div>
      ))}
    </div>
  );
};

/** Floating ghost that follows the pointer while a guest is dragged. */
export const GuestDragGhost: React.FC<{ drag: GuestDragState | null; name?: string }> = ({ drag, name }) => {
  if (!drag) return null;
  return (
    <div
      className="fixed z-[70] pointer-events-none px-2 py-1 rounded bg-brand-500 text-white text-xs font-bold shadow-lg"
      style={{ left: drag.x + 10, top: drag.y + 10 }}
    >
      {name ?? 'Guest'}
    </div>
  );
};

// ── staged (pending) bar ────────────────────────────────────────────────

/** Mini schematic of a staged scene's camera windows. */
const StageSchematic: React.FC<{ scene: Scene }> = ({ scene }) => (
  <div className="relative w-16 aspect-video bg-black rounded-sm border border-gray-600 shrink-0" aria-hidden>
    {scene.sources
      .filter((s) => s.isVisible && (s.type === 'camera' || s.type === 'guest'))
      .sort((a, b) => a.zIndex - b.zIndex)
      .map((s) => (
        <div
          key={s.id}
          className={'absolute rounded-[1px] ' + (s.type === 'guest' ? 'bg-yellow-400/80' : 'bg-brand-400/80')}
          style={{
            left: (s.x / STAGE_W) * 100 + '%',
            top: (s.y / STAGE_H) * 100 + '%',
            width: (s.width / STAGE_W) * 100 + '%',
            height: (s.height / STAGE_H) * 100 + '%',
          }}
        />
      ))}
  </div>
);

export interface StagedTakeBarProps {
  stage: GuestStageState;
  /** Multiview: the staged layout is already on the Preview monitor. */
  previewVisible: boolean;
}

export const StagedTakeBar: React.FC<StagedTakeBarProps> = ({ stage, previewVisible }) => {
  if (!stage.staged) return null;
  return (
    <div className="flex flex-wrap items-center gap-2 bg-yellow-950/60 border border-yellow-600/60 rounded-xl px-3 py-2" data-testid="staged-take-bar">
      <StageSchematic scene={stage.staged} />
      <div className="flex-1 min-w-[8rem]">
        <p className="text-[10px] uppercase tracking-wide text-yellow-300 font-bold">{previewVisible ? 'In preview' : 'Staged'}</p>
        <p className="text-xs text-gray-100 truncate">{stage.stagedLabel}</p>
      </div>
      <label className="flex items-center gap-1 text-[11px] text-gray-300">
        <span className="sr-only">Transition</span>
        <select
          aria-label="Transition"
          value={stage.transition.type}
          onChange={(e) => stage.setTransitionType(e.target.value as SceneTransition['type'])}
          className="bg-dark-900 border border-gray-600 rounded px-1.5 py-1 text-[11px]"
        >
          {STAGE_TRANSITION_TYPES.map((t) => (
            <option key={t} value={t}>
              {STAGE_TRANSITION_LABELS[t] ?? t}
            </option>
          ))}
        </select>
      </label>
      <button
        type="button"
        onClick={stage.discard}
        className="inline-flex items-center gap-1 px-2 py-1.5 rounded bg-gray-700 hover:bg-gray-600 text-[11px] font-bold"
      >
        <X size={13} /> Discard
      </button>
      <button
        type="button"
        onClick={() => stage.take()}
        className="inline-flex items-center gap-1 px-3 py-1.5 rounded bg-red-600 hover:bg-red-500 text-xs font-bold shadow-lg shadow-red-900/40 active:scale-95"
      >
        <ArrowRight size={14} /> TAKE
      </button>
    </div>
  );
};
