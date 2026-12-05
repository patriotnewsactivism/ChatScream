/**
 * DirectorShortcutBar — configurable shortcuts for Director Mode.
 *
 * Four scene slots the director binds to scenes (see
 * services/directorShortcuts.ts), plus the fixed action buttons: Take,
 * Mic, Clip, Mark. Tapping a bound slot follows the surface tap mode —
 * preview-first selects the scene into Preview, direct-take cuts it live.
 *
 * Editing is explicit: the pencil toggles edit mode, where each slot gets
 * a scene picker and a clear button. The bar never edits itself by
 * accident mid-show.
 *
 * Lock policy: scene slots and Take are blocked while the production lock
 * is on (they change what is on air). Mic, Clip and Mark stay live — the
 * mic is a safety control, and Clip/Mark never touch the program output.
 */
import React from 'react';
import { Bookmark, Mic, MicOff, Pencil, Scissors, X, Zap } from 'lucide-react';
import { Scene } from '../types';
import type { DirectorTapMode } from '../hooks/useDirectorMode';
import {
  DirectorShortcut,
  describeShortcut,
  isShortcutAssigned,
} from '../services/directorShortcuts';

interface DirectorShortcutBarProps {
  shortcuts: DirectorShortcut[];
  scenes: Scene[];
  previewSceneId: string | null;
  programSceneId: string | null;
  locked: boolean;
  tapMode: DirectorTapMode;
  editing: boolean;
  isMicMuted: boolean;
  onToggleEditing: () => void;
  onAssignSlot: (slotId: string, scene: Scene) => void;
  onClearSlot: (slotId: string) => void;
  onTapSlot: (shortcut: DirectorShortcut) => void;
  onTake: () => void;
  onToggleMic: () => void;
  onSaveClip: () => void;
  onAddMarker: () => void;
  onLockedTap: () => void;
}

const actionBtn =
  'flex flex-col items-center justify-center gap-1 min-h-[56px] rounded-xl border font-bold transition-all active:scale-95 touch-manipulation';

