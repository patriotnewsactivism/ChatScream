/**
 * RundownPanel — the director's rundown / playlist surface (Phase 3,
 * Assembly Bible item 11).
 *
 * Shows the loaded rundown as a cue sheet: current segment with its live
 * countdown and progress, the segments ahead, and transport controls
 * (start / pause / next / previous / stop) plus the emergency interrupt —
 * the red cutaway that freezes the rundown and can resume exactly where it
 * left off. Directors can also build the rundown here: add segments, pick
 * their scene and timing, reorder, and save repeatable playlists to the
 * library.
 *
 * Presentational: all state and actions come from hooks/useRundown.ts.
 */

import { useState } from 'react';
import {
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  Clock,
  ListVideo,
  Pause,
  Play,
  Plus,
  Repeat,
  SkipBack,
  SkipForward,
  Square,
  Trash2,
} from 'lucide-react';
import type { Scene } from '../types';
import type { RundownSegmentType } from '../services/rundown';
import {
  formatDuration,
  formatRemaining,
  segmentTypeLabel,
  type UseRundownResult,
} from '../hooks/useRundown';

interface RundownPanelProps {
  rundown: UseRundownResult;
  scenes: Scene[];
}

const SEGMENT_TYPES: RundownSegmentType[] = [
  'opening',
  'intro',
  'live',
  'package',
  'commercial',
  'interview',
  'closing',
  'custom',
];

const STATUS_LABEL: Record<string, string> = {
  idle: 'Ready',
  running: 'On air',
  paused: 'Paused',
  interrupted: 'INTERRUPTED',
  finished: 'Finished',
};

const STATUS_CLASS: Record<string, string> = {
  idle: 'bg-gray-700 text-gray-200',
  running: 'bg-red-600 text-white',
  paused: 'bg-yellow-600 text-white',
  interrupted: 'bg-red-700 text-white animate-pulse',
  finished: 'bg-green-700 text-white',
};

const controlBtn =
  'flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-sm font-medium transition-colors disabled:opacity-40 disabled:cursor-not-allowed';

