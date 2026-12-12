import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ActiveAvatar } from '../components/AvatarStudioPanel';
import type { AvatarVideoInput } from '../components/CanvasCompositor';
import { requestAnamStatus } from '../services/aiClient';
import { AnamAvatarProvider, type AvatarSession } from '../services/avatarProviders';
import { STUDIO_PERSONAS, defaultAvatarAudio, sendAvatarScript } from '../services/avatarSources';
import type { AvatarPersona } from '../types';

export function useStudioAnchors(token: string | null) {
  const [personas, setPersonas] = useState<AvatarPersona[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [active, setActive] = useState<ActiveAvatar[]>([]);
  const [feeds, setFeeds] = useState<AvatarVideoInput[]>([]);
  const provider = useMemo(() => new AnamAvatarProvider({ authToken: token ?? undefined }), [token]);
  const sessions = useRef(new Map<string, AvatarSession>());
  const pending = useRef(new Map<string, symbol>());

  useEffect(() => {
    let cancelled = false;
    setLoading(Boolean(token));
    setPersonas([]);
    setActive([]);
    setFeeds([]);
    setError('');
    if (token) {
      requestAnamStatus(token)
        .then((data) => {
          if (!cancelled && data.configured) {
            setPersonas(STUDIO_PERSONAS.filter((p) => data.personas.some(
              (persona) => persona.studioPersonaId === p.id && persona.anamPersonaId,
            )));
          }
        })
        .catch(() => {
          if (!cancelled) setError('Could not load AI anchors. Reopen the studio to try again.');
        })
        .finally(() => { if (!cancelled) setLoading(false); });
    }
    const connected = sessions.current;
    const connecting = pending.current;
    return () => {
      cancelled = true;
      connecting.clear();
      connected.forEach((session) => provider.disconnect(session));
      connected.clear();
    };
  }, [provider, token]);

  const remove = useCallback((id: string) => {
    pending.current.delete(id);
    const session = sessions.current.get(id);
    sessions.current.delete(id);
    if (session) provider.disconnect(session);
    setFeeds((previous) => previous.filter((feed) => feed.id !== id));
    setActive((previous) => previous.filter((avatar) => avatar.persona.id !== id));
  }, [provider]);

  const cue = useCallback((id: string) => {
    setActive((previous) => previous.map((avatar) => ({ ...avatar, speaking: avatar.persona.id === id })));
  }, []);

  const connect = useCallback((persona: AvatarPersona) => {
    const id = persona.id;
    setError('');
    if (sessions.current.has(id) || pending.current.has(id)) {
      cue(id);
      return;
    }
    const attempt = Symbol();
    pending.current.set(id, attempt);
    setActive((previous) => [
      ...previous.map((avatar) => ({ ...avatar, speaking: false })),
      { persona, connected: false, speaking: true, audio: defaultAvatarAudio() },
    ]);
    void provider.connect(id, {
      onDisconnect: () => {
        if (!sessions.current.has(id)) return;
        remove(id);
        setError(`${persona.name} disconnected. Add the anchor again to reconnect.`);
      },
    }).then((session) => {
      if (pending.current.get(id) !== attempt) {
        provider.disconnect(session);
        return;
      }
      pending.current.delete(id);
      sessions.current.set(id, session);
      if (session.stream) {
        const stream = session.stream;
        setFeeds((previous) => [...previous, { id, stream, displayName: persona.name }]);
      }
      setActive((previous) => previous.map((avatar) =>
        avatar.persona.id === id ? { ...avatar, connected: session.hasMedia } : avatar,
      ));
    }).catch((cause) => {
      if (pending.current.get(id) !== attempt) return;
      remove(id);
      setError(cause instanceof Error ? cause.message : `Could not connect ${persona.name}.`);
    });
  }, [cue, provider, remove]);

  const speak = useCallback((id: string, script: string) => {
    const session = sessions.current.get(id);
    const text = script.trim();
    if (!session || !text) return;
    setError('');
    sendAvatarScript(id, text);
    void provider.speak(session, text).catch(() => setError('The anchor could not read that script. Try again.'));
  }, [provider]);

  return { personas, loading, error, active, setActive, feeds, connect, remove, cue, speak };
}
