/**
 * GreenScreenPanel — green-screen (chroma key) controls
 * (ChatScream Assembly Bible Phase 3, item 14: professional production
 * tools).
 *
 * Edits the studio-wide camera key (services/compositor/chromaKey.ts).
 * The compositor keys on the GPU (WebGL chroma shader) and falls back to
 * per-pixel keying on Canvas 2D when WebGL is unavailable.
 */
import React from 'react';
import { Palette } from 'lucide-react';
import {
  DEFAULT_CHROMA_KEY,
  type ChromaKeySettings,
} from '../services/compositor/chromaKey';

const KEY_COLORS = [
  { hex: '#00ff00', label: 'Green' },
  { hex: '#0000ff', label: 'Blue' },
  { hex: '#00b140', label: 'Dark green' },
];

interface GreenScreenPanelProps {
  settings: ChromaKeySettings;
  onChange: (settings: ChromaKeySettings) => void;
  /** True when the compositor is running on the GPU (WebGL) path. */
  gpuActive?: boolean;
}

const GreenScreenPanel: React.FC<GreenScreenPanelProps> = ({
  settings,
  onChange,
  gpuActive,
}) => {
  const set = (patch: Partial<ChromaKeySettings>) => onChange({ ...settings, ...patch });
  return (
    <div className="bg-gray-900 border border-gray-700 rounded-xl p-4 space-y-3">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Palette size={16} className="text-brand-400" />
          <h3 className="text-sm font-bold text-white">Green Screen</h3>
        </div>
        <label className="flex items-center gap-2 text-xs text-gray-300">
          <input
            type="checkbox"
            checked={settings.enabled}
            onChange={(e) => set({ enabled: e.target.checked })}
            className="accent-brand-500"
          />
          Key camera
        </label>
      </div>

      <p className="text-xs text-gray-500">
        {gpuActive === undefined
          ? 'Keys the live camera on the GPU when WebGL is available, Canvas 2D otherwise.'
          : gpuActive
            ? 'GPU chroma-key shader active (WebGL).'
            : 'WebGL unavailable — using the Canvas 2D pixel fallback.'}
      </p>

      <div className={`space-y-3 ${settings.enabled ? '' : 'opacity-40 pointer-events-none'}`}>
        <div className="flex items-center gap-2 text-xs text-gray-300">
          Key color
          <span className="flex gap-1">
            {KEY_COLORS.map((c) => (
              <button
                key={c.hex}
                onClick={() => set({ keyColor: c.hex })}
                title={c.label}
                className={`w-7 h-7 rounded border-2 ${
                  settings.keyColor.toLowerCase() === c.hex ? 'border-white' : 'border-gray-600'
                }`}
                style={{ backgroundColor: c.hex }}
              />
            ))}
          </span>
          <input
            type="color"
            value={settings.keyColor}
            onChange={(e) => set({ keyColor: e.target.value })}
            className="w-8 h-8 bg-transparent cursor-pointer"
            title="Custom key color"
          />
          <span className="font-mono text-white">{settings.keyColor}</span>
        </div>

        <label className="flex items-center gap-2 text-xs text-gray-300">
          Similarity
          <input
            type="range"
            min={0}
            max={1}
            step={0.01}
            value={settings.similarity}
            onChange={(e) => set({ similarity: Number(e.target.value) })}
            className="w-32"
          />
          <span className="font-mono text-white">{settings.similarity.toFixed(2)}</span>
        </label>
        <label className="flex items-center gap-2 text-xs text-gray-300">
          Smoothness
          <input
            type="range"
            min={0}
            max={0.5}
            step={0.01}
            value={settings.smoothness}
            onChange={(e) => set({ smoothness: Number(e.target.value) })}
            className="w-32"
          />
          <span className="font-mono text-white">{settings.smoothness.toFixed(2)}</span>
        </label>
        <label className="flex items-center gap-2 text-xs text-gray-300">
          Spill removal
          <input
            type="range"
            min={0}
            max={1}
            step={0.01}
            value={settings.spill}
            onChange={(e) => set({ spill: Number(e.target.value) })}
            className="w-32"
          />
          <span className="font-mono text-white">{settings.spill.toFixed(2)}</span>
        </label>

        <button
          onClick={() => onChange({ ...DEFAULT_CHROMA_KEY, enabled: true })}
          className="px-2 py-1 text-xs rounded bg-gray-800 text-gray-300 hover:bg-gray-700"
        >
          Reset to defaults
        </button>
      </div>
    </div>
  );
};

export default GreenScreenPanel;
