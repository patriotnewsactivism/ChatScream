import { useCallback, useEffect, useRef, useState } from 'react';
import {
  RemoteDirectorSession, type DirectorCommand, type RemoteDirectorStatus,
} from '../services/remoteDirector';

/** Studio-level lifetime: switching views must not close the handoff. */
export function useRemoteDirectorHost(
  roomId: string,
  state: Record<string, unknown>,
  dispatch: (command: DirectorCommand) => void,
  readLiveState: () => Record<string, unknown>,
) {
  const sessionRef = useRef<RemoteDirectorSession | null>(null);
  const latest = useRef({ state, dispatch, readLiveState });
  latest.current = { state, dispatch, readLiveState };
  const [status, setStatus] = useState<RemoteDirectorStatus>('disconnected');
  const [lastCommand, setLastCommand] = useState<DirectorCommand | null>(null);
  const [lastCommandAt, setLastCommandAt] = useState<number | null>(null);
  const [invite, setInvite] = useState<{ token: string; expiresAt: number } | null>(null);
  const publish = useCallback(() => sessionRef.current?.sendState({ ...latest.current.state, ...latest.current.readLiveState() }), []);
  const stop = useCallback(() => {
    const current = sessionRef.current;
    sessionRef.current = null;
    current?.disconnect();
    setStatus('disconnected');
    setLastCommand(null);
    setLastCommandAt(null);
    setInvite(null);
  }, []);
  const start = useCallback((issued: { token: string; hostToken: string; expiresAt: number }) => {
    stop();
    setInvite({ token: issued.token, expiresAt: issued.expiresAt });
    const session = new RemoteDirectorSession(roomId, issued.hostToken, 'host');
    sessionRef.current = session;
    session.onStatusChange((next) => {
      if (sessionRef.current !== session) return;
      setStatus(next);
      if (next === 'connected') publish();
    });
    session.onHello((role) => { if (role === 'remote') publish(); });
    session.onCommand((command) => {
      if (sessionRef.current !== session) return;
      if (command.type === 'ping') {
        publish();
        return;
      }
      latest.current.dispatch(command);
      setLastCommand(command);
      setLastCommandAt(Date.now());
    });
    session.connect();
  }, [publish, roomId, stop]);
  useEffect(() => {
    const id = window.setInterval(publish, 4_000);
    return () => {
      window.clearInterval(id);
      stop();
    };
  }, [publish, stop]);
  const snapshot = JSON.stringify(state);
  useEffect(() => { publish(); }, [snapshot, publish]);
  return { status, lastCommand, lastCommandAt, invite, start, stop };
}

export type RemoteDirectorHost = ReturnType<typeof useRemoteDirectorHost>;
