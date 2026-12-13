import React, { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Radio } from 'lucide-react';
import { DirectorSourceControls, type DirectorVisualSource } from '../components/DirectorSourceControls';
import { DIRECTOR_AVATAR_LAYOUTS } from '../services/directorVisual';
import {
  DIRECTOR_AUDIO_CHANNELS, DIRECTOR_GRAPHICS, RemoteDirectorSession,
  type DirectorAudioChannel, type DirectorCommand, type DirectorGraphic, type RemoteDirectorStatus,
} from '../services/remoteDirector';
import type { TeleprompterCommand } from '../services/teleprompter';

type StudioState = {
  directorVersion?: number;
  isStreaming?: boolean;
  locked?: boolean;
  sceneName?: string | null;
  programSceneId?: string | null;
  previewSceneId?: string | null;
  scenes?: { id: string; name: string }[];
  layout?: string;
  layouts?: string[];
  audio?: Record<DirectorAudioChannel, { muted: boolean; gain: number }>;
  captionsOn?: boolean;
  captionsSupported?: boolean;
  graphics?: Record<DirectorGraphic, boolean>;
  videoReady?: boolean;
  videoPaused?: boolean;
  rundown?: { status: string; segment: string | null };
  bufferedSeconds?: number;
  avatarListening?: { shared: boolean; micAnchorId: string | null };
  avatarLayout?: (typeof DIRECTOR_AVATAR_LAYOUTS)[number];
  avatars?: { id: string; name: string; muted: boolean; gain: number; cued: boolean }[];
  sourceSceneId?: string | null;
  sources?: DirectorVisualSource[];
  meters?: { mic?: number; music?: number; video?: number; avatars?: Record<string, number> };
};

function SoundMeter({ label, value }: { label: string; value: number | undefined }) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  const percent = Math.round(Math.max(0, Math.min(1, value)) * 100);
  return <meter className="h-2 w-full" min={0} max={100} value={percent} aria-label={label} />;
}
const AUDIO_NAMES = { mic: 'Mic', music: 'Music', video: 'Video', screen: 'Screen share' };
const GRAPHIC_NAMES = { lowerThird: 'Lower third', scoreboard: 'Scoreboard', timer: 'Timer' };
const SURFACE = 'rounded-xl border border-gray-800 bg-gray-900 p-4 space-y-3 min-w-0';
const BUTTON = 'min-h-11 rounded-lg bg-gray-700 px-3 py-2 text-sm font-semibold hover:bg-gray-600 disabled:cursor-not-allowed disabled:opacity-40';
const LABEL = 'text-xs font-bold uppercase tracking-wider text-gray-400';
const ROW = 'flex flex-wrap items-center gap-2';
const layoutLabel = (layout: string) => ({ FULL_CAM: 'Full camera', FULL_SCREEN: 'Full screen share', PIP: 'Picture in picture', SPLIT: 'Split screen', NEWSROOM: 'Newsroom', PORTRAIT: 'Portrait' })[layout] ?? layout;

