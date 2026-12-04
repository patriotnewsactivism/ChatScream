/**
 * DirectorSceneGrid — the big-thumb scene wall of Director Mode.
 *
 * Each tile is a live SceneThumbnail (the same miniature the desktop
 * SceneSelector uses, repainted at 4 fps so a wall of them stays cheap)
 * with a red PROGRAM badge on the on-air scene and a green PREVIEW badge
 * on the scene the next TAKE will push live.
 *
 * Tap behaviour, by tap mode:
 * - `preview-first` (default, safe): tap a scene to preview it; tap the
 *   preview tile again to take it live. The TAKE button in ProgramPreview
 *   does the same thing.
 * - `direct-take` (one-touch transitions): a single tap cuts the scene
 *   live immediately. For a phone in a director's hand, not a desk.
 *
 * A "Manual Layout" tile (null scene) leads the grid, matching the desktop
 * selector: taking it clears the active scene and returns to manual layout.
 *
 * While the production lock is on, every tap is swallowed and reported
 * through `onLockedTap` so the surface can show the unlock hint — the grid
 * itself never unlocks anything.
 */
import React from 'react';
import { Layers } from 'lucide-react';
import { Scene } from '../types';
import SceneThumbnail from './SceneThumbnail';
import type { DirectorTapMode } from '../hooks/useDirectorMode';

export const DIRECTOR_MANUAL_SCENE_ID = '__manual__';

interface DirectorSceneGridProps {
  scenes: Scene[];
  programSceneId: string | null;
  previewSceneId: string | null;
  locked: boolean;
  tapMode: DirectorTapMode;
  cameraStream: MediaStream | null;
  screenStream: MediaStream | null;
  /** Preview a scene (null = manual layout). Never takes live by itself. */
  onPreviewScene: (scene: Scene | null) => void;
  /** Cut a scene live immediately (null = manual layout). */
  onTakeScene: (scene: Scene | null) => void;
  /** Called instead of any action when a tap lands while locked. */
  onLockedTap: () => void;
  isLandscape?: boolean;
}

const badgeClass =
  'absolute top-2 left-2 px-2 py-0.5 rounded text-[10px] font-black uppercase tracking-wider text-white';

const DirectorSceneGrid: React.FC<DirectorSceneGridProps> = ({
  scenes,
  programSceneId,
  previewSceneId,
  locked,
  tapMode,
  cameraStream,
  screenStream,
  onPreviewScene,
  onTakeScene,
  onLockedTap,
  isLandscape = false,
}) => {
  const handleTap = (scene: Scene | null, isPreview: boolean) => {
    if (locked) {
      onLockedTap();
      return;
    }
    if (tapMode === 'direct-take' || isPreview) {
      onTakeScene(scene);
      return;
    }
    onPreviewScene(scene);
  };

  const tileClass = (isProgram: boolean, isPreview: boolean) => {
    const base =
      'relative w-full rounded-xl border-2 overflow-hidden text-left transition-all active:scale-[0.98] touch-manipulation';
    if (isProgram) return `${base} border-red-500 bg-red-950/30`;
    if (isPreview) return `${base} border-green-500 bg-green-950/30`;
    return `${base} border-gray-700 bg-dark-800`;
  };

  return (
    <section aria-label="Scenes" data-testid="director-scene-grid">
      <h2 className="text-[10px] font-bold text-gray-500 uppercase tracking-widest px-1 mb-2">
        Scenes — {tapMode === 'direct-take' ? 'tap to take live' : 'tap to preview, tap again to take'}
      </h2>
      <div className={`grid gap-3 ${isLandscape ? 'grid-cols-3' : 'grid-cols-2'}`}>
        {/* Manual layout tile — no scene, compositor runs the raw layout. */}
        <button
          type="button"
          data-scene-id={DIRECTOR_MANUAL_SCENE_ID}
          aria-pressed={programSceneId === null}
          aria-label="Manual layout"
          onClick={() => handleTap(null, previewSceneId === null)}
          className={tileClass(programSceneId === null, previewSceneId === null)}
        >
          <div className="aspect-video bg-dark-900 flex items-center justify-center">
            <Layers size={28} className="text-gray-500" />
          </div>
          {programSceneId === null && <span className={`${badgeClass} bg-red-600`}>Program</span>}
          {previewSceneId === null && programSceneId !== null && (
            <span className={`${badgeClass} bg-green-600`}>Preview</span>
          )}
          <div className="px-2 py-2">
            <span className="block truncate text-xs font-bold uppercase tracking-tight text-gray-200">
              Manual Layout
            </span>
            <span className="block text-[10px] text-gray-500">
              {previewSceneId === null && programSceneId !== null
                ? 'Preview — tap again to take'
                : 'Raw layout, no scene'}
            </span>
          </div>
        </button>

        {scenes.map((scene) => {
          const isProgram = programSceneId === scene.id;
          const isPreview = previewSceneId === scene.id;
          return (
            <button
              key={scene.id}
              type="button"
              data-scene-id={scene.id}
              aria-pressed={isProgram}
              aria-label={scene.name}
              onClick={() => handleTap(scene, isPreview)}
              className={tileClass(isProgram, isPreview)}
            >
              <div className="relative">
                <SceneThumbnail scene={scene} cameraStream={cameraStream} screenStream={screenStream} fps={4} />
                {isProgram && <span className={`${badgeClass} bg-red-600`}>● Program</span>}
                {!isProgram && isPreview && (
                  <span className={`${badgeClass} bg-green-600`}>Preview</span>
                )}
              </div>
              <div className="px-2 py-2">
                <span
                  className={`block truncate text-xs font-bold uppercase tracking-tight ${
                    isProgram ? 'text-red-300' : isPreview ? 'text-green-300' : 'text-gray-200'
                  }`}
                >
                  {scene.name}
                </span>
                <span className="block text-[10px] text-gray-500">
                  {isProgram
                    ? 'On air'
                    : isPreview
                      ? 'Preview — tap again to take'
                      : tapMode === 'direct-take'
                        ? 'Tap to take live'
                        : 'Tap to preview'}
                </span>
              </div>
            </button>
          );
        })}
      </div>

      {scenes.length === 0 && (
        <p className="text-xs text-gray-500 italic px-1 py-3 text-center">
          No scenes yet — add one in the studio to direct them from here.
        </p>
      )}
    </section>
  );
};

export default DirectorSceneGrid;
