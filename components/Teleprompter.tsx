/**
 * Teleprompter — scrolling script with adjustable speed and remote
 * controls (ChatScream Assembly Bible Phase 3, item 14: professional
 * production tools).
 *
 * - Scrolling is a linear function of time and speed (see
 *   services/teleprompter.ts), so pause/resume never jumps.
 * - Speed is adjustable from 5–240 px/s with presets.
 * - Remote control: any tab/device on the same browser profile can drive
 *   this prompter by posting a command to the `chatscream-teleprompter`
 *   BroadcastChannel, and the remote director posts the same commands
 *   (ProToolsPanel bridges director → channel).
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Play, Pause, RotateCcw, FlipHorizontal2, FileText } from 'lucide-react';
import {
  TELEPROMPTER_CHANNEL,
  TELEPROMPTER_SPEEDS,
  clampTeleprompterSpeed,
  parseTeleprompterMessage,
  parseTeleprompterScript,
  scrollOffsetAt,
  scrollProgress,
  type TeleprompterCommand,
} from '../services/teleprompter';

const DEFAULT_SCRIPT = `Welcome back to the show.
Today we are talking about the stories that matter.
Take your time. Breathe. The audience is with you.
When you are ready, move to the next segment.`;

interface TeleprompterProps {
  initialScript?: string;
  /** Called for every local or remote command that was applied. */
  onCommand?: (command: TeleprompterCommand) => void;
}

