/**
 * AvatarStudioPanel — director UI for virtual anchors (ChatScream
 * Assembly Bible Phase 6, item 23).
 *
 * Presentational: all state lives with the caller (App / Director Mode),
 * this panel only renders controls and reports intent through callbacks.
 *
 * - Avatar source picker: the built-in studio personas (Hank Vance,
 *   Marcus Cole) plus any extra personas the caller passes. Picking one
 *   adds it to the scene; picking an active one cues it (switching).
 * - Multi-anchor virtual-studio layout: solo / duo / interview / grid.
 * - Script feed: a script box per active avatar, sent to the shared
 *   teleprompter (see services/avatarSources.ts).
 * - Per-avatar audio: volume fader + mute per avatar, driven by the
 *   avatar's own mixer channel (`avatar:<personaId>`).
 * - Live-interview mode: avatar + guest side by side with director
 *   controls (cue avatar / cue guest / end interview). The guest is a
 *   normal guest source — this panel only names the slot; the guest
 *   connection itself is owned by the guest-camera flow (item 9).
 *
 * When no provider is configured the panel says so plainly and keeps
 * working on the mock feed — an unconfigured Anam is a notice, not an
 * error state.
 */
import { useState } from 'react';
import type { AvatarAudioConfig, AvatarPersona } from '../types';
import {
  VIRTUAL_STUDIO_LAYOUTS,
  type VirtualStudioLayoutId,
} from '../services/avatarSources';
import { Mic, MicOff, User, Users, Volume2 } from 'lucide-react';

export interface ActiveAvatar {
  persona: AvatarPersona;
  /** True while this avatar's feed is connected (has a live stream). */
  connected: boolean;
  /** True while this avatar is the one speaking. */
  speaking: boolean;
  audio: AvatarAudioConfig;
  /** Live meter level 0..1, when the caller has one. */
  level?: number;
}

export interface AvatarStudioPanelProps {
  /** Personas the director can pick from (defaults to the built-ins). */
  personas: AvatarPersona[];
  /** Avatars currently in the scene, in stage order. */
  activeAvatars: ActiveAvatar[];
  /** Provider state the picker should report. */
  providerStatus: 'configured' | 'not-configured' | 'mock';
  /** Name of the provider behind `configured` (e.g. `Anam`). */
  providerName?: string;
  loading?: boolean;
  error?: string;
  programAvatarIds?: string[];
  conversation?: {
    micAnchorId: string | null;
    micStarting: boolean;
    micHeard: boolean;
    toggleMicrophone: (personaId: string) => void;
    chatAnchorId: string | null;
    autoChatOn: boolean;
    toggleChat: (personaId: string, mode?: 'context' | 'auto') => void;
  };
  /** Current virtual-studio layout. */
  layout: VirtualStudioLayoutId;
  onLayoutChange: (layout: VirtualStudioLayoutId) => void;
  /** Add an avatar to the scene (or cue it when already active). */
  onSelectAvatar: (persona: AvatarPersona) => void;
  /** Remove an avatar from the scene. */
  onRemoveAvatar: (personaId: string) => void;
  /** Cue one avatar as the speaker (switches between avatars). */
  onCueAvatar: (personaId: string) => void;
  /** Per-avatar audio change (fader / mute). */
  onAudioChange: (personaId: string, audio: AvatarAudioConfig) => void;
  /** Script text the director is drafting for the cued avatar. */
  scriptText: string;
  onScriptChange: (text: string) => void;
  /** Read the drafted script through the cued avatar's audio channel. */
  onSendScript: (personaId: string, scriptText: string) => void;
  /** Live-interview mode: avatar + guest side by side. */
  interviewMode: boolean;
  onInterviewToggle: (enabled: boolean) => void;
  /** Display name of the guest in the interview slot, when connected. */
  interviewGuestName?: string | null;
  /** Cue the guest (hands the interview to the human guest). */
  onCueGuest?: () => void;
}

