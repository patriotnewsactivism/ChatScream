/**
 * DirectorMode — the dedicated mobile control surface (Assembly Bible
 * item 6). This is NOT the desktop studio shrunk down: it is a separate
 * switcher-first layout built for a phone in a director's hand.
 *
 * - Monitors: ProgramPreview in switcher form — green PREVIEW monitor,
 *   red PROGRAM monitor, CUT/MIX take between them. The preview scene is
 *   controlled from here (the grid and shortcut slots drive it), not from
 *   the program state.
 * - Scene wall: large live thumbnails with red program / green preview
 *   badges and one-touch transitions (see DirectorSceneGrid).
 * - Shortcuts: four bindable scene slots + Take / Mic / Clip / Mark
 *   (see DirectorShortcutBar).
 * - Persistent audio: the Phase 1 pipeline meters (mic / music / video /
 *   screen / master) stay pinned at the foot of the screen.
 * - Production lock: while locked, scene switches and TAKE are blocked;
 *   the lock releases only after holding the lock button for
 *   DIRECTOR_UNLOCK_HOLD_MS. Mic, Clip and Mark stay live under lock —
 *   the mic is a safety control and the other two never touch program.
 * - Fullscreen monitoring: the monitor block can go fullscreen; on
 *   Android (Capacitor) entering the surface also hides the status bar.
 * - Portrait and landscape: the layout adapts from
 *   useDirectorMode's orientation (2-column grid portrait, 3-column +
 *   side-by-side monitors landscape).
 *
 * The surface owns no engines: scene switching goes through the Phase 1
 * useScenes authority via onTake, audio comes from useAudioPipeline, and
 * the program stream is the same persistent compositor stream — a
 * director switch can never interrupt the broadcast.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Blend, Clapperboard, Lock, Maximize, Minimize, Unlock, X, Zap } from 'lucide-react';
import { BrandingSettings, LayoutMode, Scene } from '../types';
import { ScreamAlert } from '../services/chatScreamer';
import type { GraphicsState } from './GraphicsOverlay';
import type { GraphicsEngineState } from '../services/graphics/types';
import type { AudioLevels } from '../hooks/useAudioPipeline';
import {
  DIRECTOR_UNLOCK_HOLD_MS,
  UseDirectorModeResult,
} from '../hooks/useDirectorMode';
import {
  DirectorShortcut,
  assignShortcutScene,
  clearShortcutSlot,
  loadDirectorShortcuts,
  saveDirectorShortcuts,
} from '../services/directorShortcuts';
import { enterDirectorNative, exitDirectorNative } from '../services/directorNative';
import ProgramPreview from './ProgramPreview';
import type { AvatarVideoInput, CanvasRef, GuestVideoInput } from './CanvasCompositor';
import DirectorSceneGrid from './DirectorSceneGrid';
import DirectorShortcutBar from './DirectorShortcutBar';
import DirectorAudioMeters from './DirectorAudioMeters';

export interface DirectorModeProps {
  scenes: Scene[];
  activeScene: Scene | null;
  programLayout: LayoutMode;
  cameraStream: MediaStream | null;
  screenStream: MediaStream | null;
  avatarStreams?: AvatarVideoInput[];
  guestStreams?: GuestVideoInput[];
  activeMediaUrl: string | null;
  activeVideoUrl: string | null;
  backgroundUrl: string | null;
  videoVolume: number;
  branding: BrandingSettings;
  showWatermark: boolean;
  activeScream: ScreamAlert | null;
  nowPlaying?: string | null;
  graphics?: GraphicsState | null;
  /** Editable graphics engine state (Phase 3, item 12). */
  engineGraphics?: GraphicsEngineState | null;
  mirrorCamera?: boolean;
  /**
   * The studio's one persistent program canvas ref. This MUST be App's
   * canvasRef, not a fresh ref: broadcast, recording and the audio
   * pipeline all read the program stream from it, and a second canvas
   * would leave the broadcast with no stream.
   */
  programCanvasRef: React.RefObject<CanvasRef | null>;
  /** External ref for the preview canvas (Phase 3, item 14 multiview). */
  previewCanvasRef?: React.RefObject<CanvasRef | null>;
  /** Green-screen key for the live camera (Phase 3, item 14). */
  chromaKey?: import('../services/compositor/chromaKey').ChromaKeySettings | null;
  /** Live caption text burned into both feeds (Phase 3, item 14). */
  caption?: string | null;
  /** Graphics settings for the live caption. */
  captionGraphics?: import('../services/captionGraphics').CaptionGraphicsSettings | null;
  onTake: (layout: LayoutMode, scene: Scene | null) => void;
  levels: AudioLevels;
  isMicMuted: boolean;
  onToggleMic: () => void;
  isStreaming: boolean;
  streamDuration: number;
  onSaveClip: () => void;
  onAddMarker: () => void;
  onExit: () => void;
  director: UseDirectorModeResult;
}