const Teleprompter: React.FC<TeleprompterProps> = ({ initialScript, onCommand }) => {
  const [script, setScript] = useState(initialScript ?? DEFAULT_SCRIPT);
  const [editing, setEditing] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(30);
  const [fontSize, setFontSize] = useState(32);
  const [mirrored, setMirrored] = useState(false);
  const [offset, setOffset] = useState(0);

  const lines = parseTeleprompterScript(script);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const offsetRef = useRef(0);
  const startedAtRef = useRef(0);
  const startOffsetRef = useRef(0);
  const rafRef = useRef(0);
  const playingRef = useRef(false);
  const speedRef = useRef(speed);
  speedRef.current = speed;
  const mirroredRef = useRef(mirrored);
  mirroredRef.current = mirrored;

  const maxOffset = Math.max(
    0,
    (contentRef.current?.scrollHeight ?? 0) - (viewportRef.current?.clientHeight ?? 0),
  );

  const applyOffset = useCallback((next: number) => {
    offsetRef.current = Math.max(0, next);
    setOffset(offsetRef.current);
    if (contentRef.current) {
      const mirror = mirroredRef.current ? ' scaleX(-1)' : '';
      contentRef.current.style.transform = `translateY(${-offsetRef.current}px)${mirror}`;
    }
  }, []);

  const startLoop = useCallback(() => {
    cancelAnimationFrame(rafRef.current);
    startedAtRef.current = performance.now();
    startOffsetRef.current = offsetRef.current;
    const tick = (now: number) => {
      if (!playingRef.current) return;
      const next = scrollOffsetAt(now - startedAtRef.current, speedRef.current, startOffsetRef.current);
      applyOffset(next);
      rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);
  }, [applyOffset]);

  const play = useCallback(() => {
    playingRef.current = true;
    setPlaying(true);
    startLoop();
  }, [startLoop]);

  const pause = useCallback(() => {
    playingRef.current = false;
    setPlaying(false);
    cancelAnimationFrame(rafRef.current);
  }, []);

  const applyCommand = useCallback(
    (cmd: TeleprompterCommand) => {
      switch (cmd.type) {
        case 'play':
          play();
          break;
        case 'pause':
          pause();
          break;
        case 'set-speed':
          setSpeed(clampTeleprompterSpeed(cmd.speed));
          break;
        case 'jump':
          pause();
          applyOffset(cmd.offset);
          break;
        case 'reset':
          pause();
          applyOffset(0);
          break;
        case 'set-script':
          pause();
          applyOffset(0);
          setScript(cmd.text);
          break;
      }
      onCommand?.(cmd);
    },
    [play, pause, applyOffset, onCommand],
  );

  // Remote control via BroadcastChannel.
  useEffect(() => {
    if (typeof BroadcastChannel === 'undefined') return;
    const channel = new BroadcastChannel(TELEPROMPTER_CHANNEL);
    channel.onmessage = (event) => {
      const cmd = parseTeleprompterMessage(String(event.data));
      if (cmd) applyCommand(cmd);
    };
    return () => channel.close();
  }, [applyCommand]);

  useEffect(() => () => cancelAnimationFrame(rafRef.current), []);

  // Re-apply the scroll transform when the mirror toggle changes.
  useEffect(() => {
    applyOffset(offsetRef.current);
  }, [mirrored, applyOffset]);

  const progress = scrollProgress(offset, maxOffset);

  return (
    <div className="bg-gray-900 border border-gray-700 rounded-xl p-4 space-y-3">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <FileText size={16} className="text-brand-400" />
          <h3 className="text-sm font-bold text-white">Teleprompter</h3>
          {playing && <span className="text-[10px] font-bold text-green-400 uppercase">Scrolling</span>}
        </div>
        <div className="flex items-center gap-1">
          <button
            onClick={() => setEditing((e) => !e)}
            className="px-2 py-1 text-xs rounded bg-gray-800 text-gray-300 hover:bg-gray-700"
          >
            {editing ? 'Done editing' : 'Edit script'}
          </button>
          <button
            onClick={() => setMirrored((m) => !m)}
            title="Mirror for a teleprompter rig (beam-splitter glass)"
            className={`p-1.5 rounded ${mirrored ? 'bg-brand-500 text-white' : 'bg-gray-800 text-gray-400'}`}
          >
            <FlipHorizontal2 size={14} />
          </button>
          <button
            onClick={() => applyCommand({ type: 'reset' })}
            title="Back to the top"
            className="p-1.5 rounded bg-gray-800 text-gray-400 hover:text-white"
          >
            <RotateCcw size={14} />
          </button>
          <button
            onClick={() => (playing ? pause() : play())}
            className={`flex items-center gap-1 px-3 py-1.5 rounded-lg text-sm font-bold ${
              playing ? 'bg-yellow-600 hover:bg-yellow-500 text-white' : 'bg-green-600 hover:bg-green-500 text-white'
            }`}
          >
            {playing ? <Pause size={14} /> : <Play size={14} />}
            {playing ? 'Pause' : 'Start'}
          </button>
        </div>
      </div>

      {editing ? (
        <textarea
          value={script}
          onChange={(e) => setScript(e.target.value)}
          rows={6}
          className="w-full bg-black border border-gray-700 rounded-lg p-3 text-sm text-gray-200 font-mono"
          placeholder="One cue per line…"
        />
      ) : (
        <div
          ref={viewportRef}
          className="relative bg-black rounded-lg overflow-hidden border border-gray-800"
          style={{ height: 220 }}
        >
          <div
            ref={contentRef}
            className="px-6 py-4 will-change-transform"
          >
            {lines.map((line, i) => (
              <p
                key={i}
                className="text-white font-medium leading-relaxed text-center"
                style={{ fontSize, lineHeight: 1.6 }}
              >
                {line}
              </p>
            ))}
            {lines.length === 0 && (
              <p className="text-gray-500 text-center text-sm">No script — click Edit script to add cues.</p>
            )}
          </div>
        </div>
      )}

      <div className="h-1.5 bg-gray-800 rounded-full overflow-hidden">
        <div className="h-full bg-brand-500 transition-none" style={{ width: `${progress * 100}%` }} />
      </div>

      <div className="flex flex-wrap items-center gap-3 text-xs text-gray-300">
        <label className="flex items-center gap-2">
          Speed
          <input
            type="range"
            min={5}
            max={240}
            value={speed}
            onChange={(e) => setSpeed(clampTeleprompterSpeed(Number(e.target.value)))}
            className="w-32"
          />
          <span className="font-mono text-white">{speed} px/s</span>
        </label>
        <div className="flex gap-1">
          {TELEPROMPTER_SPEEDS.map((preset) => (
            <button
              key={preset.id}
              onClick={() => setSpeed(preset.pxPerSecond)}
              className={`px-2 py-1 rounded ${speed === preset.pxPerSecond ? 'bg-brand-500 text-white' : 'bg-gray-800 text-gray-400'}`}
            >
              {preset.label}
            </button>
          ))}
        </div>
        <label className="flex items-center gap-2">
          Text
          <input
            type="range"
            min={18}
            max={64}
            value={fontSize}
            onChange={(e) => setFontSize(Number(e.target.value))}
            className="w-20"
          />
          <span className="font-mono text-white">{fontSize}px</span>
        </label>
        <span className="text-gray-500">
          Remote: post to BroadcastChannel “{TELEPROMPTER_CHANNEL}” or drive it from the remote director.
        </span>
      </div>
    </div>
  );
};

export default Teleprompter;
