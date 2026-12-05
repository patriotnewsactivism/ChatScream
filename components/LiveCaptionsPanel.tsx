/**
 * LiveCaptionsPanel — live transcription with configurable graphics
 * (ChatScream Assembly Bible Phase 3, item 14: professional production
 * tools).
 *
 * Speech recognition comes from hooks/useAutoCaption.ts (owned by the
 * studio in App.tsx); this panel owns how the live caption looks on the
 * program feed — position, size, colors, line count — and previews it
 * exactly as the compositor burns it in (services/captionGraphics.ts,
 * services/compositor/render2d.ts).
 */
import React from 'react';
import { Captions, Mic } from 'lucide-react';
import {
  CAPTION_POSITIONS,
  captionLineStyle,
  captionOverlayStyle,
  formatCaptionText,
  normalizeCaptionGraphics,
  wrapCaptionLines,
  type CaptionGraphicsSettings,
} from '../services/captionGraphics';

interface LiveCaptionsPanelProps {
  caption: string;
  captionsOn: boolean;
  captionsSupported: boolean;
  onToggleCaptions: () => void;
  settings: CaptionGraphicsSettings;
  onSettingsChange: (settings: CaptionGraphicsSettings) => void;
}

const LiveCaptionsPanel: React.FC<LiveCaptionsPanelProps> = ({
  caption,
  captionsOn,
  captionsSupported,
  onToggleCaptions,
  settings,
  onSettingsChange,
}) => {
  const set = (patch: Partial<CaptionGraphicsSettings>) =>
    onSettingsChange(normalizeCaptionGraphics({ ...settings, ...patch }));

  const previewText = formatCaptionText(caption || 'Live captions will appear here…', settings);
  const lines = wrapCaptionLines(previewText, settings.maxCharsPerLine, settings.maxLines);

  return (
    <div className="bg-gray-900 border border-gray-700 rounded-xl p-4 space-y-3">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Captions size={16} className="text-brand-400" />
          <h3 className="text-sm font-bold text-white">Live Captions</h3>
        </div>
        <button
          onClick={onToggleCaptions}
          disabled={!captionsSupported}
          className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-sm font-bold ${
            captionsOn ? 'bg-green-600 hover:bg-green-500 text-white' : 'bg-gray-700 hover:bg-gray-600 text-white'
          } disabled:bg-gray-800 disabled:text-gray-500`}
        >
          <Mic size={14} /> {captionsOn ? 'Captions on' : captionsSupported ? 'Start captions' : 'Not supported'}
        </button>
      </div>

      {!captionsSupported && (
        <p className="text-xs text-yellow-400">
          Speech recognition is not available in this browser — captions need Chrome or Android Chrome.
        </p>
      )}

      {/* Preview, rendered exactly as the program feed burns it in. */}
      <div className="relative bg-black rounded-lg overflow-hidden border border-gray-800" style={{ aspectRatio: '16/9' }}>
        <div className="absolute inset-0 bg-gradient-to-b from-gray-800 to-gray-900" />
        <div style={captionOverlayStyle(settings)}>
          {lines.map((line, i) => (
            <span key={i} style={captionLineStyle(settings)}>
              {line}
            </span>
          ))}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-3 text-xs text-gray-300">
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={settings.enabled}
            onChange={(e) => set({ enabled: e.target.checked })}
            className="accent-brand-500"
          />
          Burn into program feed
        </label>
        <span className="flex gap-1">
          {CAPTION_POSITIONS.map((pos) => (
            <button
              key={pos.id}
              onClick={() => set({ position: pos.id })}
              className={`px-2 py-1 rounded ${settings.position === pos.id ? 'bg-brand-500 text-white' : 'bg-gray-800 text-gray-400'}`}
            >
              {pos.label}
            </button>
          ))}
        </span>
        <label className="flex items-center gap-2">
          Size
          <input
            type="range"
            min={12}
            max={72}
            value={settings.fontSize}
            onChange={(e) => set({ fontSize: Number(e.target.value) })}
            className="w-24"
          />
          <span className="font-mono text-white">{settings.fontSize}px</span>
        </label>
        <label className="flex items-center gap-2">
          Lines
          <input
            type="range"
            min={1}
            max={4}
            value={settings.maxLines}
            onChange={(e) => set({ maxLines: Number(e.target.value) })}
            className="w-16"
          />
          <span className="font-mono text-white">{settings.maxLines}</span>
        </label>
      </div>

      <div className="flex flex-wrap items-center gap-3 text-xs text-gray-300">
        <label className="flex items-center gap-2">
          Text
          <input
            type="color"
            value={settings.textColor}
            onChange={(e) => set({ textColor: e.target.value })}
            className="w-8 h-8 bg-transparent cursor-pointer"
          />
        </label>
        <label className="flex items-center gap-2">
          Background
          <input
            type="color"
            value={settings.backgroundColor}
            onChange={(e) => set({ backgroundColor: e.target.value })}
            className="w-8 h-8 bg-transparent cursor-pointer"
          />
        </label>
        <label className="flex items-center gap-2">
          BG opacity
          <input
            type="range"
            min={0}
            max={1}
            step={0.05}
            value={settings.backgroundOpacity}
            onChange={(e) => set({ backgroundOpacity: Number(e.target.value) })}
            className="w-20"
          />
          <span className="font-mono text-white">{Math.round(settings.backgroundOpacity * 100)}%</span>
        </label>
        <label className="flex items-center gap-2">
          Speaker
          <input
            type="text"
            value={settings.speakerName}
            onChange={(e) => set({ speakerName: e.target.value })}
            placeholder="Name prefix (optional)"
            className="bg-gray-800 border border-gray-700 rounded px-2 py-1 text-white w-36"
          />
        </label>
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={settings.outline}
            onChange={(e) => set({ outline: e.target.checked })}
            className="accent-brand-500"
          />
          Text outline
        </label>
      </div>
    </div>
  );
};

export default LiveCaptionsPanel;
