import type { FC } from 'react';
import type { StudioShellProps } from './studioTypes';
import { ConnectionQuality, generateGuestInviteUrl } from '../../services/webrtcGuestService';
import { Check, Copy, Disc, FlipHorizontal2, Mic, MicOff, PhoneOff, QrCode, RefreshCw, Signal, UserCheck, UserX, Video, VideoOff, X, Zap } from 'lucide-react';

export const StudioModals: FC<StudioShellProps> = (props) => {
  const { addGuestToScene, copyGuestInvite, director, guestConnections, guestInvite, guestInviteError, guestInviteQr, guestQuality, guestRemoteCamOff, guestRemoteMicMuted, guestRoomId, guestServiceRef, inviteCopied, localRecording, mobileTip, refreshGuestInvite, screamDemoAmount, screamDemoName, sendGuestControl, setAppState, setGuestRemoteCamOff, setGuestRemoteMicMuted, setScreamDemoAmount, setScreamDemoName, setShowGuestInvite, setShowRecordingStopConfirm, setShowScreamDemo, setWaitingGuests, showGuestInvite, showRecordingStopConfirm, showScreamDemo, triggerScream, waitingGuests } = props;
  // ── guest invite modal ─────────────────────────────────────────────────────
  // QR pairing + expiring invite, the waiting room, per-guest connection
  // quality, remote camera controls and "add to scene" (Phase 2, item 9).

  const qualityBadge = (q?: ConnectionQuality) => {
    if (!q) return <span className="text-[10px] text-gray-500">measuring…</span>;
    const color =
      q.level === 'excellent'
        ? 'text-green-400'
        : q.level === 'good'
          ? 'text-teal-400'
          : q.level === 'fair'
            ? 'text-yellow-400'
            : 'text-red-400';
    return (
      <span className={`inline-flex items-center gap-1 text-[10px] font-bold ${color}`} title={q.rttMs !== undefined ? `RTT ${Math.round(q.rttMs)}ms${q.lossRatio !== undefined ? ` · loss ${(q.lossRatio * 100).toFixed(1)}%` : ''}${q.bitrateKbps !== undefined ? ` · ${Math.round(q.bitrateKbps)}kbps` : ''}` : undefined}>
        <Signal size={11} />
        {q.level} {q.score}
      </span>
    );
  };

  const inviteExpiresLabel = guestInvite
    ? `Expires ${new Date(guestInvite.expiresAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`
    : null;

  const guestInviteModal = showGuestInvite && (
    <div className="fixed inset-0 bg-black/60 backdrop-blur-sm z-50 flex items-center justify-center p-4">
      <div className="bg-dark-900 border border-gray-700 rounded-2xl p-6 w-full max-w-md shadow-2xl max-h-[90vh] overflow-y-auto">
        <div className="flex items-center justify-between mb-4">
          <h3 className="font-bold text-lg">Invite Guest Camera</h3>
          <button
            onClick={() => setShowGuestInvite(false)}
            className="text-gray-400 hover:text-white"
          >
            <X size={20} />
          </button>
        </div>
        <p className="text-sm text-gray-400 mb-4">
          Scan the code or share the link — the guest joins from any browser,
          no app needed. The link expires; a new one rotates the QR.
        </p>

        {/* QR pairing code */}
        {guestInviteQr ? (
          <div className="flex flex-col items-center gap-2 mb-4">
            <div className="bg-white rounded-xl p-3">
              <img src={guestInviteQr} alt="Scan to join as a guest camera" className="w-40 h-40" />
            </div>
            <p className="text-xs text-gray-500 flex items-center gap-1">
              <QrCode size={12} /> {inviteExpiresLabel}
              <button
                onClick={() => void refreshGuestInvite()}
                className="ml-2 inline-flex items-center gap-1 text-gray-400 hover:text-white"
                title="Rotate to a fresh invite link"
              >
                <RefreshCw size={11} /> New link
              </button>
            </p>
          </div>
        ) : (
          <p className="text-sm text-yellow-400 mb-4">
            {guestInviteError ?? 'Creating your invite…'}
          </p>
        )}

        <div className="flex gap-2 mb-4">
          <input
            readOnly
            value={guestInvite?.inviteUrl ?? generateGuestInviteUrl(guestRoomId)}
            className="flex-1 bg-dark-950 border border-gray-700 rounded-lg px-3 py-2 text-xs font-mono text-gray-300 truncate"
          />
          <button
            onClick={copyGuestInvite}
            className="p-2 rounded-lg bg-brand-500 hover:bg-brand-600 text-white shrink-0"
            title="Copy invite link"
          >
            {inviteCopied ? <Check size={16} /> : <Copy size={16} />}
          </button>
        </div>
        {guestInviteError && (
          <p className="text-xs text-yellow-400 mb-4">
            Expiring invites are unavailable ({guestInviteError}) — the link above is a
            legacy unexpiring room link. Sign in and retry for a time-boxed invite.
          </p>
        )}

        {/* Waiting room — guests join here until the director admits them */}
        {waitingGuests.length > 0 && (
          <div className="space-y-2 mb-4">
            <p className="text-xs text-gray-500 uppercase tracking-wide">Waiting room</p>
            {waitingGuests.map((g) => (
              <div key={g.id} className="flex items-center gap-2 text-sm bg-dark-950 border border-yellow-700/50 rounded-lg px-3 py-2">
                <span className="w-2 h-2 rounded-full bg-yellow-400 animate-pulse shrink-0" />
                <span className="text-gray-200 flex-1 truncate">{g.displayName}</span>
                <button
                  onClick={() => {
                    guestServiceRef.current?.admitGuest(g.id);
                    setWaitingGuests((prev) => prev.filter((w) => w.id !== g.id));
                  }}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded bg-green-600 hover:bg-green-500 text-xs font-bold"
                >
                  <UserCheck size={13} /> Admit
                </button>
                <button
                  onClick={() => {
                    guestServiceRef.current?.denyGuest(g.id);
                    setWaitingGuests((prev) => prev.filter((w) => w.id !== g.id));
                  }}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded bg-gray-700 hover:bg-gray-600 text-xs font-bold"
                >
                  <UserX size={13} /> Deny
                </button>
              </div>
            ))}
          </div>
        )}

        {/* Connected guests — quality, scene, remote controls */}
        {guestConnections.length > 0 && (
          <div className="space-y-2">
            <p className="text-xs text-gray-500 uppercase tracking-wide">Connected Guests</p>
            {guestConnections.map((g) => (
              <div key={g.id} className="bg-dark-950 border border-gray-700 rounded-lg px-3 py-2">
                <div className="flex items-center gap-2 text-sm">
                  <div className="w-2 h-2 rounded-full bg-green-400 animate-pulse shrink-0" />
                  <span className="text-gray-200 flex-1 truncate">{g.displayName}</span>
                  {qualityBadge(guestQuality[g.id])}
                </div>
                <div className="flex flex-wrap items-center gap-1.5 mt-2">
                  <button
                    onClick={() => addGuestToScene(g)}
                    className="px-2 py-1 rounded bg-brand-500 hover:bg-brand-600 text-[11px] font-bold"
                    title="Stage this guest side by side with you in preview (TAKE sends it live)"
                  >
                    Stage guest
                  </button>
                  <button
                    onClick={() => sendGuestControl(g.id, 'flip-camera')}
                    className="p-1.5 rounded bg-gray-700 hover:bg-gray-600"
                    title="Ask the guest's phone to flip cameras (only if they allow remote control)"
                  >
                    <FlipHorizontal2 size={13} />
                  </button>
                  <button
                    onClick={() => {
                      const next = !(guestRemoteMicMuted[g.id] ?? false);
                      setGuestRemoteMicMuted((prev) => ({ ...prev, [g.id]: next }));
                      sendGuestControl(g.id, next ? 'mute-mic' : 'unmute-mic');
                    }}
                    className="p-1.5 rounded bg-gray-700 hover:bg-gray-600"
                    title={guestRemoteMicMuted[g.id] ? 'Ask the guest to unmute their mic' : 'Ask the guest to mute their mic'}
                  >
                    {guestRemoteMicMuted[g.id] ? <MicOff size={13} /> : <Mic size={13} />}
                  </button>
                  <button
                    onClick={() => {
                      const next = !(guestRemoteCamOff[g.id] ?? false);
                      setGuestRemoteCamOff((prev) => ({ ...prev, [g.id]: next }));
                      sendGuestControl(g.id, next ? 'mute-camera' : 'unmute-camera');
                    }}
                    className="p-1.5 rounded bg-gray-700 hover:bg-gray-600"
                    title={guestRemoteCamOff[g.id] ? 'Ask the guest to turn their camera back on' : 'Ask the guest to turn their camera off'}
                  >
                    {guestRemoteCamOff[g.id] ? <VideoOff size={13} /> : <Video size={13} />}
                  </button>
                  <button
                    onClick={() => guestServiceRef.current?.kickGuest(g.id)}
                    className="p-1.5 rounded bg-red-900/60 hover:bg-red-800 text-red-300"
                    title="Remove this guest from the stream"
                  >
                    <PhoneOff size={13} />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );

  // ── recording stop confirmation ──────────────────────────────────────────
  const recordingStopModal = showRecordingStopConfirm && (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/70 backdrop-blur-sm">
      <div className="bg-dark-800 border border-gray-700 rounded-xl p-6 w-full max-w-sm mx-4">
        <div className="flex items-center gap-3 mb-4">
          <Disc size={20} className="text-red-500" />
          <h3 className="text-lg font-bold">Stop Recording?</h3>
        </div>
        <div className="text-sm text-gray-400 mb-4 space-y-1">
          <p>
            Duration:{' '}
            <span className="text-white font-mono">
              {Math.floor(localRecording.duration / 60)
                .toString()
                .padStart(2, '0')}
              :{(localRecording.duration % 60).toString().padStart(2, '0')}
            </span>
          </p>
          <p>
            File size: <span className="text-white">{localRecording.totalSizeMB} MB</span>
          </p>
          <p>
            Quality: <span className="text-white uppercase">{localRecording.currentQuality}</span>
          </p>
          <p className="pt-2 text-yellow-400">The recording will download to your device.</p>
        </div>
        <div className="flex gap-2 justify-end">
          <button
            onClick={() => setShowRecordingStopConfirm(false)}
            className="px-4 py-2 text-sm text-gray-400 hover:text-white transition-colors"
          >
            Continue Recording
          </button>
          <button
            onClick={() => {
              localRecording.stopRecording();
              setAppState((prev) => ({ ...prev, isRecording: false }));
              setShowRecordingStopConfirm(false);
            }}
            className="px-4 py-2 text-sm bg-red-600 hover:bg-red-500 text-white rounded-lg font-bold transition-colors"
          >
            Stop & Download
          </button>
        </div>
      </div>
    </div>
  );

  // ── scream demo modal ─────────────────────────────────────────────────────

  const screamDemoModal = showScreamDemo && (
    <div className="fixed inset-0 bg-black/60 backdrop-blur-sm z-50 flex items-center justify-center p-4">
      <div className="bg-dark-900 border border-gray-700 rounded-2xl p-6 w-full max-w-sm shadow-2xl">
        <div className="flex items-center justify-between mb-4">
          <h3 className="font-bold text-lg flex items-center gap-2">
            <Zap size={18} className="text-red-400" /> Demo Scream Alert
          </h3>
          <button
            onClick={() => setShowScreamDemo(false)}
            className="text-gray-400 hover:text-white"
          >
            <X size={20} />
          </button>
        </div>
        <p className="text-sm text-gray-400 mb-4">
          Simulate a donation scream to preview the overlay in action.
        </p>
        <div className="space-y-3 mb-5">
          <div>
            <label className="block text-xs text-gray-400 mb-1">Donor Name</label>
            <input
              value={screamDemoName}
              onChange={(e) => setScreamDemoName(e.target.value)}
              placeholder="e.g. StreamFan99"
              className="w-full bg-dark-950 border border-gray-700 rounded-lg px-3 py-2 text-sm text-white placeholder-gray-600"
            />
          </div>
          <div>
            <label className="block text-xs text-gray-400 mb-1">Donation Amount ($)</label>
            <input
              type="number"
              min="1"
              value={screamDemoAmount}
              onChange={(e) => setScreamDemoAmount(e.target.value)}
              className="w-full bg-dark-950 border border-gray-700 rounded-lg px-3 py-2 text-sm text-white"
            />
          </div>
        </div>
        <button
          onClick={() => {
            const name = screamDemoName.trim() || 'Anonymous';
            const amount = Math.max(1, Number(screamDemoAmount) || 50);
            const msg =
              amount >= 50
                ? 'THIS IS A MAXIMUM SCREAM!!!'
                : amount >= 20
                  ? 'LOUD SCREAM!!!'
                  : 'Scream!';
            triggerScream(name, amount, msg);
            setShowScreamDemo(false);
          }}
          className="w-full py-2.5 rounded-xl bg-gradient-to-r from-red-600 to-orange-500 hover:from-red-500 hover:to-orange-400 font-semibold text-white transition-all"
        >
          Fire Scream 🔥
        </button>
      </div>
    </div>
  );

  // ── mobile tip toast ───────────────────────────────────────────────────────

  const mobileTipToast = mobileTip && (
    <div className="fixed bottom-20 left-1/2 -translate-x-1/2 bg-dark-800 border border-gray-700 text-sm text-white px-4 py-2 rounded-full shadow-xl z-40 pointer-events-none">
      {mobileTip}
    </div>
  );
  return (<>{guestInviteModal}{recordingStopModal}{screamDemoModal}{mobileTipToast}</>);
};