const RundownPanel = ({ rundown, scenes }: RundownPanelProps) => {
  const { snapshot, status, problems } = rundown;
  const current = snapshot.currentSegment;
  const [showAdd, setShowAdd] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newType, setNewType] = useState<RundownSegmentType>('live');
  const [newDuration, setNewDuration] = useState('60');
  const [newAdvance, setNewAdvance] = useState<'auto' | 'manual'>('auto');
  const [newSceneId, setNewSceneId] = useState('');
  const [newScheduledStart, setNewScheduledStart] = useState('');

  const sceneName = (sceneId?: string) =>
    scenes.find((s) => s.id === sceneId)?.name ?? sceneId ?? '—';

  const progress =
    current && current.durationSeconds
      ? Math.min(
          100,
          (snapshot.elapsedMs / (current.durationSeconds * 1000)) * 100,
        )
      : null;

  const addSegment = () => {
    const title = newTitle.trim();
    if (!title) return;
    const duration = newAdvance === 'auto' ? Math.max(1, Number(newDuration) || 60) : null;
    rundown.addSegment({
      title,
      type: newType,
      durationSeconds: duration,
      advance: newAdvance,
      sceneId: newSceneId || undefined,
      scheduledStart: newScheduledStart
        ? new Date(newScheduledStart).toISOString()
        : undefined,
    });
    setNewTitle('');
    setNewScheduledStart('');
    setShowAdd(false);
  };

  return (
    <div className="bg-dark-800 rounded-xl p-4 space-y-3" data-testid="rundown-panel">
      <div className="flex items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 text-sm font-semibold text-white">
          <ListVideo size={16} className="text-brand-400" />
          Rundown
        </h3>
        <span
          className={`px-2 py-0.5 rounded-full text-xs font-semibold ${STATUS_CLASS[status] ?? STATUS_CLASS.idle}`}
        >
          {STATUS_LABEL[status] ?? status}
        </span>
      </div>

      {/* Library picker */}
      <div className="flex gap-2">
        <select
          aria-label="Rundown playlist"
          value={snapshot.rundown?.id ?? ''}
          onChange={(e) => rundown.loadRundown(e.target.value)}
          disabled={status === 'running' || status === 'paused' || status === 'interrupted'}
          className="flex-1 min-w-0 bg-dark-900 border border-gray-700 rounded-lg px-2 py-1.5 text-sm text-white disabled:opacity-50"
        >
          {rundown.rundowns.map((r) => (
            <option key={r.id} value={r.id}>
              {r.name}
            </option>
          ))}
        </select>
        <button
          type="button"
          onClick={() => rundown.loadDefaultRundown()}
          title="Add the spec example rundown (Evening News)"
          className="px-2 py-1.5 rounded-lg text-xs font-medium bg-dark-900 border border-gray-700 text-gray-300 hover:text-white"
        >
          + News template
        </button>
        <button
          type="button"
          onClick={() => rundown.createRundown()}
          title="New empty rundown"
          className="px-2 py-1.5 rounded-lg text-xs font-medium bg-dark-900 border border-gray-700 text-gray-300 hover:text-white"
        >
          + New
        </button>
      </div>

      {problems.length > 0 && (
        <div className="text-xs text-yellow-300 bg-yellow-900/40 border border-yellow-800 rounded-lg px-2 py-1.5">
          {problems.map((p) => (
            <div key={p}>{p}</div>
          ))}
        </div>
      )}

      {/* Current segment / countdown */}
      {current && (status === 'running' || status === 'paused' || status === 'interrupted') ? (
        <div className="bg-dark-900 rounded-lg p-3 space-y-2">
          <div className="flex items-baseline justify-between gap-2">
            <div className="min-w-0">
              <div className="text-[11px] uppercase tracking-wide text-gray-400">
                {status === 'interrupted'
                  ? `Interrupted — was: ${snapshot.interruptedFrom ? `segment ${snapshot.interruptedFrom.segmentIndex + 1}` : ''}`
                  : `Now — segment ${snapshot.currentIndex + 1} of ${snapshot.rundown?.segments.length ?? 0}`}
              </div>
              <div className="text-white font-semibold truncate">{current.title}</div>
              <div className="text-xs text-gray-400">
                {segmentTypeLabel(current.type)} · {sceneName(current.sceneId)} ·{' '}
                {current.advance === 'auto' ? 'Auto advance' : 'Manual — director advances'}
              </div>
            </div>
            <div className="text-right shrink-0">
              <div
                className="text-2xl font-mono font-bold text-white"
                data-testid="rundown-countdown"
              >
                {snapshot.waitingForSchedule
                  ? `starts in ${formatRemaining(snapshot.scheduledInMs)}`
                  : formatRemaining(snapshot.remainingMs)}
              </div>
              <div className="text-[11px] text-gray-400">
                {snapshot.waitingForSchedule
                  ? 'waiting for scheduled start'
                  : current.durationSeconds === null
                    ? 'untimed'
                    : `of ${formatDuration(current.durationSeconds)}`}
              </div>
            </div>
          </div>
          {progress !== null && (
            <div className="h-1.5 bg-gray-700 rounded-full overflow-hidden">
              <div
                className="h-full bg-brand-500 transition-[width] duration-200"
                style={{ width: `${progress}%` }}
              />
            </div>
          )}
          {snapshot.waitingForSchedule && (
            <button
              type="button"
              onClick={() => rundown.skipWait()}
              className="text-xs text-brand-400 hover:text-brand-300 font-medium"
            >
              Start now instead →
            </button>
          )}
        </div>
      ) : (
        <div className="text-xs text-gray-400 bg-dark-900 rounded-lg px-3 py-2">
          {status === 'finished'
            ? `Rundown finished${snapshot.loopsCompleted ? ` after ${snapshot.loopsCompleted + 1} play-through${snapshot.loopsCompleted + 1 > 1 ? 's' : ''}` : ''} — start again to replay it.`
            : `Planned runtime ${formatDuration(snapshot.totalPlannedSeconds)} across ${snapshot.rundown?.segments.length ?? 0} segments. Press Start to run it.`}
        </div>
      )}

      {/* Transport */}
      <div className="flex flex-wrap gap-2">
        {status === 'idle' || status === 'finished' ? (
          <button
            type="button"
            onClick={() => rundown.start()}
            disabled={problems.length > 0 || !snapshot.rundown?.segments.length}
            className={`${controlBtn} bg-brand-500 text-white hover:bg-brand-600`}
          >
            <Play size={14} /> Start
          </button>
        ) : (
          <>
            {status === 'running' ? (
              <button
                type="button"
                onClick={() => rundown.pause()}
                className={`${controlBtn} bg-yellow-600 text-white hover:bg-yellow-700`}
              >
                <Pause size={14} /> Pause
              </button>
            ) : status === 'paused' ? (
              <button
                type="button"
                onClick={() => rundown.resume()}
                className={`${controlBtn} bg-brand-500 text-white hover:bg-brand-600`}
              >
                <Play size={14} /> Resume
              </button>
            ) : null}
            <button
              type="button"
              onClick={() => rundown.previous()}
              disabled={snapshot.currentIndex <= 0}
              className={`${controlBtn} bg-dark-900 border border-gray-700 text-gray-200`}
            >
              <SkipBack size={14} /> Prev
            </button>
            <button
              type="button"
              onClick={() => rundown.next()}
              className={`${controlBtn} bg-dark-900 border border-gray-700 text-gray-200`}
            >
              <SkipForward size={14} /> Next
            </button>
            <button
              type="button"
              onClick={() => rundown.stop()}
              className={`${controlBtn} bg-dark-900 border border-gray-700 text-gray-200`}
            >
              <Square size={14} /> Stop
            </button>
          </>
        )}
        {status === 'interrupted' ? (
          <button
            type="button"
            onClick={() => rundown.resumeFromInterrupt()}
            className={`${controlBtn} bg-green-600 text-white hover:bg-green-700`}
          >
            <Play size={14} /> Resume show
          </button>
        ) : (
          (status === 'running' || status === 'paused') && (
            <button
              type="button"
              onClick={() => rundown.interrupt()}
              title="Cut away to the emergency scene immediately and freeze the rundown"
              className={`${controlBtn} bg-red-600 text-white hover:bg-red-700 ml-auto`}
            >
              <AlertTriangle size={14} /> Interrupt
            </button>
          )
        )}
      </div>

      {/* Repeat */}
      <label className="flex items-center gap-2 text-xs text-gray-300 cursor-pointer">
        <input
          type="checkbox"
          checked={snapshot.rundown?.repeat ?? false}
          onChange={(e) => rundown.setRepeat(e.target.checked, e.target.checked ? null : null)}
          disabled={status === 'running' || status === 'paused' || status === 'interrupted'}
          className="accent-brand-500"
        />
        <Repeat size={13} className="text-gray-400" />
        Repeat playlist when it ends
        {snapshot.loopsCompleted > 0 && (
          <span className="text-gray-400">· loop {snapshot.loopsCompleted + 1}</span>
        )}
      </label>

      {/* Cue sheet */}
      <ol className="space-y-1">
        {snapshot.rundown?.segments.map((seg, i) => {
          const isCurrent = i === snapshot.currentIndex && status !== 'idle' && status !== 'finished';
          const isPast = i < snapshot.currentIndex && status !== 'idle';
          return (
            <li
              key={seg.id}
              className={`flex items-center gap-2 px-2 py-1.5 rounded-lg text-sm ${
                isCurrent
                  ? 'bg-brand-500/20 border border-brand-500/50 text-white'
                  : isPast
                    ? 'text-gray-500'
                    : 'text-gray-200 hover:bg-dark-900'
              }`}
            >
              <button
                type="button"
                onClick={() => rundown.goTo(i)}
                disabled={status !== 'running' && status !== 'paused'}
                title="Jump to this segment"
                className="flex-1 min-w-0 flex items-center gap-2 text-left disabled:cursor-default"
              >
                <span className="text-xs text-gray-400 w-5 shrink-0">{i + 1}.</span>
                <span className="truncate font-medium">{seg.title}</span>
                <span className="text-xs text-gray-400 shrink-0 hidden sm:inline">
                  {segmentTypeLabel(seg.type)}
                </span>
                <span className="text-xs text-gray-400 shrink-0">{sceneName(seg.sceneId)}</span>
                <span className="text-xs font-mono text-gray-400 shrink-0 flex items-center gap-1">
                  <Clock size={11} />
                  {formatDuration(seg.durationSeconds)}
                </span>
                <span
                  className={`text-[10px] px-1.5 py-0.5 rounded shrink-0 ${
                    seg.advance === 'auto'
                      ? 'bg-green-900 text-green-300'
                      : 'bg-yellow-900 text-yellow-300'
                  }`}
                >
                  {seg.advance === 'auto' ? 'AUTO' : 'MANUAL'}
                </span>
              </button>
              {status === 'idle' || status === 'finished' ? (
                <span className="flex items-center gap-0.5 shrink-0">
                  <button
                    type="button"
                    aria-label={`Move ${seg.title} up`}
                    onClick={() => rundown.moveSegment(seg.id, -1)}
                    disabled={i === 0}
                    className="p-1 text-gray-400 hover:text-white disabled:opacity-30"
                  >
                    <ChevronUp size={14} />
                  </button>
                  <button
                    type="button"
                    aria-label={`Move ${seg.title} down`}
                    onClick={() => rundown.moveSegment(seg.id, 1)}
                    disabled={i === (snapshot.rundown?.segments.length ?? 0) - 1}
                    className="p-1 text-gray-400 hover:text-white disabled:opacity-30"
                  >
                    <ChevronDown size={14} />
                  </button>
                  <button
                    type="button"
                    aria-label={`Remove ${seg.title}`}
                    onClick={() => rundown.removeSegment(seg.id)}
                    className="p-1 text-gray-400 hover:text-red-400"
                  >
                    <Trash2 size={14} />
                  </button>
                </span>
              ) : null}
            </li>
          );
        })}
      </ol>

      {/* Add segment */}
      {status === 'idle' || status === 'finished' ? (
        showAdd ? (
          <div className="bg-dark-900 rounded-lg p-3 space-y-2">
            <input
              aria-label="Segment title"
              value={newTitle}
              onChange={(e) => setNewTitle(e.target.value)}
              placeholder="Segment title"
              className="w-full bg-dark-800 border border-gray-700 rounded-lg px-2 py-1.5 text-sm text-white"
            />
            <div className="flex flex-wrap gap-2">
              <select
                aria-label="Segment type"
                value={newType}
                onChange={(e) => setNewType(e.target.value as RundownSegmentType)}
                className="bg-dark-800 border border-gray-700 rounded-lg px-2 py-1.5 text-sm text-white"
              >
                {SEGMENT_TYPES.map((t) => (
                  <option key={t} value={t}>
                    {segmentTypeLabel(t)}
                  </option>
                ))}
              </select>
              <select
                aria-label="Advance mode"
                value={newAdvance}
                onChange={(e) => setNewAdvance(e.target.value as 'auto' | 'manual')}
                className="bg-dark-800 border border-gray-700 rounded-lg px-2 py-1.5 text-sm text-white"
              >
                <option value="auto">Auto advance</option>
                <option value="manual">Manual (director)</option>
              </select>
              {newAdvance === 'auto' && (
                <input
                  aria-label="Duration in seconds"
                  type="number"
                  min={1}
                  value={newDuration}
                  onChange={(e) => setNewDuration(e.target.value)}
                  className="w-20 bg-dark-800 border border-gray-700 rounded-lg px-2 py-1.5 text-sm text-white"
                />
              )}
              <select
                aria-label="Scene"
                value={newSceneId}
                onChange={(e) => setNewSceneId(e.target.value)}
                className="bg-dark-800 border border-gray-700 rounded-lg px-2 py-1.5 text-sm text-white"
              >
                <option value="">No scene switch</option>
                {scenes.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
              <input
                aria-label="Scheduled start (optional)"
                type="datetime-local"
                value={newScheduledStart}
                onChange={(e) => setNewScheduledStart(e.target.value)}
                title="Optional: hold this segment until this time"
                className="bg-dark-800 border border-gray-700 rounded-lg px-2 py-1.5 text-sm text-white"
              />
            </div>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={addSegment}
                disabled={!newTitle.trim()}
                className={`${controlBtn} bg-brand-500 text-white hover:bg-brand-600 disabled:opacity-40`}
              >
                <Plus size={14} /> Add segment
              </button>
              <button
                type="button"
                onClick={() => setShowAdd(false)}
                className={`${controlBtn} bg-dark-800 border border-gray-700 text-gray-300`}
              >
                Cancel
              </button>
            </div>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => setShowAdd(true)}
            className="flex items-center gap-1.5 text-xs font-medium text-brand-400 hover:text-brand-300"
          >
            <Plus size={13} /> Add segment
          </button>
        )
      ) : null}
    </div>
  );
};

export default RundownPanel;
