/**
 * SoundboardPanel — preloaded sound effects routed through the master
 * mixer (ChatScream Assembly Bible Phase 3, item 14: professional
 * production tools).
 *
 * Effects are synthesized (no audio files) and play into the soundboard's
 * own stream, which this panel attaches to the AudioMixerEngine as the
 * `soundboard` channel — so effects ride the compressor, limiter and
 * program stream like every other source.
 */
import React, { useEffect, useRef, useState } from 'react';
import { Volume2, Music } from 'lucide-react';
import { Soundboard, SOUNDBOARD_CHANNEL_ID } from '../services/soundboard';

interface SoundboardPanelProps {
  attachStream: (id: string, stream: MediaStream, kind: 'sfx' | 'guest', name?: string) => boolean;
  detachChannel: (id: string) => void;
}

const SoundboardPanel: React.FC<SoundboardPanelProps> = ({ attachStream, detachChannel }) => {
  const boardRef = useRef<Soundboard | null>(null);
  const attachedRef = useRef(false);
  const [connected, setConnected] = useState(false);
  const [volume, setVolume] = useState(0.9);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const getBoard = () => {
    if (!boardRef.current) boardRef.current = new Soundboard({ masterVolume: volume });
    return boardRef.current;
  };

  const ensureConnected = (): boolean => {
    if (attachedRef.current) return true;
    try {
      const board = getBoard();
      const stream = board.initialize();
      if (!attachStream(SOUNDBOARD_CHANNEL_ID, stream, 'sfx', 'Soundboard')) {
        setError('Mixer not ready yet — start your audio first.');
        return false;
      }
      attachedRef.current = true;
      setConnected(true);
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Soundboard unavailable in this browser.');
      return false;
    }
  };

  useEffect(
    () => () => {
      if (attachedRef.current) {
        detachChannel(SOUNDBOARD_CHANNEL_ID);
        attachedRef.current = false;
      }
      boardRef.current?.dispose();
      boardRef.current = null;
    },
    [detachChannel],
  );

  const play = (id: string) => {
    if (!ensureConnected()) return;
    const board = getBoard();
    if (board.play(id)) {
      setActiveId(id);
      setTimeout(() => setActiveId((current) => (current === id ? null : current)), 800);
    }
  };

  const board = getBoard();
  const effects = board.listEffects();

  return (
    <div className="bg-gray-900 border border-gray-700 rounded-xl p-4 space-y-3">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Music size={16} className="text-brand-400" />
          <h3 className="text-sm font-bold text-white">Soundboard</h3>
        </div>
        <span
          className={`text-xs font-bold px-2 py-1 rounded-full ${
            connected ? 'bg-green-500/20 text-green-400' : 'bg-gray-800 text-gray-400'
          }`}
        >
          {connected ? 'Routed to master mixer' : 'Not connected'}
        </span>
      </div>

      {error && <p className="text-xs text-red-400">{error}</p>}

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
        {effects.map((effect) => (
          <button
            key={effect.id}
            onClick={() => play(effect.id)}
            title={effect.description}
            className={`px-3 py-3 rounded-lg text-sm font-bold transition-all active:scale-95 ${
              activeId === effect.id
                ? 'bg-brand-500 text-white'
                : 'bg-gray-800 text-gray-200 hover:bg-gray-700'
            }`}
          >
            {effect.name}
            <span className="block text-[10px] font-normal text-gray-400">
              {(effect.durationMs / 1000).toFixed(1)}s
            </span>
          </button>
        ))}
      </div>

      <div className="flex items-center gap-2 text-xs text-gray-300">
        <Volume2 size={14} />
        <label className="flex items-center gap-2">
          Board volume
          <input
            type="range"
            min={0}
            max={1}
            step={0.05}
            value={volume}
            onChange={(e) => {
              const next = Number(e.target.value);
              setVolume(next);
              getBoard().setMasterVolume(next);
            }}
            className="w-32"
          />
          <span className="font-mono text-white">{Math.round(volume * 100)}%</span>
        </label>
        <button
          onClick={() => board.stop()}
          className="px-2 py-1 rounded bg-gray-800 text-gray-300 hover:bg-gray-700"
        >
          Stop all
        </button>
      </div>
    </div>
  );
};

export default SoundboardPanel;
