/**
 * RemoteDirectorPanel — authenticated production control from a second
 * device (ChatScream Assembly Bible Phase 3, item 14: professional
 * production tools).
 *
 * The streamer issues a single-room director token (POST
 * /api/director/token); the panel shows the invite link a remote device
 * opens, the link status, and the last command the studio executed. The
 * token is shown once at issue time — copy it then, or revoke and
 * re-issue. The live session itself is owned by ProToolsPanel, which
 * dispatches validated commands into the studio.
 */
import React, { useState } from 'react';
import { Radio, Copy, Check, ShieldOff, KeyRound } from 'lucide-react';
import { issueDirectorToken, revokeDirectorToken } from '../services/remoteDirector';
import type { DirectorCommand, RemoteDirectorStatus } from '../services/remoteDirector';

interface RemoteDirectorPanelProps {
  roomId: string;
  sessionToken: string | null;
  status: RemoteDirectorStatus;
  lastCommand: DirectorCommand | null;
  lastCommandAt: number | null;
  onTokenIssued: (token: string) => void;
  onTokenRevoked: () => void;
}

const RemoteDirectorPanel: React.FC<RemoteDirectorPanelProps> = ({
  roomId,
  sessionToken,
  status,
  lastCommand,
  lastCommandAt,
  onTokenIssued,
  onTokenRevoked,
}) => {
  const [token, setToken] = useState<string | null>(null);
  const [expiresAt, setExpiresAt] = useState<number | null>(null);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const inviteLink = token
    ? `${window.location.origin}/director?room=${encodeURIComponent(roomId)}&token=${encodeURIComponent(token)}`
    : '';

  const issue = async () => {
    if (!sessionToken) {
      setError('Sign in to issue a director token.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const issued = await issueDirectorToken(roomId, sessionToken);
      setToken(issued.token);
      setExpiresAt(issued.expiresAt);
      onTokenIssued(issued.token);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not issue a token.');
    } finally {
      setBusy(false);
    }
  };

  const revoke = async () => {
    if (!sessionToken) return;
    setBusy(true);
    try {
      await revokeDirectorToken(roomId, sessionToken);
    } catch {
      // Revoke is best-effort; the local link is dead either way.
    }
    setToken(null);
    setExpiresAt(null);
    onTokenRevoked();
    setBusy(false);
  };

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(inviteLink);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setError('Could not copy — select the link manually.');
    }
  };

  return (
    <div className="bg-gray-900 border border-gray-700 rounded-xl p-4 space-y-3">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Radio size={16} className="text-brand-400" />
          <h3 className="text-sm font-bold text-white">Remote Director</h3>
        </div>
        <span
          className={`text-xs font-bold px-2 py-1 rounded-full ${
            status === 'connected'
              ? 'bg-green-500/20 text-green-400'
              : status === 'connecting'
                ? 'bg-yellow-500/20 text-yellow-400'
                : 'bg-gray-800 text-gray-400'
          }`}
        >
          {status === 'connected' ? 'Link live' : status === 'connecting' ? 'Connecting…' : 'Link off'}
        </span>
      </div>

      <p className="text-xs text-gray-500">
        A remote device opens the invite link and drives the show — take, scene select,
        mic, captions, teleprompter, tally. Every command is validated on the studio
        before it runs. The token expires after 12 hours.
      </p>

      {error && <p className="text-xs text-red-400">{error}</p>}

      {!token ? (
        <button
          onClick={() => void issue()}
          disabled={busy || !sessionToken}
          className="flex items-center gap-1.5 px-3 py-2 rounded-lg bg-brand-500 hover:bg-brand-400 disabled:bg-gray-700 text-white text-sm font-bold"
        >
          <KeyRound size={14} /> {busy ? 'Issuing…' : 'Issue director token'}
        </button>
      ) : (
        <div className="space-y-2">
          <div className="flex items-center gap-2">
            <input
              type="text"
              value={inviteLink}
              readOnly
              onClick={(e) => e.currentTarget.select()}
              className="flex-1 bg-gray-800 border border-gray-700 rounded-lg px-3 py-2 text-xs text-gray-300 font-mono"
            />
            <button
              onClick={() => void copyLink()}
              className="flex items-center gap-1.5 px-3 py-2 bg-gray-700 text-white rounded-lg text-xs font-bold hover:bg-gray-600"
            >
              {copied ? <Check size={13} /> : <Copy size={13} />} {copied ? 'Copied' : 'Copy link'}
            </button>
            <button
              onClick={() => void revoke()}
              disabled={busy}
              className="flex items-center gap-1.5 px-3 py-2 bg-red-600/80 text-white rounded-lg text-xs font-bold hover:bg-red-600"
            >
              <ShieldOff size={13} /> Revoke
            </button>
          </div>
          <p className="text-xs text-gray-500">
            Room <span className="font-mono text-gray-300">{roomId}</span>
            {expiresAt ? ` · token expires ${new Date(expiresAt).toLocaleTimeString()}` : ''}
          </p>
        </div>
      )}

      {lastCommand && (
        <p className="text-xs text-gray-400">
          Last command:{' '}
          <span className="font-mono text-white">{JSON.stringify(lastCommand)}</span>
          {lastCommandAt ? ` · ${new Date(lastCommandAt).toLocaleTimeString()}` : ''}
        </p>
      )}
    </div>
  );
};

export default RemoteDirectorPanel;
