/**
 * GraphicsOverlay — Custom graphics, lower-thirds, scoreboards, and timers.
 *
 * Provides a Switcher-style graphics system with:
 * - Scoreboard (2 teams, score + period/quarter)
 * - Custom lower-third (name + title, fully styled)
 * - Countdown/count-up timer
 * - Custom image overlays (PNG/WebP with transparency)
 *
 * All overlays export as canvas-drawable data consumed by CanvasCompositor.
 */
import React, { useState, useCallback } from 'react';
import {
  Trophy,
  Timer,
  Type,
  Image as ImageIcon,
  Plus,
  Minus,
  Eye,
  EyeOff,
  RotateCcw,
  Trash2,
  Layers,
  Palette,
  Copy,
  ChevronUp,
  ChevronDown,
  Zap,
  Play,
  Square,
} from 'lucide-react';
import type { GraphicsEngineState, GraphicItem, GraphicItemKind, BrandingKit } from '../services/graphics/types';
import { GRAPHIC_ITEM_KINDS, GRAPHIC_ITEM_LABELS } from '../services/graphics/types';
import {
  addGraphicItem,
  applyKitById,
  duplicateGraphicItem,
  moveGraphicItem,
  newGraphicId,
  removeCustomKit,
  removeGraphicItem,
  saveCustomKit,
  setGraphicItemVisible,
  startCountdown,
  stopCountdown,
  triggerStinger,
  updateGraphicItem,
} from '../services/graphics/engine';
import { allKits } from '../services/graphics/kits';

// ── Types ──────────────────────────────────────────────────────────────────

export interface Scoreboard {
  visible: boolean;
  team1: { name: string; score: number; color: string };
  team2: { name: string; score: number; color: string };
  period: string; // "Q1", "Half", "OT", etc.
  clock: string;  // Manual or auto
}

export interface OverlayTimer {
  visible: boolean;
  mode: 'countdown' | 'countup';
  seconds: number;
  running: boolean;
  label: string;
}

export interface CustomLowerThird {
  visible: boolean;
  name: string;
  title: string;
  bgColor: string;
  accentColor: string;
}

export interface CustomImage {
  id: string;
  visible: boolean;
  url: string;
  name: string;
  position: 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right' | 'center';
  scale: number; // 0.1 to 1
}

export interface GraphicsState {
  scoreboard: Scoreboard;
  timer: OverlayTimer;
  lowerThird: CustomLowerThird;
  images: CustomImage[];
}

interface GraphicsOverlayProps {
  state: GraphicsState;
  onChange: (state: GraphicsState) => void;
  compact?: boolean;
  /**
   * Editable graphics engine state (Phase 3, item 12). When provided with
   * `onEngineChange`, the panel gains Items + Kits tabs for creating,
   * editing, saving and reusing graphic items and branding kits.
   */
  engineState?: GraphicsEngineState | null;
  onEngineChange?: (state: GraphicsEngineState) => void;
}

// ── Default state ──────────────────────────────────────────────────────────

export const defaultGraphicsState: GraphicsState = {
  scoreboard: {
    visible: false,
    team1: { name: 'HOME', score: 0, color: '#dc2626' },
    team2: { name: 'AWAY', score: 0, color: '#2563eb' },
    period: 'Q1',
    clock: '12:00',
  },
  timer: {
    visible: false,
    mode: 'countdown',
    seconds: 300,
    running: false,
    label: 'Starting Soon',
  },
  lowerThird: {
    visible: false,
    name: '',
    title: '',
    bgColor: '#1e293b',
    accentColor: '#f97316',
  },
  images: [],
};

// ── Component ──────────────────────────────────────────────────────────────

