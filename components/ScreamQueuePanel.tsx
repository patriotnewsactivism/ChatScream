/**
 * ScreamQueuePanel — the director's control surface for Chat Screamer alerts.
 *
 * - Emergency mute: the big kill-switch. While muted nothing airs or sounds,
 *   even alerts the server already approved.
 * - Moderation mode: Auto (paid screams air on arrival) vs Review (every
 *   alert waits for approve/reject).
 * - Alert intensity: Calm / Standard / High — scales duration, volume, and
 *   animation punch of the alert that goes on air.
 * - Pending queue: held alerts with their fraud flags; Approve airs the
 *   alert now, Reject drops it (the donation itself is untouched — refunds
 *   are a separate action on the dashboard).
 *
 * Presentational: all state lives in useScreamDirectorQueue; the studio
 * wires the callbacks (which also persist mode/mute to the server).
 */
import { FC } from 'react';
import { AlertTriangle, Check, Megaphone, VolumeX, X } from 'lucide-react';
import type { AlertIntensity, ModerationMode, QueuedScreamAlert } from '../services/screamQueue';

interface ScreamQueuePanelProps {
  queue: QueuedScreamAlert[];
  activeAlertId: string | null;
  muted: boolean;
  mode: ModerationMode;
  intensity: AlertIntensity;
  onApprove: (id: string) => void;
  onReject: (id: string) => void;
  onMuteToggle: () => void;
  onModeChange: (mode: ModerationMode) => void;
  onIntensityChange: (intensity: AlertIntensity) => void;
}

const INTENSITY_LABELS: Record<AlertIntensity, string> = {
  calm: 'Calm',
  standard: 'Standard',
  high: 'High',
};

const ScreamQueuePanel: FC<ScreamQueuePanelProps> = ({
  queue,
  activeAlertId,
  muted,
  mode,
  intensity,
  onApprove,
  onReject,
  onMuteToggle,
  onModeChange,
  onIntensityChange,
}) => {
  const pending = queue.filter((item) => item.status === 'pending');
  const approved = queue.filter((item) => item.status === 'approved');
  const rejected = queue.filter((item) => item.status === 'rejected');

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2">
        <Megaphone size={16} className="text-red-400" />
        <h3 className="font-semibold text-sm">Scream Queue</h3>
        {pending.length > 0 && (
          <span className="text-xs bg-amber-500/20 text-amber-300 px-2 py-0.5 rounded-full font-semibold">
            {pending.length} waiting
          </span>
        )}
      </div>

      {/* Emergency mute — the kill-switch */}
      <button
        onClick={onMuteToggle}
        className={`w-full py-2.5 rounded-xl font-bold text-sm flex items-center justify-center gap-2 transition-colors ${
          muted
            ? 'bg-emerald-600 hover:bg-emerald-500 text-white'
            : 'bg-red-600 hover:bg-red-500 text-white'
        }`}
      >
        <VolumeX size={16} />
        {muted ? 'Muted — Resume Screams' : 'Emergency Mute'}
      </button>
      {muted && (
        <p className="text-xs text-amber-300">
          Screams are muted. Paid alerts are held in the queue and will not appear on air.
        </p>
      )}

      {/* Moderation mode */}
      <div>
        <span className="block text-xs text-gray-400 mb-1">Moderation</span>
        <div className="flex gap-1 bg-dark-950 border border-gray-700 rounded-lg p-1">
          {(['auto', 'review'] as ModerationMode[]).map((m) => (
            <button
              key={m}
              onClick={() => onModeChange(m)}
              className={`flex-1 py-1.5 rounded-md text-xs font-semibold capitalize transition-colors ${
                mode === m ? 'bg-brand-600 text-white' : 'text-gray-400 hover:text-white'
              }`}
            >
              {m === 'auto' ? 'Auto-air' : 'Review'}
            </button>
          ))}
        </div>
        <p className="text-[11px] text-gray-500 mt-1">
          {mode === 'auto'
            ? 'Paid screams air on arrival unless fraud-flagged.'
            : 'Every scream waits for your approval before airing.'}
        </p>
      </div>

      {/* Alert intensity */}
      <div>
        <span className="block text-xs text-gray-400 mb-1">Alert intensity</span>
        <div className="flex gap-1 bg-dark-950 border border-gray-700 rounded-lg p-1">
          {(['calm', 'standard', 'high'] as AlertIntensity[]).map((level) => (
            <button
              key={level}
              onClick={() => onIntensityChange(level)}
              className={`flex-1 py-1.5 rounded-md text-xs font-semibold transition-colors ${
                intensity === level ? 'bg-brand-600 text-white' : 'text-gray-400 hover:text-white'
              }`}
            >
              {INTENSITY_LABELS[level]}
            </button>
          ))}
        </div>
      </div>

      {/* On air now */}
      {activeAlertId && (
        <p className="text-xs text-emerald-300">On air now — auto-advances to the next approved scream.</p>
      )}

      {/* Pending alerts */}
      {pending.length === 0 && approved.length === 0 ? (
        <p className="text-xs text-gray-500">No alerts waiting. Paid screams will appear here.</p>
      ) : (
        <ul className="space-y-2">
          {[...pending, ...approved].map((item) => (
            <li
              key={item.id}
              className="border border-gray-700 rounded-lg p-2.5 bg-dark-950/60 space-y-1.5"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-semibold truncate">{item.donorName}</span>
                <span className="text-sm font-bold text-emerald-300 shrink-0">
                  ${item.amount.toFixed(2)}
                </span>
              </div>
              {item.screenedMessage && (
                <p className="text-xs text-gray-300 break-words">“{item.screenedMessage}”</p>
              )}
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-[11px] px-1.5 py-0.5 rounded bg-gray-800 text-gray-300 capitalize">
                  {item.tier.id}
                </span>
                {item.status === 'approved' && (
                  <span className="text-[11px] px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-300">
                    approved — airs next
                  </span>
                )}
                {item.flags.length > 0 && (
                  <span className="text-[11px] px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 flex items-center gap-1">
                    <AlertTriangle size={11} />
                    {item.flags.join(', ')}
                  </span>
                )}
              </div>
              <div className="flex gap-1.5 pt-0.5">
                <button
                  onClick={() => onApprove(item.id)}
                  className="flex-1 py-1.5 rounded-md bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold flex items-center justify-center gap-1"
                >
                  <Check size={13} /> Air now
                </button>
                <button
                  onClick={() => onReject(item.id)}
                  className="flex-1 py-1.5 rounded-md bg-gray-800 hover:bg-gray-700 text-gray-200 text-xs font-bold flex items-center justify-center gap-1"
                >
                  <X size={13} /> Reject
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}

      {rejected.length > 0 && (
        <p className="text-[11px] text-gray-500">
          {rejected.length} alert{rejected.length === 1 ? '' : 's'} rejected or fraud-blocked this
          session. Rejected donations stay in the ledger — refund them from the dashboard.
        </p>
      )}
    </div>
  );
};

export default ScreamQueuePanel;
