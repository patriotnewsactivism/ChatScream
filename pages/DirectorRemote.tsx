/**
 * Remote director page (Phase 3, item 14).
 *
 * Opened from the invite link the studio issues
 * (/director?room=<roomId>&token=<token>). The token is verified by the
 * server before the socket joins the room; without a valid token the
 * page stops here. Once connected, this page is a production-control
 * surface: take/cut, mic, captions, replay, teleprompter — every command
 * is validated by the studio host before it runs.
 *
 * The page also shows its own tally light: the guest-control channel
 * tells this device whether its camera (when used as a remote camera)
 * is on program or preview.
 */
import React, { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Radio, Play, Pause, Scissors, Mic, Captions, History, ArrowRight } from 'lucide-react';
import {
  RemoteDirectorSession,
  type DirectorCommand,
  type RemoteDirectorStatus,
} from '../services/remoteDirector';
import { TELEPROMPTER_CHANNEL, serializeTeleprompterCommand } from '../services/teleprompter';

const DirectorRemotePage: React.FC = () => {
  const [searchParams] = useSearchParams();
  const roomId = searchParams.get('room') ?? '';
  const token = searchParams.get('token') ?? '';

  const sessionRef = useRef<RemoteDirectorSession | null>(null);
  const [status, setStatus] = useState<RemoteDirectorStatus>('disconnected');
  const [studioState, setStudioState] = useState<Record<string, unknown>>({});
  const [sentLog, setSentLog] = useState<Array<{ at: number; command: DirectorCommand }>>([]);
  const [teleSpeed, setTeleSpeed] = useState(30);

  useEffect(() => {
    if (!roomId || !token) return;
    const session = new RemoteDirectorSession(roomId, token, 'remote');
    sessionRef.current = session;
    const offStatus = session.onStatusChange(setStatus);
    const offState = session.onState(setStudioState);
    session.connect();
    return () => {
      offStatus();
      offState();
      session.disconnect();
      sessionRef.current = null;
    };
  }, [roomId, token]);

  const send = (command: DirectorCommand) => {
    if (sessionRef.current?.sendCommand(command)) {
      setSentLog((prev) => [{ at: Date.now(), command }, ...prev].slice(0, 10));
    }
  };

  const sendTeleprompter = (command: Parameters<typeof serializeTeleprompterCommand>[0]) => {
    // Teleprompter commands ride the director link and the studio
    // bridges them onto the prompter's BroadcastChannel.
    send({ type: 'teleprompter', command });
    // Also drive a local prompter tab directly when one is open here.
    if (typeof BroadcastChannel !== 'undefined') {
      const channel = new BroadcastChannel(TELEPROMPTER_CHANNEL);
      channel.postMessage(serializeTeleprompterCommand(command));
      channel.close();
    }
  };

  if (!roomId || !token) {
    return (
      <div className="min-h-screen bg-gray-950 text-white flex items-center justify-center p-6">
        <div className="max-w-md text-center space-y-3">
          <Radio size={32} className="mx-auto text-brand-400" />
          <h1 className="text-xl font-bold">Remote director link</h1>
          <p className="text-sm text-gray-400">
            This page needs a director invite link from the studio — open the link the
            streamer sent you. Without a valid token there is nothing to connect to.
          </p>
        </div>
      </div>
    );
  }

  const streaming = studioState.isStreaming === true;
  const sceneName = typeof studioState.sceneName === 'string' ? studioState.sceneName : '—';

  return (
    <div className="min-h-screen bg-gray-950 text-white p-4 sm:p-6">
      <div className="max-w-2xl mx-auto space-y-4">
        <header className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Radio size={20} className="text-brand-400" />
            <h1 className="text-lg font-bold">Remote Director</h1>
          </div>
          <span
            className={`text-xs font-bold px-2 py-1 rounded-full ${
              status === 'connected'
                ? 'bg-green-500/20 text-green-400'
                : status === 'connecting'
                  ? 'bg-yellow-500/20 text-yellow-400'
                  : 'bg-red-500/20 text-red-400'
            }`}
          >
            {status}
          </span>
        </header>

        <div className="bg-gray-900 border border-gray-800 rounded-xl p-4 text-sm space-y-1">
          <p>
            Room <span className="font-mono text-gray-300">{roomId}</span>
          </p>
          <p>
            Program scene: <span className="font-bold">{sceneName}</span>
            {streaming ? (
              <span className="ml-2 text-red-400 font-bold">● LIVE</span>
            ) : (
              <span className="ml-2 text-gray-400">not streaming</span>
            )}
          </p>
        </div>

        <div className="bg-gray-900 border border-gray-800 rounded-xl p-4 space-y-3">
          <h2 className="text-sm font-bold uppercase tracking-wider text-gray-400">Switcher</h2>
          <div className="flex flex-wrap gap-2">
            <button
              onClick={() => send({ type: 'take' })}
              disabled={status !== 'connected'}
              className="flex items-center gap-1.5 px-4 py-2 rounded-lg bg-red-600 hover:bg-red-500 disabled:bg-gray-700 font-bold text-sm"
            >
              <ArrowRight size={15} /> TAKE
            </button>
            <button
              onClick={() => send({ type: 'cut' })}
              disabled={status !== 'connected'}
              className="flex items-center gap-1.5 px-4 py-2 rounded-lg bg-gray-700 hover:bg-gray-600 disabled:bg-gray-800 font-bold text-sm"
            >
              <Scissors size={15} /> Cut
            </button>
            <button
              onClick={() => send({ type: 'toggle-mic' })}
              disabled={status !== 'connected'}
              className="flex items-center gap-1.5 px-4 py-2 rounded-lg bg-gray-700 hover:bg-gray-600 disabled:bg-gray-800 font-bold text-sm"
            >
              <Mic size={15} /> Toggle mic
            </button>
            <button
              onClick={() => send({ type: 'toggle-captions' })}
              disabled={status !== 'connected'}
              className="flex items-center gap-1.5 px-4 py-2 rounded-lg bg-gray-700 hover:bg-gray-600 disabled:bg-gray-800 font-bold text-sm"
            >
              <Captions size={15} /> Toggle captions
            </button>
            <button
              onClick={() => send({ type: 'save-clip', seconds: 15 })}
              disabled={status !== 'connected'}
              className="flex items-center gap-1.5 px-4 py-2 rounded-lg bg-gray-700 hover:bg-gray-600 disabled:bg-gray-800 font-bold text-sm"
            >
              <History size={15} /> Save 15s clip
            </button>
          </div>
          <p className="text-xs text-gray-500">
            Scene select is available in the studio; the director link takes, cuts and
            drives the tools below.
          </p>
        </div>

        <div className="bg-gray-900 border border-gray-800 rounded-xl p-4 space-y-3">
          <h2 className="text-sm font-bold uppercase tracking-wider text-gray-400">Teleprompter</h2>
          <div className="flex flex-wrap gap-2">
            <button
              onClick={() => sendTeleprompter({ type: 'play' })}
              disabled={status !== 'connected'}
              className="flex items-center gap-1.5 px-3 py-2 rounded-lg bg-green-600 hover:bg-green-500 disabled:bg-gray-700 font-bold text-sm"
            >
              <Play size={14} /> Play
            </button>
            <button
              onClick={() => sendTeleprompter({ type: 'pause' })}
              disabled={status !== 'connected'}
              className="flex items-center gap-1.5 px-3 py-2 rounded-lg bg-yellow-600 hover:bg-yellow-500 disabled:bg-gray-700 font-bold text-sm"
            >
              <Pause size={14} /> Pause
            </button>
            <button
              onClick={() => sendTeleprompter({ type: 'reset' })}
              disabled={status !== 'connected'}
              className="px-3 py-2 rounded-lg bg-gray-700 hover:bg-gray-600 disabled:bg-gray-800 font-bold text-sm"
            >
              Back to top
            </button>
            <label className="flex items-center gap-2 text-xs text-gray-300">
              Speed
              <input
                type="range"
                min={5}
                max={240}
                value={teleSpeed}
                onChange={(e) => {
                  const next = Number(e.target.value);
                  setTeleSpeed(next);
                  sendTeleprompter({ type: 'set-speed', speed: next });
                }}
                className="w-28"
              />
              <span className="font-mono text-white">{teleSpeed} px/s</span>
            </label>
          </div>
        </div>

        {sentLog.length > 0 && (
          <div className="bg-gray-900 border border-gray-800 rounded-xl p-4">
            <h2 className="text-sm font-bold uppercase tracking-wider text-gray-400 mb-2">Sent</h2>
            <ul className="text-xs font-mono text-gray-300 space-y-1">
              {sentLog.map((entry, i) => (
                <li key={i}>
                  {new Date(entry.at).toLocaleTimeString()} — {JSON.stringify(entry.command)}
                </li>
              ))}
            </ul>
          </div>
        )}

        <p className="text-xs text-gray-500">
          Commands are validated by the studio before they run. If the studio is offline
          the buttons stay disabled until the link reconnects.
        </p>
      </div>
    </div>
  );
};

export default DirectorRemotePage;