const DirectorRemotePage: React.FC = () => {
  const [search] = useSearchParams();
  const roomId = search.get('room') ?? '';
  const token = search.get('token') ?? '';
  const sessionRef = useRef<RemoteDirectorSession | null>(null);
  const [status, setStatus] = useState<RemoteDirectorStatus>('disconnected');
  const [studio, setStudio] = useState<StudioState>({});
  const [fresh, setFresh] = useState(false);
  const [message, setMessage] = useState('');
  const [speed, setSpeed] = useState(30);
  const [connectionAttempt, setConnectionAttempt] = useState(0);

  useEffect(() => {
    setStudio({});
    setFresh(false);
    setMessage('');
    if (!roomId || !token) return;
    const session = new RemoteDirectorSession(roomId, token, 'remote');
    sessionRef.current = session;
    let expiry: number | undefined;
    const clear = () => {
      window.clearTimeout(expiry);
      setStudio({});
      setFresh(false);
    };
    const offStatus = session.onStatusChange((next) => {
      setStatus(next);
      if (next !== 'connected') clear();
      else session.sendCommand({ type: 'ping' });
    });
    const offState = session.onState((next) => {
      clear();
      if (next.directorVersion !== 2) return;
      setStudio(next as StudioState);
      setFresh(true);
      expiry = window.setTimeout(clear, 25_000);
    });
    session.connect();
    const poll = window.setInterval(() => session.sendCommand({ type: 'ping' }), 8_000);
    return () => {
      window.clearInterval(poll);
      window.clearTimeout(expiry);
      offStatus();
      offState();
      session.disconnect();
      sessionRef.current = null;
    };
  }, [roomId, token, connectionAttempt]);

  const ready = status === 'connected' && fresh;
  const canRun = ready && studio.locked === false;
  const send = (command: DirectorCommand, label: string) => {
    if (!canRun) return;
    setMessage(sessionRef.current?.sendCommand(command)
      ? `Sent: ${label}. Studio status updates appear here.`
      : 'Command not sent. Reconnect to Studio and try again.');
  };
  const teleprompter = (command: TeleprompterCommand, label: string) =>
    send({ type: 'teleprompter', command }, label);

  if (!roomId || !token) {
    return (
      <main className="grid min-h-screen place-items-center bg-gray-950 p-6 text-white">
        <div className={SURFACE}>
          <h1 className="text-xl font-bold">Remote Director</h1>
          <p className="text-gray-300">Open the private Director invite from the Studio to connect.</p>
        </div>
      </main>
    );
  }

  const scenes = studio.scenes ?? [];
  const cue = scenes.find((scene) => scene.id === studio.previewSceneId);
  const running = studio.rundown?.status === 'running';
  const paused = studio.rundown?.status === 'paused';
  return (
    <main className="min-h-screen bg-gray-950 px-3 py-4 text-white sm:px-6">
      <div className="mx-auto max-w-4xl space-y-4">
        <header className="flex flex-wrap items-center justify-between gap-2">
          <h1 className="flex items-center gap-2 text-xl font-bold"><Radio size={20} /> Remote Director</h1>
          <span className={ready ? 'text-green-300' : 'text-amber-300'}>
            {ready ? 'Studio connected' : status === 'connected' ? 'Relay connected · waiting for Studio' : status === 'connecting' ? 'Connecting…' : 'Disconnected'}
          </span>
          {(status === 'error' || status === 'disconnected') && (
            <button className={BUTTON} onClick={() => setConnectionAttempt((n) => n + 1)}>Reconnect</button>
          )}
        </header>

        <section className={SURFACE} aria-label="Studio status">
          <p><strong>Program:</strong> {studio.sceneName ?? '—'} {ready && (
            <span className={studio.isStreaming ? 'font-bold text-red-400' : 'text-gray-300'}>
              {studio.isStreaming ? '● LIVE' : 'Off air'}
            </span>
          )}</p>
          <p><strong>Preview cue:</strong> {cue?.name ?? 'None'}</p>
          {studio.locked && ready && <p role="status" className="text-amber-300">Studio is locked. Only the host can unlock it.</p>}
          {!ready && <p className="text-sm text-gray-400">Controls unlock when the host issues an invite from an updated Studio and keeps that session open.</p>}
        </section>

        <div className="grid gap-3 lg:grid-cols-2">
          <section className={SURFACE} aria-label="Switcher">
            <h2 className={LABEL}>Switcher</h2>
            <label className="flex flex-col gap-1 text-sm">
              Cue a scene (does not change Program)
              <select className="min-h-11 rounded-lg bg-gray-800 px-2" value={cue?.id ?? ''} disabled={!canRun || !scenes.length}
                onChange={(e) => send({ type: 'select-scene', sceneId: e.target.value }, 'cue scene')}>
                <option value="" disabled>Select a scene</option>
                {scenes.map((scene) => <option key={scene.id} value={scene.id}>{scene.name}{scene.id === studio.programSceneId ? ' (Program)' : ''}</option>)}
              </select>
            </label>
            <div className={ROW}>
              <button className={BUTTON + ' bg-red-700 hover:bg-red-600'} disabled={!canRun || !cue}
                onClick={() => send({ type: 'take' }, `take ${cue?.name ?? 'preview'}`)}>TAKE preview to Program</button>
            </div>
            <label className="flex flex-col gap-1 text-sm">
              Program layout (applies immediately)
              <select className="min-h-11 rounded-lg bg-gray-800 px-2" value={studio.layout ?? ''} disabled={!canRun || !studio.layouts?.length}
                onChange={(e) => send({ type: 'set-layout', layout: e.target.value }, 'set layout')}>
                <option value="" disabled>Select a layout</option>
                {(studio.layouts ?? []).map((layout) => <option key={layout} value={layout}>{layoutLabel(layout)}</option>)}
              </select>
            </label>
          </section>

          <section className={SURFACE} aria-label="Audio mixer">
            <h2 className={LABEL}>Audio mixer</h2>
            {DIRECTOR_AUDIO_CHANNELS.map((channel) => {
              const audio = studio.audio?.[channel];
              const gain = typeof audio?.gain === 'number' ? Math.round(audio.gain * 100) : 0;
              return (
                <div key={channel} className="grid grid-cols-[1fr_auto] items-center gap-2">
                  <label className="flex flex-col gap-1 text-sm">
                    {AUDIO_NAMES[channel]} level
                    <select className="min-h-11 rounded-lg bg-gray-800 px-2" value={gain} disabled={!canRun || !audio}
                      onChange={(e) => send({ type: 'set-gain', channel, gain: Number(e.target.value) / 100 }, `set ${AUDIO_NAMES[channel]} level`)}>
                      {[...new Set([0, 15, 25, 40, 50, 65, 75, 90, 100, gain])].sort((a, b) => a - b).map((level) => <option key={level} value={level}>{level}%</option>)}
                    </select>
                    {channel !== 'screen' && <SoundMeter label={`${AUDIO_NAMES[channel]} signal`} value={studio.meters?.[channel]} />}
                  </label>
                  <button className={BUTTON} aria-pressed={audio?.muted ?? false} disabled={!canRun || !audio}
                    onClick={() => send({ type: 'set-audio', channel, muted: !audio?.muted }, `${audio?.muted ? 'unmute' : 'mute'} ${AUDIO_NAMES[channel]}`)}>
                    {audio?.muted ? 'Unmute' : 'Mute'} {AUDIO_NAMES[channel]}
                  </button>
                </div>
              );
            })}
          </section>

          <section className={SURFACE + ' lg:col-span-2'} aria-label="Avatars and turn-taking">
            <h2 className={LABEL}>Avatars and turn-taking</h2>
            {ready && <p className={studio.avatarListening?.shared ? 'text-sm text-green-300' : 'text-sm text-gray-400'}>
              {studio.avatarListening?.shared
                ? 'Shared listening enabled in Studio. Muted avatars get completed conversation turns.'
                : 'Shared listening is off. The Studio host can enable it under AI talent.'}
            </p>}
            {!studio.avatars?.length ? <p className="text-sm text-gray-400">Connect avatars in Studio to control them here.</p> : (
              <>
                <div className={ROW}>
                  <label className="flex items-center gap-2 text-sm">
                    Avatar layout
                    <select className="min-h-11 rounded bg-gray-800 px-2" value={studio.avatarLayout ?? 'corner'} disabled={!canRun}
                      onChange={(event) => send({ type: 'avatar-layout', layout: event.target.value as NonNullable<StudioState['avatarLayout']> }, 'set avatar layout')}>
                      {DIRECTOR_AVATAR_LAYOUTS.map((layout) => <option key={layout}>{layout}</option>)}
                    </select>
                  </label>
                  <button className={BUTTON} disabled={!canRun} onClick={() => send({ type: 'avatar-floor', avatarId: null }, 'hold all avatar audio')}>Hold all avatar audio</button>
                </div>
                <div className="grid gap-2 sm:grid-cols-2">
                  {studio.avatars.map((avatar) => {
                    const gain = Math.round(avatar.gain * 100);
                    return (
                      <div key={avatar.id} className="space-y-2 rounded-lg border border-gray-700 p-3">
                        <p className="font-semibold">{avatar.name}{avatar.cued && <span className="ml-2 text-sm text-green-300">Cued</span>}{studio.avatarListening?.micAnchorId === avatar.id &&
                          <span className="ml-2 text-xs text-sky-300">Host mic input</span>}</p>
                        <SoundMeter label={`${avatar.name} signal`} value={studio.meters?.avatars?.[avatar.id]} />
                        <div className={ROW}>
                          <button className={BUTTON} disabled={!canRun} aria-pressed={avatar.muted}
                            onClick={() => send({ type: 'avatar-audio', avatarId: avatar.id, mute: !avatar.muted }, `${avatar.muted ? 'unmute' : 'mute'} ${avatar.name}`)}>
                            {avatar.muted ? 'Unmute' : 'Mute'} {avatar.name}
                          </button>
                          <button className={BUTTON} disabled={!canRun}
                            onClick={() => send({ type: 'cue-avatar', avatarId: avatar.id }, `cue ${avatar.name}`)}>Cue {avatar.name}</button>
                          <button className={BUTTON} disabled={!canRun}
                            onClick={() => send({ type: 'avatar-floor', avatarId: avatar.id }, `give ${avatar.name} the floor`)}>Give {avatar.name} the floor</button>
                        </div>
                        <label className="flex items-center gap-2 text-sm">
                          {avatar.name} level
                          <select className="min-h-11 rounded bg-gray-800 px-2" value={gain} disabled={!canRun}
                            onChange={(event) => send({ type: 'avatar-gain', avatarId: avatar.id, gain: Number(event.target.value) / 100 }, `set ${avatar.name} level`)}>
                            {[...new Set([0, 15, 25, 40, 50, 65, 75, 90, 100, gain])].sort((a, b) => a - b)
                              .map((level) => <option key={level} value={level}>{level}%</option>)}
                          </select>
                        </label>
                      </div>
                    );
                  })}
                </div>
                <p className="text-xs text-gray-400">Cue selects the active avatar. Give the floor also mutes the other avatars. When shared listening is on, giving the floor can pass an already-enabled anchor mic. The remote cannot turn it on.</p>
              </>
            )}
          </section>

          <section className={SURFACE + ' lg:col-span-2'} aria-label="Frames and color">
            <h2 className={LABEL}>Frames and color</h2>
            <DirectorSourceControls sceneId={studio.sourceSceneId} sources={studio.sources ?? []} canRun={canRun} send={send} button={BUTTON} />
          </section>

          <section className={SURFACE} aria-label="On-air graphics">
            <h2 className={LABEL}>On-air graphics</h2>
            <div className={ROW}>
              {DIRECTOR_GRAPHICS.map((graphic) => (
                <button className={BUTTON} key={graphic} disabled={!canRun || !studio.graphics}
                  aria-pressed={studio.graphics?.[graphic] ?? false}
                  onClick={() => send({ type: 'set-graphic', graphic, visible: !studio.graphics?.[graphic] }, GRAPHIC_NAMES[graphic])}>
                  {studio.graphics?.[graphic] ? 'Hide' : 'Show'} {GRAPHIC_NAMES[graphic].toLowerCase()}
                </button>
              ))}
              <button className={BUTTON} disabled={!canRun || !studio.captionsSupported} aria-pressed={studio.captionsOn ?? false}
                onClick={() => send({ type: 'toggle-captions' }, 'toggle captions')}>{studio.captionsOn ? 'Disable' : 'Enable'} captions</button>
            </div>
            <p className="text-xs text-gray-400">Uses graphics prepared by the host.</p>
          </section>

          <section className={SURFACE} aria-label="Media and replays">
            <h2 className={LABEL}>Media and replays</h2>
            {studio.videoReady && <p className="text-sm text-gray-300">Studio video: {studio.videoPaused === false ? 'playing' : 'paused'}</p>}
            <div className={ROW}>
              {(['play', 'pause', 'restart'] as const).map((action) => (
                <button className={BUTTON} key={action} disabled={!canRun || !studio.videoReady}
                  onClick={() => send({ type: 'video-transport', action }, `${action} video`)}>{action.charAt(0).toUpperCase() + action.slice(1)} video</button>
              ))}
            </div>
            <div className={ROW}>
              {[15, 30, 60].map((seconds) => (
                <button className={BUTTON} key={seconds} disabled={!canRun || (studio.bufferedSeconds ?? 0) < seconds}
                  onClick={() => send({ type: 'save-clip', seconds }, `save ${seconds}s replay`)}>Save {seconds}s clip</button>
              ))}
            </div>
            <p className="text-xs text-gray-400">Clips are saved on the Studio host. Buffer: {studio.bufferedSeconds ?? 0}s.</p>
          </section>

          <section className={SURFACE} aria-label="Rundown">
            <h2 className={LABEL}>Rundown</h2>
            <p>{studio.rundown?.segment ?? 'No active segment'}{studio.rundown && ` · ${studio.rundown.status}`}</p>
            <div className={ROW}>
              {(['previous', 'next', 'pause', 'resume'] as const).map((action) => (
                <button className={BUTTON} key={action}
                  disabled={!canRun || (action === 'pause' ? !running : action === 'resume' ? !paused : !running && !paused)}
                  onClick={() => send({ type: 'rundown', action }, `rundown ${action}`)}>{action.charAt(0).toUpperCase() + action.slice(1)} segment</button>
              ))}
            </div>
          </section>

          <section className={SURFACE} aria-label="Teleprompter">
            <h2 className={LABEL}>Teleprompter</h2>
            <div className={ROW}>
              <button className={BUTTON} disabled={!canRun} onClick={() => teleprompter({ type: 'play' }, 'start prompter')}>Play prompter</button>
              <button className={BUTTON} disabled={!canRun} onClick={() => teleprompter({ type: 'pause' }, 'pause prompter')}>Pause prompter</button>
              <button className={BUTTON} disabled={!canRun} onClick={() => teleprompter({ type: 'reset' }, 'reset prompter')}>Back to top</button>
            </div>
            <div className={ROW}>
              <label className="flex items-center gap-2 text-sm">
                Speed
                <input type="range" min={5} max={240} value={speed} disabled={!canRun} onChange={(event) => setSpeed(Number(event.target.value))} />
              </label>
              <button className={BUTTON} disabled={!canRun} onClick={() => teleprompter({ type: 'set-speed', speed }, 'set prompter speed')}>Set {speed} px/s</button>
            </div>
          </section>
        </div>
        <p role="status" className="min-h-5 text-sm text-gray-300">{message}</p>
        <p className="text-xs text-gray-400">Start/stop broadcast, destinations, account settings, and unlock stay with the Studio host.</p>
      </div>
    </main>
  );
};

export default DirectorRemotePage;
