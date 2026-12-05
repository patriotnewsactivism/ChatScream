/**
 * InstantReplayPanel — configurable rolling recording buffer
 * (ChatScream Assembly Bible Phase 3, item 14: professional production
 * tools).
 *
 * Wraps services/clipBuffer.ts: the buffer length is configurable
 * (15s–5min), the panel shows how much is buffered, and saving a clip
 * downloads the last N seconds as WebM.
 */
import React, { useEffect, useState } from 'react';
import { History, Download } from 'lucide-react';
import {
  DEFAULT_CLIP_BUFFER_SECONDS,
  MAX_CLIP_BUFFER_SECONDS,
  MIN_CLIP_BUFFER_SECONDS,
} from '../services/clipBuffer';

const BUFFER_OPTIONS = [15, 30, 60, 120, 300];

interface InstantReplayPanelProps {
  /** Current rolling-window length in seconds. */
  bufferSeconds: number;
  onBufferSecondsChange: (seconds: number) => void;
  /** Live read of how many seconds are buffered right now. */
  getBufferedSeconds: () => number;
  /** True when the buffer has at least a few seconds to save. */
  hasData: boolean;
  /** Save the last `seconds` as a WebM download. */
  onSaveClip: (seconds: number) => void;
  disabled?: boolean;
}

const InstantReplayPanel: React.FC<InstantReplayPanelProps> = ({
  bufferSeconds,
  onBufferSecondsChange,
  getBufferedSeconds,
  hasData,
  onSaveClip,
  disabled = false,
}) => {
  const [buffered, setBuffered] = useState(0);
  const [clipSeconds, setClipSeconds] = useState(15);
  const [savedAt, setSavedAt] = useState<number | null>(null);

  useEffect(() => {
    const id = setInterval(() => setBuffered(getBufferedSeconds()), 1000);
    setBuffered(getBufferedSeconds());
    return () => clearInterval(id);
  }, [getBufferedSeconds]);

  const save = () => {
    onSaveClip(Math.min(clipSeconds, bufferSeconds));
    setSavedAt(Date.now());
  };

  return (
    <div className="bg-gray-900 border border-gray-700 rounded-xl p-4 space-y-3">
      <div className="flex items-center gap-2">
        <History size={16} className="text-brand-400" />
        <h3 className="text-sm font-bold text-white">Instant Replay</h3>
        <span className="text-xs text-gray-500">
          {buffered.toFixed(0)}s / {bufferSeconds}s buffered
        </span>
      </div>

      <div className="h-1.5 bg-gray-800 rounded-full overflow-hidden">
        <div
          className="h-full bg-brand-500"
          style={{ width: `${Math.min(100, (buffered / bufferSeconds) * 100)}%` }}
        />
      </div>

      <div className="flex flex-wrap items-center gap-3 text-xs text-gray-300">
        <label className="flex items-center gap-2">
          Buffer
          <span className="flex gap-1">
            {BUFFER_OPTIONS.filter(
              (s) => s >= MIN_CLIP_BUFFER_SECONDS && s <= MAX_CLIP_BUFFER_SECONDS,
            ).map((s) => (
              <button
                key={s}
                onClick={() => onBufferSecondsChange(s)}
                disabled={disabled}
                className={`px-2 py-1 rounded ${
                  bufferSeconds === s ? 'bg-brand-500 text-white' : 'bg-gray-800 text-gray-400'
                }`}
              >
                {s >= 60 ? `${s / 60}m` : `${s}s`}
              </button>
            ))}
          </span>
        </label>
        <span className="text-gray-500">
          Changing the buffer restarts recording from now (default {DEFAULT_CLIP_BUFFER_SECONDS}s).
        </span>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <label className="flex items-center gap-2 text-xs text-gray-300">
          Save last
          <select
            value={clipSeconds}
            onChange={(e) => setClipSeconds(Number(e.target.value))}
            className="bg-gray-800 border border-gray-700 rounded px-2 py-1 text-white"
          >
            {[5, 10, 15, 30, 60].map((s) => (
              <option key={s} value={s}>
                {s}s
              </option>
            ))}
          </select>
        </label>
        <button
          onClick={save}
          disabled={disabled || !hasData}
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-red-600 hover:bg-red-500 disabled:bg-gray-700 disabled:text-gray-500 text-white text-sm font-bold"
        >
          <Download size={14} /> Save clip
        </button>
        {savedAt && (
          <span className="text-xs text-green-400">
            Saved {new Date(savedAt).toLocaleTimeString()}
          </span>
        )}
      </div>
    </div>
  );
};

export default InstantReplayPanel;