const GraphicsOverlay: React.FC<GraphicsOverlayProps> = ({
  state,
  onChange,
  compact,
  engineState,
  onEngineChange,
}) => {
  const [activeSection, setActiveSection] = useState<
    'scoreboard' | 'timer' | 'l3' | 'images' | 'items' | 'kits'
  >('scoreboard');
  const [selectedItemId, setSelectedItemId] = useState<string | null>(null);
  const [newKitName, setNewKitName] = useState('');

  const update = useCallback(
    (patch: Partial<GraphicsState>) => onChange({ ...state, ...patch }),
    [state, onChange],
  );

  // ── Graphics engine (Phase 3, item 12) ──────────────────────────────
  const engine = engineState ?? null;
  const selectedItem: GraphicItem | null =
    engine?.items.find((i) => i.id === selectedItemId) ?? null;

  const patchSelected = useCallback(
    (patch: Record<string, unknown>) => {
      if (!engine || !onEngineChange || !selectedItem) return;
      onEngineChange(
        updateGraphicItem(engine, selectedItem.id, patch as Partial<GraphicItem>),
      );
    },
    [engine, onEngineChange, selectedItem],
  );

  const addEngineItem = useCallback(
    (kind: GraphicItemKind) => {
      if (!engine || !onEngineChange) return;
      const next = addGraphicItem(engine, kind, {
        visible: true,
        shownAt: Date.now(),
      } as Partial<GraphicItem>);
      onEngineChange(next);
      setSelectedItemId(next.items[next.items.length - 1].id);
    },
    [engine, onEngineChange],
  );

  const updateScore = (team: 'team1' | 'team2', delta: number) => {
    const sb = { ...state.scoreboard };
    sb[team] = { ...sb[team], score: Math.max(0, sb[team].score + delta) };
    update({ scoreboard: sb });
  };

  // Section buttons
  const sections: { key: typeof activeSection; icon: React.ReactNode; label: string }[] = [
    { key: 'scoreboard', icon: <Trophy size={16} />, label: 'Score' },
    { key: 'timer', icon: <Timer size={16} />, label: 'Timer' },
    { key: 'l3', icon: <Type size={16} />, label: 'L3' },
    { key: 'images', icon: <ImageIcon size={16} />, label: 'Images' },
    ...(engine
      ? [
          { key: 'items' as const, icon: <Layers size={16} />, label: 'Items' },
          { key: 'kits' as const, icon: <Palette size={16} />, label: 'Kits' },
        ]
      : []),
  ];

  const inputClass = 'w-full bg-dark-950 border border-gray-700 rounded-lg px-3 py-1.5 text-sm text-white';
  const btnSm = 'p-1.5 rounded-lg border border-gray-700 hover:bg-gray-700 transition-colors';

  return (
    <div className="space-y-3">
      {/* Section tabs */}
      {/* Wraps to two rows rather than clipping the last tab when the host
          column is narrow — this strip lives in a fixed-width sidebar. */}
      <div className="flex flex-wrap gap-1 bg-dark-800 rounded-lg p-1">
        {sections.map((s) => (
          <button
            key={s.key}
            onClick={() => setActiveSection(s.key)}
            title={s.label}
            className={`flex items-center gap-1.5 flex-1 basis-[calc(50%-0.25rem)] min-w-0 justify-center py-1.5 px-2 rounded-md text-xs font-medium transition-colors ${
              activeSection === s.key ? 'bg-brand-500 text-white' : 'text-gray-400 hover:text-white'
            }`}
          >
            <span className="shrink-0">{s.icon}</span>
            {!compact && <span className="truncate">{s.label}</span>}
          </button>
        ))}
      </div>

      {/* Scoreboard */}
      {activeSection === 'scoreboard' && (
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-gray-400 uppercase">Scoreboard</span>
            <button
              onClick={() => update({ scoreboard: { ...state.scoreboard, visible: !state.scoreboard.visible } })}
              className={`${btnSm} ${state.scoreboard.visible ? 'text-green-400' : 'text-gray-500'}`}
            >
              {state.scoreboard.visible ? <Eye size={14} /> : <EyeOff size={14} />}
            </button>
          </div>

          {['team1', 'team2'].map((t) => {
            const team = state.scoreboard[t as 'team1' | 'team2'];
            return (
              <div key={t} className="flex items-center gap-2">
                <input
                  type="color"
                  value={team.color}
                  onChange={(e) =>
                    update({
                      scoreboard: {
                        ...state.scoreboard,
                        [t]: { ...team, color: e.target.value },
                      },
                    })
                  }
                  className="w-8 h-8 rounded border-0 cursor-pointer"
                />
                <input
                  className={`${inputClass} flex-1`}
                  value={team.name}
                  onChange={(e) =>
                    update({
                      scoreboard: {
                        ...state.scoreboard,
                        [t]: { ...team, name: e.target.value },
                      },
                    })
                  }
                  placeholder="Team name"
                />
                <button onClick={() => updateScore(t as 'team1' | 'team2', -1)} className={btnSm}>
                  <Minus size={14} />
                </button>
                <span className="text-xl font-black w-8 text-center">{team.score}</span>
                <button onClick={() => updateScore(t as 'team1' | 'team2', 1)} className={btnSm}>
                  <Plus size={14} />
                </button>
              </div>
            );
          })}

          <div className="flex gap-2">
            <input
              className={`${inputClass} w-20`}
              value={state.scoreboard.period}
              onChange={(e) =>
                update({ scoreboard: { ...state.scoreboard, period: e.target.value } })
              }
              placeholder="Period"
            />
            <input
              className={inputClass}
              value={state.scoreboard.clock}
              onChange={(e) =>
                update({ scoreboard: { ...state.scoreboard, clock: e.target.value } })
              }
              placeholder="Clock"
            />
            <button
              onClick={() => {
                const sb = state.scoreboard;
                update({
                  scoreboard: {
                    ...sb,
                    team1: { ...sb.team1, score: 0 },
                    team2: { ...sb.team2, score: 0 },
                    period: 'Q1',
                    clock: '12:00',
                  },
                });
              }}
              className={btnSm}
              title="Reset scores"
            >
              <RotateCcw size={14} />
            </button>
          </div>
        </div>
      )}

      {/* Timer */}
      {activeSection === 'timer' && (
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-gray-400 uppercase">Timer</span>
            <button
              onClick={() => update({ timer: { ...state.timer, visible: !state.timer.visible } })}
              className={`${btnSm} ${state.timer.visible ? 'text-green-400' : 'text-gray-500'}`}
            >
              {state.timer.visible ? <Eye size={14} /> : <EyeOff size={14} />}
            </button>
          </div>

          <input
            className={inputClass}
            value={state.timer.label}
            onChange={(e) => update({ timer: { ...state.timer, label: e.target.value } })}
            placeholder="Timer label"
          />

          <div className="flex items-center gap-2">
            <select
              className={inputClass}
              value={state.timer.mode}
              onChange={(e) =>
                update({ timer: { ...state.timer, mode: e.target.value as 'countdown' | 'countup' } })
              }
            >
              <option value="countdown">Countdown</option>
              <option value="countup">Count Up</option>
            </select>
            <input
              type="number"
              className={`${inputClass} w-24`}
              value={state.timer.seconds}
              min={0}
              onChange={(e) =>
                update({ timer: { ...state.timer, seconds: Math.max(0, +e.target.value) } })
              }
              placeholder="Seconds"
            />
          </div>

          <button
            onClick={() => update({ timer: { ...state.timer, running: !state.timer.running } })}
            className={`w-full py-2 rounded-lg font-bold text-sm ${
              state.timer.running
                ? 'bg-red-600 hover:bg-red-500'
                : 'bg-green-600 hover:bg-green-500'
            } text-white`}
          >
            {state.timer.running ? 'Stop' : 'Start'}
          </button>
        </div>
      )}

      {/* Lower Third */}
      {activeSection === 'l3' && (
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-gray-400 uppercase">Lower Third</span>
            <button
              onClick={() =>
                update({ lowerThird: { ...state.lowerThird, visible: !state.lowerThird.visible } })
              }
              className={`${btnSm} ${state.lowerThird.visible ? 'text-green-400' : 'text-gray-500'}`}
            >
              {state.lowerThird.visible ? <Eye size={14} /> : <EyeOff size={14} />}
            </button>
          </div>

          <input
            className={inputClass}
            value={state.lowerThird.name}
            onChange={(e) =>
              update({ lowerThird: { ...state.lowerThird, name: e.target.value } })
            }
            placeholder="Name"
          />
          <input
            className={inputClass}
            value={state.lowerThird.title}
            onChange={(e) =>
              update({ lowerThird: { ...state.lowerThird, title: e.target.value } })
            }
            placeholder="Title"
          />
          <div className="flex gap-2">
            <label className="flex items-center gap-2 text-xs text-gray-400">
              BG
              <input
                type="color"
                value={state.lowerThird.bgColor}
                onChange={(e) =>
                  update({ lowerThird: { ...state.lowerThird, bgColor: e.target.value } })
                }
                className="w-8 h-6 rounded border-0 cursor-pointer"
              />
            </label>
            <label className="flex items-center gap-2 text-xs text-gray-400">
              Accent
              <input
                type="color"
                value={state.lowerThird.accentColor}
                onChange={(e) =>
                  update({ lowerThird: { ...state.lowerThird, accentColor: e.target.value } })
                }
                className="w-8 h-6 rounded border-0 cursor-pointer"
              />
            </label>
          </div>
        </div>
      )}

      {/* Image overlays */}
      {activeSection === 'images' && (
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-gray-400 uppercase">Image Overlays</span>
            <label className={`${btnSm} cursor-pointer text-brand-400`}>
              <Plus size={14} />
              <input
                type="file"
                accept="image/*"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (!file) return;
                  const url = URL.createObjectURL(file);
                  update({
                    images: [
                      ...state.images,
                      {
                        id: crypto.randomUUID(),
                        visible: true,
                        url,
                        name: file.name,
                        position: 'top-right',
                        scale: 0.2,
                      },
                    ],
                  });
                }}
              />
            </label>
          </div>

          {state.images.length === 0 && (
            <p className="text-xs text-gray-500 text-center py-4">
              Add PNG or WebP overlays (logos, bugs, graphics)
            </p>
          )}

          {state.images.map((img) => (
            <div key={img.id} className="flex items-center gap-2 bg-dark-800 p-2 rounded-lg">
              <img src={img.url} alt={img.name} className="w-10 h-10 object-contain rounded" />
              <span className="text-xs text-white flex-1 truncate">{img.name}</span>
              <select
                className="bg-dark-950 border border-gray-700 rounded text-xs py-1 px-1 text-white"
                value={img.position}
                onChange={(e) =>
                  update({
                    images: state.images.map((i) =>
                      i.id === img.id ? { ...i, position: e.target.value as any } : i,
                    ),
                  })
                }
              >
                <option value="top-left">↖ TL</option>
                <option value="top-right">↗ TR</option>
                <option value="bottom-left">↙ BL</option>
                <option value="bottom-right">↘ BR</option>
                <option value="center">⊕ CTR</option>
              </select>
              <button
                onClick={() =>
                  update({
                    images: state.images.map((i) =>
                      i.id === img.id ? { ...i, visible: !i.visible } : i,
                    ),
                  })
                }
                className={`${btnSm} ${img.visible ? 'text-green-400' : 'text-gray-500'}`}
              >
                {img.visible ? <Eye size={12} /> : <EyeOff size={12} />}
              </button>
              <button
                onClick={() =>
                  update({ images: state.images.filter((i) => i.id !== img.id) })
                }
                className={`${btnSm} text-red-400`}
              >
                <Trash2 size={12} />
              </button>
            </div>
          ))}
        </div>
      )}

      {/* Graphics engine items (Phase 3, item 12) */}
      {engine && activeSection === 'items' && (
        <div className="space-y-3">
          <span className="text-xs font-bold text-gray-400 uppercase">Graphic Items</span>

          {/* Add item */}
          <div className="flex flex-wrap gap-1">
            {GRAPHIC_ITEM_KINDS.map((kind) => (
              <button
                key={kind}
                onClick={() => addEngineItem(kind)}
                className="px-2 py-1 rounded-md border border-gray-700 text-[11px] text-gray-300 hover:bg-gray-700 hover:text-white transition-colors"
                title={`Add ${GRAPHIC_ITEM_LABELS[kind]}`}
              >
                + {GRAPHIC_ITEM_LABELS[kind]}
              </button>
            ))}
          </div>

          {engine.items.length === 0 && (
            <p className="text-xs text-gray-500 text-center py-4">
              No graphic items yet — add one above. Items render into the program output.
            </p>
          )}

          {/* Item list */}
          {engine.items.map((item) => (
            <div
              key={item.id}
              onClick={() => setSelectedItemId(item.id)}
              className={`flex items-center gap-2 p-2 rounded-lg cursor-pointer ${
                selectedItemId === item.id ? 'bg-dark-700 ring-1 ring-brand-500' : 'bg-dark-800'
              }`}
            >
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  if (onEngineChange)
                    onEngineChange(setGraphicItemVisible(engine, item.id, !item.visible));
                }}
                className={`${btnSm} ${item.visible ? 'text-green-400' : 'text-gray-500'}`}
                title={item.visible ? 'Hide from program' : 'Show on program'}
              >
                {item.visible ? <Eye size={12} /> : <EyeOff size={12} />}
              </button>
              <span className="text-xs text-white flex-1 truncate">
                {item.name}
                <span className="text-gray-500"> · {GRAPHIC_ITEM_LABELS[item.kind]}</span>
              </span>
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  if (onEngineChange) onEngineChange(moveGraphicItem(engine, item.id, 'up'));
                }}
                className={btnSm}
                title="Bring forward (drawn on top)"
              >
                <ChevronUp size={12} />
              </button>
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  if (onEngineChange) onEngineChange(moveGraphicItem(engine, item.id, 'down'));
                }}
                className={btnSm}
                title="Send backward"
              >
                <ChevronDown size={12} />
              </button>
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  if (onEngineChange) onEngineChange(duplicateGraphicItem(engine, item.id));
                }}
                className={btnSm}
                title="Duplicate"
              >
                <Copy size={12} />
              </button>
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  if (onEngineChange) {
                    onEngineChange(removeGraphicItem(engine, item.id));
                    if (selectedItemId === item.id) setSelectedItemId(null);
                  }
                }}
                className={`${btnSm} text-red-400`}
                title="Delete"
              >
                <Trash2 size={12} />
              </button>
            </div>
          ))}

          {/* Selected item editor */}
          {selectedItem && (
            <div className="space-y-2 bg-dark-800 p-3 rounded-lg">
              <span className="text-xs font-bold text-gray-400 uppercase">
                Edit · {GRAPHIC_ITEM_LABELS[selectedItem.kind]}
              </span>
              <input
                className={inputClass}
                value={selectedItem.name}
                onChange={(e) => patchSelected({ name: e.target.value })}
                placeholder="Item name"
              />
              <div className="flex gap-2">
                <select
                  className={`${inputClass} flex-1`}
                  value={selectedItem.anchor}
                  onChange={(e) => patchSelected({ anchor: e.target.value })}
                  title="Anchor position"
                >
                  {(
                    [
                      'top-left',
                      'top-right',
                      'bottom-left',
                      'bottom-right',
                      'top-center',
                      'bottom-center',
                      'center',
                    ] as const
                  ).map((a) => (
                    <option key={a} value={a}>
                      {a}
                    </option>
                  ))}
                </select>
                <select
                  className={`${inputClass} flex-1`}
                  value={selectedItem.fontFamily}
                  onChange={(e) => patchSelected({ fontFamily: e.target.value })}
                  title="Font"
                >
                  <option value="sans">Sans</option>
                  <option value="serif">Serif</option>
                  <option value="mono">Mono</option>
                  <option value="condensed">Condensed</option>
                  <option value="display">Display</option>
                </select>
              </div>
              <div className="flex gap-2 items-center">
                <label className="flex items-center gap-2 text-xs text-gray-400">
                  Primary
                  <input
                    type="color"
                    value={selectedItem.primaryColor}
                    onChange={(e) => patchSelected({ primaryColor: e.target.value })}
                    className="w-8 h-6 rounded border-0 cursor-pointer"
                  />
                </label>
                <label className="flex items-center gap-2 text-xs text-gray-400">
                  Accent
                  <input
                    type="color"
                    value={selectedItem.accentColor}
                    onChange={(e) => patchSelected({ accentColor: e.target.value })}
                    className="w-8 h-6 rounded border-0 cursor-pointer"
                  />
                </label>
                <label className="flex items-center gap-1 text-xs text-gray-400 ml-auto">
                  Opacity
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.05}
                    value={selectedItem.opacity}
                    onChange={(e) => patchSelected({ opacity: +e.target.value })}
                    className="w-20"
                  />
                </label>
              </div>
              <div className="flex gap-2">
                <input
                  type="number"
                  className={`${inputClass} flex-1`}
                  value={selectedItem.offsetX}
                  onChange={(e) => patchSelected({ offsetX: +e.target.value })}
                  placeholder="Offset X"
                  title="Offset X (px at 1920x1080)"
                />
                <input
                  type="number"
                  className={`${inputClass} flex-1`}
                  value={selectedItem.offsetY}
                  onChange={(e) => patchSelected({ offsetY: +e.target.value })}
                  placeholder="Offset Y"
                  title="Offset Y (px at 1920x1080)"
                />
              </div>

              {/* Kind-specific fields */}
              {selectedItem.kind === 'lower-third' && (
                <>
                  <input
                    className={inputClass}
                    value={selectedItem.line1}
                    onChange={(e) => patchSelected({ line1: e.target.value })}
                    placeholder="Name / headline"
                  />
                  <input
                    className={inputClass}
                    value={selectedItem.line2}
                    onChange={(e) => patchSelected({ line2: e.target.value })}
                    placeholder="Title / subline"
                  />
                </>
              )}
              {selectedItem.kind === 'breaking-banner' && (
                <>
                  <input
                    className={inputClass}
                    value={selectedItem.headline}
                    onChange={(e) => patchSelected({ headline: e.target.value })}
                    placeholder="Headline"
                  />
                  <input
                    className={inputClass}
                    value={selectedItem.subhead}
                    onChange={(e) => patchSelected({ subhead: e.target.value })}
                    placeholder="Subhead"
                  />
                  <label className="flex items-center gap-2 text-xs text-gray-400">
                    <input
                      type="checkbox"
                      checked={selectedItem.flashing}
                      onChange={(e) => patchSelected({ flashing: e.target.checked })}
                    />
                    Flashing accent bar
                  </label>
                </>
              )}
              {selectedItem.kind === 'ticker' && (
                <>
                  <input
                    className={inputClass}
                    value={selectedItem.label}
                    onChange={(e) => patchSelected({ label: e.target.value })}
                    placeholder="Ticker label"
                  />
                  <textarea
                    className={`${inputClass} min-h-[64px]`}
                    value={selectedItem.items.join('\n')}
                    onChange={(e) =>
                      patchSelected({
                        items: e.target.value.split('\n').filter((s) => s.trim() !== ''),
                      })
                    }
                    placeholder={'One ticker item per line'}
                  />
                  <div className="flex gap-2 items-center">
                    <label className="text-xs text-gray-400">Speed</label>
                    <input
                      type="number"
                      className={`${inputClass} w-20`}
                      value={selectedItem.speed}
                      min={0.5}
                      step={0.5}
                      onChange={(e) => patchSelected({ speed: Math.max(0.5, +e.target.value) })}
                    />
                  </div>
                </>
              )}
              {selectedItem.kind === 'logo' && (
                <>
                  <input
                    className={inputClass}
                    value={selectedItem.imageUrl}
                    onChange={(e) => patchSelected({ imageUrl: e.target.value })}
                    placeholder="Logo image URL"
                  />
                  <label className={`${btnSm} cursor-pointer text-brand-400 self-start`}>
                    <Plus size={14} /> Upload logo
                    <input
                      type="file"
                      accept="image/*"
                      className="hidden"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (!file) return;
                        patchSelected({ imageUrl: URL.createObjectURL(file) });
                      }}
                    />
                  </label>
                  <div className="flex gap-2 items-center">
                    <label className="text-xs text-gray-400">Width (px)</label>
                    <input
                      type="number"
                      className={`${inputClass} w-24`}
                      value={selectedItem.width}
                      min={16}
                      onChange={(e) => patchSelected({ width: Math.max(16, +e.target.value) })}
                    />
                    <select
                      className={`${inputClass} flex-1`}
                      value={selectedItem.animation}
                      onChange={(e) => patchSelected({ animation: e.target.value })}
                      title="Animation"
                    >
                      <option value="none">Static</option>
                      <option value="pulse">Pulse</option>
                      <option value="fade">Fade in</option>
                      <option value="slide-in">Slide in</option>
                    </select>
                  </div>
                </>
              )}
              {selectedItem.kind === 'countdown' && (
                <>
                  <input
                    className={inputClass}
                    value={selectedItem.label}
                    onChange={(e) => patchSelected({ label: e.target.value })}
                    placeholder="Timer label"
                  />
                  <div className="flex gap-2">
                    <select
                      className={`${inputClass} flex-1`}
                      value={selectedItem.mode}
                      onChange={(e) => patchSelected({ mode: e.target.value })}
                    >
                      <option value="countdown">Countdown</option>
                      <option value="countup">Count Up</option>
                    </select>
                    <input
                      type="number"
                      className={`${inputClass} w-24`}
                      value={selectedItem.durationSeconds}
                      min={0}
                      onChange={(e) =>
                        patchSelected({ durationSeconds: Math.max(0, +e.target.value) })
                      }
                      placeholder="Seconds"
                    />
                  </div>
                  <button
                    onClick={() => {
                      if (!engine || !onEngineChange) return;
                      onEngineChange(
                        selectedItem.running
                          ? stopCountdown(engine, selectedItem.id)
                          : startCountdown(engine, selectedItem.id),
                      );
                    }}
                    className={`w-full py-2 rounded-lg font-bold text-sm flex items-center justify-center gap-2 ${
                      selectedItem.running ? 'bg-red-600 hover:bg-red-500' : 'bg-green-600 hover:bg-green-500'
                    } text-white`}
                  >
                    {selectedItem.running ? <Square size={14} /> : <Play size={14} />}
                    {selectedItem.running ? 'Stop' : 'Start'}
                  </button>
                </>
              )}
              {selectedItem.kind === 'scoreboard' && (
                <>
                  {(['team1', 'team2'] as const).map((t) => {
                    const team = selectedItem[t];
                    return (
                      <div key={t} className="flex items-center gap-2">
                        <input
                          type="color"
                          value={team.color}
                          onChange={(e) =>
                            patchSelected({ [t]: { ...team, color: e.target.value } })
                          }
                          className="w-8 h-8 rounded border-0 cursor-pointer"
                        />
                        <input
                          className={`${inputClass} flex-1`}
                          value={team.name}
                          onChange={(e) =>
                            patchSelected({ [t]: { ...team, name: e.target.value } })
                          }
                          placeholder="Team name"
                        />
                        <button
                          onClick={() =>
                            patchSelected({ [t]: { ...team, score: Math.max(0, team.score - 1) } })
                          }
                          className={btnSm}
                        >
                          <Minus size={14} />
                        </button>
                        <span className="text-xl font-black w-8 text-center">{team.score}</span>
                        <button
                          onClick={() =>
                            patchSelected({ [t]: { ...team, score: team.score + 1 } })
                          }
                          className={btnSm}
                        >
                          <Plus size={14} />
                        </button>
                      </div>
                    );
                  })}
                  <div className="flex gap-2">
                    <input
                      className={`${inputClass} w-20`}
                      value={selectedItem.period}
                      onChange={(e) => patchSelected({ period: e.target.value })}
                      placeholder="Period"
                    />
                    <input
                      className={inputClass}
                      value={selectedItem.clock}
                      onChange={(e) => patchSelected({ clock: e.target.value })}
                      placeholder="Clock"
                    />
                  </div>
                </>
              )}
              {selectedItem.kind === 'comment' && (
                <>
                  <input
                    className={inputClass}
                    value={selectedItem.author}
                    onChange={(e) => patchSelected({ author: e.target.value })}
                    placeholder="Author"
                  />
                  <input
                    className={inputClass}
                    value={selectedItem.text}
                    onChange={(e) => patchSelected({ text: e.target.value })}
                    placeholder="Comment text"
                  />
                  <div className="flex gap-2">
                    <input
                      className={`${inputClass} flex-1`}
                      value={selectedItem.platform}
                      onChange={(e) => patchSelected({ platform: e.target.value })}
                      placeholder="Platform"
                    />
                    <input
                      type="number"
                      className={`${inputClass} w-24`}
                      value={selectedItem.durationSeconds}
                      min={1}
                      onChange={(e) =>
                        patchSelected({ durationSeconds: Math.max(1, +e.target.value) })
                      }
                      title="Seconds on screen"
                    />
                  </div>
                </>
              )}
              {selectedItem.kind === 'image' && (
                <>
                  <input
                    className={inputClass}
                    value={selectedItem.imageUrl}
                    onChange={(e) => patchSelected({ imageUrl: e.target.value })}
                    placeholder="PNG / WebP image URL (transparency kept)"
                  />
                  <label className={`${btnSm} cursor-pointer text-brand-400 self-start`}>
                    <Plus size={14} /> Upload PNG
                    <input
                      type="file"
                      accept="image/*"
                      className="hidden"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (!file) return;
                        patchSelected({ imageUrl: URL.createObjectURL(file), name: file.name });
                      }}
                    />
                  </label>
                  <div className="flex gap-2 items-center">
                    <label className="text-xs text-gray-400">Scale</label>
                    <input
                      type="number"
                      className={`${inputClass} w-24`}
                      value={selectedItem.scale}
                      min={0.05}
                      max={2}
                      step={0.05}
                      onChange={(e) =>
                        patchSelected({ scale: Math.min(2, Math.max(0.05, +e.target.value)) })
                      }
                    />
                  </div>
                </>
              )}
              {selectedItem.kind === 'stinger' && (
                <>
                  <input
                    className={inputClass}
                    value={selectedItem.text}
                    onChange={(e) => patchSelected({ text: e.target.value })}
                    placeholder="Stinger text"
                  />
                  <div className="flex gap-2">
                    <input
                      type="number"
                      className={`${inputClass} flex-1`}
                      value={selectedItem.durationMs}
                      min={200}
                      step={100}
                      onChange={(e) =>
                        patchSelected({ durationMs: Math.max(200, +e.target.value) })
                      }
                      title="Sweep duration (ms)"
                    />
                    <select
                      className={`${inputClass} flex-1`}
                      value={selectedItem.direction}
                      onChange={(e) => patchSelected({ direction: e.target.value })}
                    >
                      <option value="left">Sweep →</option>
                      <option value="right">Sweep ←</option>
                    </select>
                  </div>
                  <button
                    onClick={() => {
                      if (!engine || !onEngineChange) return;
                      onEngineChange(triggerStinger(engine, selectedItem.id));
                    }}
                    className="w-full py-2 rounded-lg font-bold text-sm bg-amber-600 hover:bg-amber-500 text-white flex items-center justify-center gap-2"
                  >
                    <Zap size={14} /> Fire Stinger
                  </button>
                </>
              )}
              {selectedItem.kind === 'chroma-key' && (
                <>
                  <input
                    className={inputClass}
                    value={selectedItem.sourceUrl}
                    onChange={(e) => patchSelected({ sourceUrl: e.target.value })}
                    placeholder="Video / image URL"
                  />
                  <div className="flex gap-2">
                    <select
                      className={`${inputClass} flex-1`}
                      value={selectedItem.sourceKind}
                      onChange={(e) => patchSelected({ sourceKind: e.target.value })}
                    >
                      <option value="video">Video source</option>
                      <option value="image">Image source</option>
                    </select>
                    <label className="flex items-center gap-2 text-xs text-gray-400">
                      Key
                      <input
                        type="color"
                        value={selectedItem.keyColor}
                        onChange={(e) => patchSelected({ keyColor: e.target.value })}
                        className="w-8 h-6 rounded border-0 cursor-pointer"
                      />
                    </label>
                  </div>
                  <div className="flex gap-2 items-center">
                    <label className="text-xs text-gray-400">Similarity</label>
                    <input
                      type="range"
                      min={0}
                      max={1}
                      step={0.01}
                      value={selectedItem.similarity}
                      onChange={(e) => patchSelected({ similarity: +e.target.value })}
                      className="flex-1"
                    />
                    <span className="text-xs text-gray-300 w-8 text-right">
                      {selectedItem.similarity.toFixed(2)}
                    </span>
                  </div>
                  <div className="flex gap-2 items-center">
                    <label className="text-xs text-gray-400">Smoothness</label>
                    <input
                      type="range"
                      min={0}
                      max={0.5}
                      step={0.01}
                      value={selectedItem.smoothness}
                      onChange={(e) => patchSelected({ smoothness: +e.target.value })}
                      className="flex-1"
                    />
                    <span className="text-xs text-gray-300 w-8 text-right">
                      {selectedItem.smoothness.toFixed(2)}
                    </span>
                  </div>
                  <div className="flex gap-2 items-center">
                    <label className="text-xs text-gray-400">Width (px)</label>
                    <input
                      type="number"
                      className={`${inputClass} w-24`}
                      value={selectedItem.width}
                      min={50}
                      onChange={(e) => patchSelected({ width: Math.max(50, +e.target.value) })}
                    />
                  </div>
                </>
              )}
            </div>
          )}
        </div>
      )}

      {/* Branding kits (Phase 3, item 12) */}
      {engine && activeSection === 'kits' && (
        <div className="space-y-3">
          <span className="text-xs font-bold text-gray-400 uppercase">Branding Kits</span>
          <p className="text-xs text-gray-500">
            Applying a kit re-skins every graphic item at once — colours and font.
          </p>
          {allKits(engine.kits).map((kit) => (
            <div key={kit.id} className="flex items-center gap-2 bg-dark-800 p-2 rounded-lg">
              <span
                className="w-6 h-6 rounded shrink-0 border border-gray-600"
                style={{ background: `linear-gradient(135deg, ${kit.primaryColor} 50%, ${kit.accentColor} 50%)` }}
                title={`${kit.primaryColor} / ${kit.accentColor}`}
              />
              <span className="text-xs text-white flex-1 truncate">
                {kit.name}
                {kit.builtin ? '' : ' · custom'}
                {engine.activeKitId === kit.id ? ' · active' : ''}
              </span>
              <button
                onClick={() => {
                  if (onEngineChange) onEngineChange(applyKitById(engine, kit.id));
                }}
                className="px-2 py-1 rounded-md bg-brand-600 hover:bg-brand-500 text-white text-xs font-bold"
              >
                Apply
              </button>
              {!kit.builtin && (
                <button
                  onClick={() => {
                    if (onEngineChange) onEngineChange(removeCustomKit(engine, kit.id));
                  }}
                  className={`${btnSm} text-red-400`}
                  title="Delete custom kit"
                >
                  <Trash2 size={12} />
                </button>
              )}
            </div>
          ))}
          <div className="bg-dark-800 p-3 rounded-lg space-y-2">
            <span className="text-xs font-bold text-gray-400 uppercase">Save current look as kit</span>
            <input
              className={inputClass}
              value={newKitName}
              onChange={(e) => setNewKitName(e.target.value)}
              placeholder="Kit name, e.g. Election Night"
            />
            <button
              onClick={() => {
                if (!onEngineChange || !newKitName.trim()) return;
                const first = engine.items[0];
                const kit: BrandingKit = {
                  id: newGraphicId(),
                  name: newKitName.trim(),
                  builtin: false,
                  primaryColor: first?.primaryColor ?? '#1e293b',
                  accentColor: first?.accentColor ?? '#f97316',
                  fontFamily: first?.fontFamily ?? 'sans',
                  lowerThirdBg: first?.primaryColor ?? '#1e293b',
                  tickerBg: first?.primaryColor ?? '#1e293b',
                  bannerBg: first?.primaryColor ?? '#7f1d1d',
                };
                onEngineChange(saveCustomKit(engine, kit));
                setNewKitName('');
              }}
              className="w-full py-2 rounded-lg font-bold text-sm bg-brand-600 hover:bg-brand-500 text-white"
            >
              Save Kit
            </button>
          </div>
        </div>
      )}
    </div>
  );
};

export default GraphicsOverlay;
