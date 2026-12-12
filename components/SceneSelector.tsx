import { FC, ReactNode, useEffect, useRef, useState } from 'react';
import { Scene } from '../types';
import {
  ChevronDown,
  ChevronUp,
  Copy,
  Ellipsis,
  Layers,
  Pencil,
  Plus,
  RotateCcw,
  Trash2,
} from 'lucide-react';
import SceneThumbnail from './SceneThumbnail';

interface SceneSelectorProps {
  scenes: Scene[];
  activeSceneId: string | null;
  onSceneSelect: (scene: Scene | null) => void;
  cameraStream: MediaStream | null;
  screenStream: MediaStream | null;
  onAddScene: () => void;
  onDuplicateScene: (id: string) => void;
  onRenameScene: (id: string, name: string) => void;
  onDeleteScene: (id: string) => void;
  onMoveScene: (id: string, direction: -1 | 1) => void;
  onResetScenes: () => void;
}

const IconBtn: FC<{
  label: string;
  onClick: () => void;
  disabled?: boolean;
  danger?: boolean;
  children: ReactNode;
}> = ({ label, onClick, disabled, danger, children }) => (
  <button
    type="button"
    title={label}
    aria-label={label}
    disabled={disabled}
    onClick={(e) => {
      e.stopPropagation();
      onClick();
    }}
    className={`p-1.5 rounded transition-colors disabled:opacity-30 disabled:cursor-not-allowed ${
      danger
        ? 'text-gray-500 hover:text-red-400 hover:bg-red-900/30'
        : 'text-gray-500 hover:text-white hover:bg-gray-700'
    }`}
  >
    {children}
  </button>
);

const SceneSelector: FC<SceneSelectorProps> = ({
  scenes,
  activeSceneId,
  onSceneSelect,
  cameraStream,
  screenStream,
  onAddScene,
  onDuplicateScene,
  onRenameScene,
  onDeleteScene,
  onMoveScene,
  onResetScenes,
}) => {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (editingId) inputRef.current?.select();
  }, [editingId]);

  const beginRename = (scene: Scene) => {
    setEditingId(scene.id);
    setDraft(scene.name);
  };

  const commitRename = () => {
    if (editingId) onRenameScene(editingId, draft);
    setEditingId(null);
  };

  const [menuId, setMenuId] = useState<string | null>(null);

  return (
    <section aria-label="Scenes" className="flex min-w-0 flex-col gap-3">
      <header className="flex items-center justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold text-white">Scenes</h2>
          <p className="text-xs text-gray-400">Choose what viewers see.</p>
        </div>
        <button type="button" onClick={onAddScene} className="flex items-center gap-1 rounded-md border border-gray-700 px-2 py-1.5 text-xs text-gray-200 hover:bg-gray-800">
          <Plus size={14} /> Add
        </button>
      </header>

      <ul className="grid list-none gap-2 p-0 sm:grid-cols-2 lg:grid-cols-1">
        {scenes.map((scene, i) => {
          const selected = scene.id === activeSceneId;
          return (
            <li key={scene.id} className={`rounded-lg border ${selected ? 'border-sky-500/70 bg-sky-950/30' : 'border-gray-800 bg-dark-900'}`}>
              <div className="flex items-center gap-1 p-1.5">
                {editingId === scene.id ? (
                  <input
                    ref={inputRef}
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
                    onBlur={commitRename}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') commitRename();
                      if (e.key === 'Escape') setEditingId(null);
                    }}
                    aria-label={`Rename ${scene.name}`}
                    className="min-w-0 flex-1 rounded border border-sky-500 bg-dark-900 p-2 text-sm text-white"
                  />
                ) : (
                  <button
                    type="button"
                    aria-pressed={selected}
                    onClick={() => onSceneSelect(scene)}
                    className="flex min-w-0 flex-1 items-center gap-2 rounded p-1 text-left hover:bg-white/5"
                  >
                    <div className="w-12 shrink-0 overflow-hidden rounded border border-gray-700">
                      <SceneThumbnail scene={scene} cameraStream={cameraStream} screenStream={screenStream} fps={4} className="block" />
                    </div>
                    <span className="min-w-0">
                      <span className="block break-words text-sm font-medium text-gray-100" title={scene.name}>{scene.name}</span>
                      {selected && <span className="block text-xs text-sky-300">Active</span>}
                    </span>
                  </button>
                )}
                <button
                  type="button"
                  aria-label={`Options for ${scene.name}`}
                  aria-expanded={menuId === scene.id}
                  onClick={() => setMenuId(menuId === scene.id ? null : scene.id)}
                  className="shrink-0 rounded p-1.5 text-gray-400 hover:bg-gray-800 hover:text-white"
                >
                  <Ellipsis size={16} />
                </button>
              </div>
              {menuId === scene.id && (
                <div className="flex flex-wrap justify-end gap-1 border-t border-gray-800 px-1.5 py-1">
                  <IconBtn label={`Move ${scene.name} up`} onClick={() => onMoveScene(scene.id, -1)} disabled={i === 0}>
                    <ChevronUp size={15} />
                  </IconBtn>
                  <IconBtn label={`Move ${scene.name} down`} onClick={() => onMoveScene(scene.id, 1)} disabled={i === scenes.length - 1}>
                    <ChevronDown size={15} />
                  </IconBtn>
                  <IconBtn label={`Rename ${scene.name}`} onClick={() => { beginRename(scene); setMenuId(null); }}>
                    <Pencil size={14} />
                  </IconBtn>
                  <IconBtn label={`Duplicate ${scene.name}`} onClick={() => { onDuplicateScene(scene.id); setMenuId(null); }}>
                    <Copy size={14} />
                  </IconBtn>
                  <IconBtn label={`Delete ${scene.name}`} danger onClick={() => { onDeleteScene(scene.id); setMenuId(null); }}>
                    <Trash2 size={14} />
                  </IconBtn>
                </div>
              )}
            </li>
          );
        })}
      </ul>

      <div className="flex flex-wrap items-center justify-between gap-1">
        <button type="button" onClick={() => onSceneSelect(null)} aria-pressed={!activeSceneId} className={`flex items-center gap-1.5 rounded px-1 py-1.5 text-xs ${!activeSceneId ? 'text-sky-300' : 'text-gray-400 hover:text-white'}`}>
          <Layers size={14} /> Manual layout
        </button>
        <IconBtn label="Restore default scenes" onClick={() => {
          if (window.confirm('Replace your scene library with the default scenes?')) {
            onResetScenes();
            setMenuId(null);
          }
        }}>
          <RotateCcw size={14} />
        </IconBtn>
      </div>
    </section>
  );
};

export default SceneSelector;