export default function AvatarStudioPanel(props: AvatarStudioPanelProps) {
  const {
    personas,
    activeAvatars,
    providerStatus,
    providerName,
    loading,
    error,
    programAvatarIds,
    conversation,
    layout,
    onLayoutChange,
    onSelectAvatar,
    onRemoveAvatar,
    onCueAvatar,
    onAudioChange,
    scriptText,
    onScriptChange,
    onSendScript,
    interviewMode,
    onInterviewToggle,
    interviewGuestName,
    onCueGuest,
  } = props;

  // The cued avatar is the speaking one; fall back to the first active
  // avatar so the script box always has a target when avatars exist.
  const [cuedPersonaId, setCuedPersonaId] = useState<string | null>(null);
  const speaking = activeAvatars.find((a) => a.speaking);
  const cued = activeAvatars.find((a) => a.persona.id === cuedPersonaId) ?? speaking ?? activeAvatars[0] ?? null;
  const micOn = Boolean(cued && conversation?.micAnchorId === cued.persona.id);
  const chatOn = Boolean(cued && conversation?.chatAnchorId === cued.persona.id);
  const autoChatOn = chatOn && conversation?.autoChatOn;
  const chatContextOn = chatOn && !autoChatOn;

  const handleSelect = (persona: AvatarPersona) => {
    setCuedPersonaId(persona.id);
    onSelectAvatar(persona);
  };

  const handleCue = (personaId: string) => {
    setCuedPersonaId(personaId);
    onCueAvatar(personaId);
  };

  const providerNote = loading ? 'Checking anchor availability...' :
    providerStatus === 'not-configured' ? 'Ask your studio admin to enable Anam anchors.' :
    providerStatus === 'mock' ? 'Demo avatar feed' :
    `Choose an anchor to put their video and audio in the stream preview. Powered by ${providerName ?? 'Anam'}.`;

  return (
    <section aria-label="Virtual anchors" data-testid="avatar-studio-panel" className="bg-dark-800 border border-gray-700 rounded-lg p-4 space-y-4">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold text-white flex flex-none items-center gap-2">
          <Users size={16} /> Anchor controls
        </h2>
        <span className="text-xs text-gray-400" data-testid="avatar-provider-status">{providerNote}</span>
      </div>

      {error && <p role="alert" className="text-sm text-red-300">{error}</p>}
      {personas.length > 0 && (
      <div>
        <p className="text-xs font-medium text-gray-300 mb-2">Add anchor</p>
        <div className="flex flex-wrap gap-2">
          {personas.map((persona) => {
            const active = activeAvatars.some((a) => a.persona.id === persona.id);
            return (
              <button
                key={persona.id}
                type="button"
                onClick={() => handleSelect(persona)}
                aria-pressed={active}
                aria-label={`Add ${persona.name} to the scene`}
                className={`flex items-center gap-2 px-3 py-2 rounded-lg text-sm transition-all active:scale-95 ${
                  active ? 'bg-brand-600 text-white shadow-lg shadow-brand-900/50' : 'bg-gray-700 text-gray-200 hover:bg-gray-600'
                }`}
              >
                <span
                  className="w-6 h-6 rounded-full flex items-center justify-center text-[10px] font-bold text-white shrink-0"
                  style={{ backgroundColor: persona.color ?? '#4b5563' }}
                  aria-hidden="true"
                >
                  {persona.name.split(' ').map((w) => w[0]).join('').slice(0, 2)}
                </span>
                <span className="text-left leading-tight">
                  <span className="block font-medium">{persona.name}</span>
                  {persona.title && <span className="block text-[11px] opacity-80">{persona.title}</span>}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      )}

      {/* Active avatars: switching + per-avatar audio */}
      {activeAvatars.length > 0 && (
        <div>
          <p className="text-xs font-medium text-gray-300 mb-2">Connected and connecting</p>
          <ul className="space-y-2">
            {activeAvatars.map((avatar) => (
              <li
                key={avatar.persona.id}
                data-testid={`avatar-row-${avatar.persona.id}`}
                className={`flex items-center gap-3 p-2 rounded-lg border ${
                  avatar.speaking ? 'border-brand-500 bg-brand-900/30' : 'border-gray-700 bg-gray-800'
                }`}
              >
                <User size={16} className="text-gray-400 shrink-0" aria-hidden="true" />
                <button
                  type="button"
                  onClick={() => handleCue(avatar.persona.id)}
                  aria-label={`Cue ${avatar.persona.name} to speak`}
                  className="text-sm font-medium text-white text-left min-w-0 flex-1 truncate"
                >
                  {avatar.persona.name}
                  <span className="block text-[11px] text-gray-400 font-normal">
                    {!avatar.connected ? 'Connecting...' : programAvatarIds?.includes(avatar.persona.id)
                      ? 'In stream preview' : programAvatarIds ? 'Off stage' : 'Connected'}
                  </span>
                </button>
                {typeof avatar.level === 'number' && (
                  <span
                    className="w-16 h-2 rounded bg-gray-700 overflow-hidden shrink-0"
                    role="meter"
                    aria-label={`${avatar.persona.name} audio level`}
                    aria-valuenow={Math.round(avatar.level * 100)}
                    aria-valuemin={0}
                    aria-valuemax={100}
                  >
                    <span
                      className="block h-full bg-green-500"
                      style={{ width: `${Math.min(100, Math.max(0, avatar.level * 100))}%` }}
                    />
                  </span>
                )}
                <label className="flex items-center gap-1 text-gray-300 shrink-0">
                  <Volume2 size={14} aria-hidden="true" />
                  <span className="sr-only">{avatar.persona.name} volume</span>
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.05}
                    value={avatar.audio.volume}
                    aria-label={`${avatar.persona.name} volume`}
                    onChange={(e) =>
                      onAudioChange(avatar.persona.id, {
                        ...avatar.audio,
                        volume: Number(e.target.value),
                      })
                    }
                    className="w-20"
                  />
                </label>
                <button
                  type="button"
                  onClick={() =>
                    onAudioChange(avatar.persona.id, {
                      ...avatar.audio,
                      isMuted: !avatar.audio.isMuted,
                    })
                  }
                  aria-label={avatar.audio.isMuted ? `Unmute ${avatar.persona.name}` : `Mute ${avatar.persona.name}`}
                  aria-pressed={avatar.audio.isMuted}
                  className={`p-1.5 rounded ${avatar.audio.isMuted ? 'bg-red-600 text-white' : 'bg-gray-700 text-gray-200 hover:bg-gray-600'}`}
                >
                  {avatar.audio.isMuted ? <MicOff size={14} /> : <Mic size={14} />}
                </button>
                <button
                  type="button"
                  onClick={() => onRemoveAvatar(avatar.persona.id)}
                  aria-label={`Remove ${avatar.persona.name} from the scene`}
                  className="text-xs text-gray-400 hover:text-white px-1"
                >
                  Remove
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {conversation && cued?.connected && (
        <div className="space-y-2 rounded-lg border border-gray-700 px-3 py-2">
          <h3 className="text-sm font-medium text-white">Talk with {cued.persona.name}</h3>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              aria-pressed={micOn}
              onClick={() => conversation.toggleMicrophone(cued.persona.id)}
              className={`rounded-md px-2.5 py-1.5 text-xs font-medium ${micOn ? 'bg-brand-600 text-white' : 'bg-gray-700 text-gray-100'}`}
            >
              {micOn ? conversation.micStarting ? 'Cancel opening mic' : 'Turn anchor mic off' : 'Turn anchor mic on'}
            </button>
            <button
              type="button"
              aria-pressed={chatContextOn}
              onClick={() => conversation.toggleChat(cued.persona.id)}
              className={`rounded-md px-2.5 py-1.5 text-xs font-medium ${chatContextOn ? 'bg-brand-600 text-white' : 'bg-gray-700 text-gray-100'}`}
            >
              {chatContextOn ? 'Stop sharing live chat' : 'Share live chat'}
            </button>
            <button
              type="button"
              aria-pressed={Boolean(autoChatOn)}
              onClick={() => conversation.toggleChat(cued.persona.id, 'auto')}
              className={`rounded-md px-2.5 py-1.5 text-xs font-medium ${autoChatOn ? 'bg-brand-600 text-white' : 'bg-gray-700 text-gray-100'}`}
            >
              {autoChatOn ? 'Stop spoken chat replies' : 'Auto-answer chat aloud'}
            </button>
          </div>
          {micOn && !conversation.micStarting && (
            <p role="status" className="text-xs text-gray-300">
              {conversation.micHeard ? 'Anam detected your speech.' : 'Anchor mic on. Say something to test it.'}
            </p>
          )}
          <p className="text-xs text-gray-400">
            These controls send your mic audio and visible public comments with viewer names to Anam.
            Auto-answer speaks in the show while this anchor is on air.
          </p>
        </div>
      )}

      {/* Virtual-studio layout */}
      <div>
        <p className="text-xs font-medium text-gray-300 mb-2">Studio layout</p>
        <div className="flex flex-wrap gap-2" role="group" aria-label="Virtual studio layout">
          {VIRTUAL_STUDIO_LAYOUTS.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => onLayoutChange(item.id)}
              aria-pressed={layout === item.id}
              aria-label={`${item.label} layout`}
              title={item.description}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-all active:scale-95 ${
                layout === item.id ? 'bg-brand-600 text-white' : 'bg-gray-700 text-gray-200 hover:bg-gray-600'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>

      {/* Script feed to the teleprompter */}
      <div>
        <label htmlFor="avatar-script" className="text-xs font-medium text-gray-300 mb-2 block">
          Script for {cued ? cued.persona.name : 'the cued avatar'}
        </label>
        <textarea
          id="avatar-script"
          value={scriptText}
          onChange={(e) => onScriptChange(e.target.value)}
          rows={3}
          placeholder="Type what the anchor should say."
          className="w-full bg-gray-900 border border-gray-700 rounded-lg p-2 text-sm text-white placeholder-gray-500"
        />
        <button
          type="button"
          disabled={!cued || !cued.connected || scriptText.trim().length === 0 || Boolean(programAvatarIds && !programAvatarIds.includes(cued.persona.id))}
          onClick={() => cued && onSendScript(cued.persona.id, scriptText)}
          className="mt-2 px-3 py-1.5 rounded-lg text-xs font-medium bg-brand-600 text-white disabled:opacity-40 disabled:cursor-not-allowed hover:bg-brand-500"
        >
          Read script aloud
        </button>
      </div>

      {/* Live-interview mode: avatar + guest side by side */}
      <div className="border-t border-gray-700 pt-3">
        <label className="flex items-center gap-2 text-sm text-white cursor-pointer">
          <input
            type="checkbox"
            checked={interviewMode}
            onChange={(e) => onInterviewToggle(e.target.checked)}
            aria-label="Live interview mode"
          />
          Live interview mode (avatar + guest side by side)
        </label>
        {interviewMode && (
          <div className="mt-2 flex items-center gap-2 text-sm">
            <span className="text-gray-300">
              Guest: {interviewGuestName ? interviewGuestName : 'no guest connected — admit one from the guest flow'}
            </span>
            {interviewGuestName && onCueGuest && (
              <button
                type="button"
                onClick={onCueGuest}
                className="px-3 py-1.5 rounded-lg text-xs font-medium bg-gray-700 text-gray-200 hover:bg-gray-600"
              >
                Cue guest
              </button>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