const formatDuration = (totalSeconds: number): string => {
  const s = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const mm = h > 0 ? String(m).padStart(2, '0') : String(m);
  const ss = String(sec).padStart(2, '0');
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
};

const DirectorMode: React.FC<DirectorModeProps> = ({
  scenes,
  activeScene,
  programLayout,
  cameraStream,
  screenStream,
  avatarStreams,
  guestStreams,
  activeMediaUrl,
  activeVideoUrl,
  backgroundUrl,
  videoVolume,
  branding,
  showWatermark,
  activeScream,
  nowPlaying,
  graphics,
  engineGraphics,
  mirrorCamera = false,
  programCanvasRef,
  previewCanvasRef,
  chromaKey = null,
  caption = null,
  captionGraphics = null,
  onTake,
  levels,
  isMicMuted,
  onToggleMic,
  isStreaming,
  streamDuration,
  onSaveClip,
  onAddMarker,
  onExit,
  director,
}) => {
  const [shortcuts, setShortcuts] = useState<DirectorShortcut[]>(loadDirectorShortcuts);
  const [editingShortcuts, setEditingShortcuts] = useState(false);
  const [lockHint, setLockHint] = useState<string | null>(null);
  const [holdingUnlock, setHoldingUnlock] = useState(false);
  const [monitorFullscreen, setMonitorFullscreen] = useState(false);
  const monitorRef = useRef<HTMLDivElement | null>(null);
  const unlockTimerRef = useRef<number | null>(null);
  const hintTimerRef = useRef<number | null>(null);

  const showLockHint = useCallback(() => {
    setLockHint('Production lock is on — hold the lock button to unlock.');
    if (hintTimerRef.current !== null) window.clearTimeout(hintTimerRef.current);
    hintTimerRef.current = window.setTimeout(() => setLockHint(null), 3500);
  }, []);

  useEffect(
    () => () => {
      if (unlockTimerRef.current !== null) window.clearTimeout(unlockTimerRef.current);
      if (hintTimerRef.current !== null) window.clearTimeout(hintTimerRef.current);
    },
    [],
  );

  // Persist shortcut bindings whenever they change.
  useEffect(() => {
    saveDirectorShortcuts(shortcuts);
  }, [shortcuts]);

  // Native immersion: hide the Android status bar while directing.
  useEffect(() => {
    void enterDirectorNative();
    return () => {
      void exitDirectorNative();
    };
  }, []);

  // Track fullscreen state on the monitor block.
  useEffect(() => {
    const onChange = () => setMonitorFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onChange);
    return () => document.removeEventListener('fullscreenchange', onChange);
  }, []);

  // The preview scene is the director's next take. A stale id (scene
  // deleted in the studio) falls back to mirroring program — never a
  // dangling preview.
  const previewScene =
    scenes.find((s) => s.id === director.previewSceneId) ?? activeScene;

  const handlePreviewScene = useCallback(
    (scene: Scene | null) => {
      if (director.locked) {
        showLockHint();
        return;
      }
      director.setPreviewSceneId(scene ? scene.id : null);
    },
    [director, showLockHint],
  );

  const handleTakeScene = useCallback(
    (scene: Scene | null) => {
      if (director.locked) {
        showLockHint();
        return;
      }
      director.setPreviewSceneId(scene ? scene.id : null);
      onTake(programLayout, scene);
    },
    [director, onTake, programLayout, showLockHint],
  );

  const handleTakePreview = useCallback(() => {
    if (director.locked) {
      showLockHint();
      return;
    }
    onTake(programLayout, previewScene);
  }, [director, onTake, programLayout, previewScene, showLockHint]);

  const handleSlotTap = useCallback(
    (shortcut: DirectorShortcut) => {
      const scene = scenes.find((s) => s.id === shortcut.sceneId);
      if (!scene) return;
      if (director.tapMode === 'direct-take') handleTakeScene(scene);
      else handlePreviewScene(scene);
    },
    [scenes, director.tapMode, handlePreviewScene, handleTakeScene],
  );

  const handleAssignSlot = useCallback((slotId: string, scene: Scene) => {
    setShortcuts((prev) => assignShortcutScene(prev, slotId, scene));
  }, []);

  const handleClearSlot = useCallback((slotId: string) => {
    setShortcuts((prev) => clearShortcutSlot(prev, slotId));
  }, []);

  const toggleMonitorFullscreen = useCallback(() => {
    const el = monitorRef.current;
    if (document.fullscreenElement) {
      void document.exitFullscreen?.().catch(() => {});
      return;
    }
    if (el && el.requestFullscreen) {
      void el.requestFullscreen().catch(() => {});
    }
  }, []);

  const startUnlockHold = useCallback(() => {
    if (!director.locked) return;
    setHoldingUnlock(true);
    unlockTimerRef.current = window.setTimeout(() => {
      director.unlock();
      setHoldingUnlock(false);
      setLockHint(null);
    }, DIRECTOR_UNLOCK_HOLD_MS);
  }, [director]);

  const cancelUnlockHold = useCallback(() => {
    if (unlockTimerRef.current !== null) {
      window.clearTimeout(unlockTimerRef.current);
      unlockTimerRef.current = null;
    }
    setHoldingUnlock(false);
  }, []);

  const handleLockButton = useCallback(() => {
    // Locking is instant; unlocking needs the hold (see startUnlockHold).
    if (!director.locked) director.lock();
  }, [director]);

  return (
    <div
      className="flex flex-col flex-1 min-h-0 bg-dark-950 text-white overflow-hidden"
      data-testid="director-mode"
    >
      {/* ── header ── */}
      <header className="flex items-center justify-between gap-2 px-3 py-2 bg-dark-900 border-b border-gray-800 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <span className="flex items-center gap-1.5 px-2 py-1 rounded-lg bg-brand-500/20 border border-brand-500/50 text-brand-400 text-xs font-black uppercase tracking-wide shrink-0">
            <Clapperboard size={14} /> Director
          </span>
          {isStreaming && (
            <span className="flex items-center gap-1.5 px-2 py-1 rounded-full bg-red-600/20 border border-red-500/40 text-red-300 text-[11px] font-bold shrink-0">
              <span className="w-2 h-2 rounded-full bg-red-500 animate-pulse" />
              LIVE {formatDuration(streamDuration)}
            </span>
          )}
          {director.locked && (
            <span className="hidden sm:flex items-center gap-1 px-2 py-1 rounded-full bg-amber-600/20 border border-amber-500/40 text-amber-300 text-[11px] font-bold shrink-0">
              <Lock size={11} /> Locked
            </span>
          )}
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={toggleMonitorFullscreen}
            aria-label={monitorFullscreen ? 'Exit fullscreen monitor' : 'Fullscreen monitor'}
            aria-pressed={monitorFullscreen}
            className={`p-2 rounded-lg border transition-colors ${
              monitorFullscreen
                ? 'bg-brand-500 border-brand-400 text-white'
                : 'bg-dark-800 border-gray-700 text-gray-300'
            }`}
          >
            {monitorFullscreen ? <Minimize size={16} /> : <Maximize size={16} />}
          </button>
          <button
            type="button"
            onClick={handleLockButton}
            onPointerDown={startUnlockHold}
            onPointerUp={cancelUnlockHold}
            onPointerLeave={cancelUnlockHold}
            aria-label={
              director.locked
                ? 'Production lock on — hold to unlock'
                : 'Production lock off — tap to lock'
            }
            aria-pressed={director.locked}
            className={`p-2 rounded-lg border transition-colors touch-manipulation ${
              director.locked
                ? holdingUnlock
                  ? 'bg-amber-500 border-amber-400 text-white'
                  : 'bg-amber-600/20 border-amber-500 text-amber-300'
                : 'bg-dark-800 border-gray-700 text-gray-300'
            }`}
          >
            {director.locked ? <Lock size={16} /> : <Unlock size={16} />}
          </button>
          <button
            type="button"
            onClick={onExit}
            aria-label="Exit Director Mode"
            className="p-2 rounded-lg border bg-dark-800 border-gray-700 text-gray-300"
          >
            <X size={16} />
          </button>
        </div>
      </header>

      {lockHint && (
        <div
          role="status"
          className="px-3 py-2 bg-amber-600/20 border-b border-amber-500/40 text-amber-200 text-xs font-bold text-center shrink-0"
        >
          {lockHint}
        </div>
      )}
      {director.locked && holdingUnlock && (
        <div role="status" className="px-3 py-1 bg-amber-600/10 text-amber-300 text-[11px] font-bold text-center shrink-0">
          Hold to unlock…
        </div>
      )}

      {/* ── scrollable surface ── */}
      <div className="flex-1 overflow-y-auto min-h-0 px-3 py-3 space-y-4">
        {/* Monitors */}
        <div ref={monitorRef} className="bg-black rounded-xl p-1">
          <ProgramPreview
            programLayout={programLayout}
            programScene={activeScene}
            cameraStream={cameraStream}
            screenStream={screenStream}
            avatarStreams={avatarStreams}
            guestStreams={guestStreams}
            activeMediaUrl={activeMediaUrl}
            activeVideoUrl={activeVideoUrl}
            backgroundUrl={backgroundUrl}
            videoVolume={videoVolume}
            branding={branding}
            showWatermark={showWatermark}
            activeScream={activeScream}
            nowPlaying={nowPlaying}
            onTake={onTake}
            programCanvasRef={programCanvasRef}
            previewCanvasRef={previewCanvasRef}
            compact={!director.isLandscape}
            graphics={graphics}
            engineGraphics={engineGraphics}
            mirrorCamera={mirrorCamera}
            chromaKey={chromaKey}
            caption={caption}
            captionGraphics={captionGraphics}
            controlledPreviewScene={previewScene}
            controlledTransition={director.transition}
            onTransitionChange={director.setTransition}
          />
        </div>

        {/* Transition + tap-mode controls */}
        <div className="flex items-center justify-between gap-2">
          <div className="flex rounded-lg overflow-hidden border border-gray-700" role="group" aria-label="Transition type">
            <button
              type="button"
              onClick={() => director.setTransition('cut')}
              aria-pressed={director.transition === 'cut'}
              className={`flex items-center gap-1 px-3 py-2 text-xs font-bold ${
                director.transition === 'cut' ? 'bg-brand-500 text-white' : 'bg-dark-900 text-gray-400'
              }`}
            >
              <Zap size={13} /> CUT
            </button>
            <button
              type="button"
              onClick={() => director.setTransition('mix')}
              aria-pressed={director.transition === 'mix'}
              className={`flex items-center gap-1 px-3 py-2 text-xs font-bold ${
                director.transition === 'mix' ? 'bg-brand-500 text-white' : 'bg-dark-900 text-gray-400'
              }`}
            >
              <Blend size={13} /> MIX
            </button>
          </div>
          <button
            type="button"
            onClick={() =>
              director.setTapMode(director.tapMode === 'direct-take' ? 'preview-first' : 'direct-take')
            }
            aria-pressed={director.tapMode === 'direct-take'}
            className={`px-3 py-2 rounded-lg border text-xs font-bold transition-colors ${
              director.tapMode === 'direct-take'
                ? 'bg-red-600/20 border-red-500 text-red-300'
                : 'bg-dark-900 border-gray-700 text-gray-300'
            }`}
            title="Direct-take: one tap cuts a scene live. Preview-first: tap previews, tap again takes."
          >
            {director.tapMode === 'direct-take' ? 'One-touch: ON' : 'One-touch: OFF'}
          </button>
        </div>

        {/* Scene wall */}
        <DirectorSceneGrid
          scenes={scenes}
          programSceneId={activeScene?.id ?? null}
          previewSceneId={previewScene?.id ?? null}
          locked={director.locked}
          tapMode={director.tapMode}
          cameraStream={cameraStream}
          screenStream={screenStream}
          onPreviewScene={handlePreviewScene}
          onTakeScene={handleTakeScene}
          onLockedTap={showLockHint}
          isLandscape={director.isLandscape}
        />

        {/* Shortcuts */}
        <DirectorShortcutBar
          shortcuts={shortcuts}
          scenes={scenes}
          previewSceneId={previewScene?.id ?? null}
          programSceneId={activeScene?.id ?? null}
          locked={director.locked}
          tapMode={director.tapMode}
          editing={editingShortcuts}
          isMicMuted={isMicMuted}
          onToggleEditing={() => setEditingShortcuts((v) => !v)}
          onAssignSlot={handleAssignSlot}
          onClearSlot={handleClearSlot}
          onTapSlot={handleSlotTap}
          onTake={handleTakePreview}
          onToggleMic={onToggleMic}
          onSaveClip={onSaveClip}
          onAddMarker={onAddMarker}
          onLockedTap={showLockHint}
        />
      </div>

      {/* ── persistent audio footer ── */}
      <footer className="shrink-0 px-3 py-2 bg-dark-900 border-t border-gray-800">
        <DirectorAudioMeters levels={levels} micMuted={isMicMuted} />
      </footer>
    </div>
  );
};

export default DirectorMode;
