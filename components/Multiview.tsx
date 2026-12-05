/**
 * Multiview — the switcher wall: program, preview and one tile per live
 * source (ChatScream Assembly Bible Phase 3, item 14: professional
 * production tools).
 *
 * Each tile shows its live feed with a tally border (red = program,
 * green = preview). Clicking a source tile cues it on preview; the
 * program/preview pair itself comes from the compositor output streams.
 */
import React, { useEffect, useRef } from 'react';
import { LayoutGrid } from 'lucide-react';
import type { MultiviewTile } from '../services/multiview';
import { multiviewGridColumns } from '../services/multiview';
import type { TallyState } from '../services/tally';
import { TALLY_COLORS } from '../services/tally';
import TallyLight from './TallyLight';

const TileVideo: React.FC<{ stream: MediaStream | null; label: string }> = ({ stream, label }) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    if (stream && video.srcObject !== stream) {
      video.srcObject = stream;
      void video.play().catch(() => undefined);
    } else if (!stream) {
      video.srcObject = null;
    }
  }, [stream]);
  return (
    <video
      ref={videoRef}
      muted
      autoPlay
      playsInline
      aria-label={label}
      className="w-full h-full object-cover bg-black"
    />
  );
};

interface MultiviewProps {
  tiles: MultiviewTile[];
  tally: Record<string, TallyState>;
  /** Cue a source on preview (source tiles only; bus tiles ignore it). */
  onSelectSource?: (tileId: string) => void;
}

const Multiview: React.FC<MultiviewProps> = ({ tiles, tally, onSelectSource }) => {
  const columns = multiviewGridColumns(tiles.length);
  return (
    <div className="bg-gray-900 border border-gray-700 rounded-xl p-4 space-y-3">
      <div className="flex items-center gap-2">
        <LayoutGrid size={16} className="text-brand-400" />
        <h3 className="text-sm font-bold text-white">Multiview</h3>
        <span className="text-xs text-gray-500">
          {tiles.length} feeds — click a source to cue it on preview
        </span>
      </div>
      <div
        className="grid gap-2"
        style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}
      >
        {tiles.map((tile) => {
          const state = tally[tile.id] ?? 'off';
          const border = TALLY_COLORS[state].border;
          const clickable = !tile.isBus && !!onSelectSource;
          return (
            <button
              key={tile.id}
              type="button"
              disabled={!clickable}
              onClick={() => onSelectSource?.(tile.id)}
              className={`relative rounded-lg overflow-hidden bg-black text-left border-2 transition-transform ${
                clickable ? 'hover:scale-[1.01] cursor-pointer' : 'cursor-default'
              }`}
              style={{ borderColor: border === 'transparent' ? '#374151' : border, aspectRatio: '16/9' }}
              title={tile.label}
            >
              <TileVideo stream={tile.stream} label={tile.label} />
              {!tile.stream && (
                <span className="absolute inset-0 flex items-center justify-center text-[10px] font-bold text-gray-500 uppercase tracking-wider">
                  No signal
                </span>
              )}
              <span className="absolute top-0 left-0 flex items-center gap-1.5 bg-black/70 px-2 py-1 rounded-br-md">
                <TallyLight state={state} showLabel />
                <span className="text-[10px] font-bold text-white uppercase tracking-wider">
                  {tile.label}
                </span>
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
};

export default Multiview;