const DirectorShortcutBar: React.FC<DirectorShortcutBarProps> = ({
  shortcuts,
  scenes,
  previewSceneId,
  programSceneId,
  locked,
  tapMode,
  editing,
  isMicMuted,
  onToggleEditing,
  onAssignSlot,
  onClearSlot,
  onTapSlot,
  onTake,
  onToggleMic,
  onSaveClip,
  onAddMarker,
  onLockedTap,
}) => {
  const handleSlotTap = (shortcut: DirectorShortcut) => {
    if (!isShortcutAssigned(shortcut)) return;
    if (locked) {
      onLockedTap();
      return;
    }
    onTapSlot(shortcut);
  };

  const handleTake = () => {
    if (locked) {
      onLockedTap();
      return;
    }
    onTake();
  };

  return (
    <section aria-label="Shortcuts" data-testid="director-shortcut-bar">
      <div className="flex items-center justify-between px-1 mb-2">
        <h2 className="text-[10px] font-bold text-gray-500 uppercase tracking-widest">
          Shortcuts
        </h2>
        <button
          type="button"
          onClick={onToggleEditing}
          aria-pressed={editing}
          aria-label={editing ? 'Done editing shortcuts' : 'Edit shortcuts'}
          className={`flex items-center gap-1 px-2 py-1 rounded-lg text-[10px] font-bold uppercase tracking-wide border transition-colors ${
            editing
              ? 'bg-brand-500 border-brand-400 text-white'
              : 'bg-dark-900 border-gray-700 text-gray-400'
          }`}
        >
          <Pencil size={12} /> {editing ? 'Done' : 'Edit'}
        </button>
      </div>

      {/* Scene slots */}
      <div className="grid grid-cols-4 gap-2 mb-2">
        {shortcuts.map((shortcut) => {
          const assigned = isShortcutAssigned(shortcut);
          const isProgram = assigned && programSceneId === shortcut.sceneId;
          const isPreview = assigned && previewSceneId === shortcut.sceneId;
          if (editing) {
            return (
              <div
                key={shortcut.id}
                className="flex flex-col gap-1 rounded-xl border border-gray-700 bg-dark-900 p-1.5"
                data-testid={`director-slot-edit-${shortcut.id}`}
              >
                <span className="text-[9px] font-bold uppercase tracking-wider text-gray-500 text-center">
                  {describeShortcut(shortcut)}
                </span>
                <select
                  value={shortcut.sceneId ?? ''}
                  onChange={(e) => {
                    const scene = scenes.find((s) => s.id === e.target.value);
                    if (scene) onAssignSlot(shortcut.id, scene);
                  }}
                  aria-label={`Assign scene to ${shortcut.id}`}
                  className="w-full min-w-0 bg-dark-800 border border-gray-700 rounded-lg px-1 py-1.5 text-[11px] text-white focus:outline-none focus:border-brand-500"
                >
                  <option value="">— Empty —</option>
                  {scenes.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
                {assigned && (
                  <button
                    type="button"
                    onClick={() => onClearSlot(shortcut.id)}
                    aria-label={`Clear ${describeShortcut(shortcut)}`}
                    className="flex items-center justify-center gap-1 py-1 rounded-lg text-[10px] font-bold text-red-400 hover:bg-red-900/30"
                  >
                    <X size={12} /> Clear
                  </button>
                )}
              </div>
            );
          }
          return (
            <button
              key={shortcut.id}
              type="button"
              data-slot-id={shortcut.id}
              disabled={!assigned}
              onClick={() => handleSlotTap(shortcut)}
              aria-label={
                assigned
                  ? `Shortcut: ${describeShortcut(shortcut)}`
                  : `Empty shortcut slot ${shortcut.id.replace('slot-', '')}`
              }
              className={`${actionBtn} px-1 ${
                isProgram
                  ? 'bg-red-600/20 border-red-500 text-red-300'
                  : isPreview
                    ? 'bg-green-600/20 border-green-500 text-green-300'
                    : assigned
                      ? 'bg-dark-900 border-gray-600 text-gray-200'
                      : 'bg-dark-900 border-gray-800 text-gray-600'
              } disabled:opacity-40`}
            >
              <span className="text-xs font-black uppercase tracking-tight truncate max-w-full px-1">
                {assigned ? describeShortcut(shortcut) : `Slot ${shortcut.id.replace('slot-', '')}`}
              </span>
              <span className="text-[9px] font-medium text-gray-500">
                {isProgram ? 'On air' : isPreview ? 'Preview' : assigned ? (tapMode === 'direct-take' ? 'Tap to take' : 'Tap to preview') : 'Empty'}
              </span>
            </button>
          );
        })}
      </div>

      {/* Fixed actions */}
      <div className="grid grid-cols-4 gap-2">
        <button
          type="button"
          onClick={handleTake}
          aria-label="Take preview live"
          className={`${actionBtn} bg-red-600 border-red-500 text-white`}
        >
          <Zap size={20} />
          <span className="text-[10px]">TAKE</span>
        </button>
        <button
          type="button"
          onClick={onToggleMic}
          aria-label={isMicMuted ? 'Unmute microphone' : 'Mute microphone'}
          aria-pressed={isMicMuted}
          className={`${actionBtn} ${
            isMicMuted
              ? 'bg-red-600/20 border-red-500 text-red-400'
              : 'bg-dark-900 border-gray-700 text-gray-300'
          }`}
        >
          {isMicMuted ? <MicOff size={20} /> : <Mic size={20} />}
          <span className="text-[10px]">{isMicMuted ? 'Unmute' : 'Mute'}</span>
        </button>
        <button
          type="button"
          onClick={onSaveClip}
          aria-label="Save last 30 seconds clip"
          className={`${actionBtn} bg-dark-900 border-gray-700 text-gray-300`}
        >
          <Scissors size={20} />
          <span className="text-[10px]">Clip</span>
        </button>
        <button
          type="button"
          onClick={onAddMarker}
          aria-label="Add evidence marker"
          className={`${actionBtn} bg-dark-900 border-gray-700 text-gray-300`}
        >
          <Bookmark size={20} />
          <span className="text-[10px]">Mark</span>
        </button>
      </div>
    </section>
  );
};

export default DirectorShortcutBar;
