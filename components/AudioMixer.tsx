import { FC, ReactNode, useEffect, useState } from 'react';
import { Headphones, Mic, MicOff, Music, Film, Volume2, VolumeX, Monitor } from 'lucide-react';

export interface GuestMixerChannel {
  id: string;
  name: string;
  level: number;
  muted?: boolean;
  onMuteToggle?: () => void;
  /** Per-guest fader, 0–1 (Phase 2, item 9). */
  volume?: number;
  onVolumeChange?: (volume: number) => void;
}

interface AudioMixerProps {
  micVolume: number;
  musicVolume: number;
  videoVolume: number;
  screenVolume?: number;
  onMicVolumeChange: (val: number) => void;
  onMusicVolumeChange: (val: number) => void;
  onVideoVolumeChange: (val: number) => void;
  onScreenVolumeChange?: (val: number) => void;
  micLevel?: number;
  musicLevel?: number;
  videoLevel?: number;
  screenLevel?: number;
  masterLevel?: number;
  sceneVideoLevel?: number;
  isMicMuted?: boolean;
  onMicMuteToggle?: () => void;
  musicMuted?: boolean;
  onMusicMuteToggle?: () => void;
  videoMuted?: boolean;
  onVideoMuteToggle?: () => void;
  screenMuted?: boolean;
  onScreenMuteToggle?: () => void;
  musicSolo?: boolean;
  onMusicSoloToggle?: () => void;
  videoSolo?: boolean;
  onVideoSoloToggle?: () => void;
  screenSolo?: boolean;
  onScreenSoloToggle?: () => void;
  duckingEnabled?: boolean;
  onDuckingToggle?: () => void;
  guestChannels?: GuestMixerChannel[];
  audienceMonitorEnabled?: boolean;
  onAudienceMonitorToggle?: () => void;
}

const LevelMeter: FC<{ level: number; color: string }> = ({ level, color }) => {
  const normalizedLevel = Math.min(Math.max(level, 0), 1);
  const displayWidth = Math.pow(normalizedLevel, 0.7) * 100;
  return (
    <div className="h-1.5 w-full bg-gray-700 rounded overflow-hidden mt-1">
      <div className={`h-full ${color} transition-all duration-75`} style={{ width: `${displayWidth}%` }} />
    </div>
  );
};

const AudioMixer: FC<AudioMixerProps> = ({
  micVolume,
  musicVolume,
  videoVolume,
  screenVolume = 0.8,
  onMicVolumeChange,
  onMusicVolumeChange,
  onVideoVolumeChange,
  onScreenVolumeChange,
  micLevel = 0,
  musicLevel = 0,
  videoLevel = 0,
  screenLevel = 0,
  masterLevel = 0,
  sceneVideoLevel = 0,
  isMicMuted = false,
  onMicMuteToggle,
  musicMuted = false,
  onMusicMuteToggle,
  videoMuted = false,
  onVideoMuteToggle,
  screenMuted = false,
  onScreenMuteToggle,
  musicSolo = false,
  onMusicSoloToggle,
  videoSolo = false,
  onVideoSoloToggle,
  screenSolo = false,
  onScreenSoloToggle,
  duckingEnabled = true,
  onDuckingToggle,
  guestChannels = [],
  audienceMonitorEnabled,
  onAudienceMonitorToggle,
}) => {
  const [globalMonitorEnabled, setGlobalMonitorEnabled] = useState(
    () => Boolean(typeof window !== 'undefined' && window.__chatscreamAudienceMonitorEnabled),
  );

  useEffect(() => {
    const handler = (event: Event) => {
      const custom = event as CustomEvent<boolean>;
      setGlobalMonitorEnabled(Boolean(custom.detail));
    };
    window.addEventListener('chatscream-audience-monitor', handler);
    return () => window.removeEventListener('chatscream-audience-monitor', handler);
  }, []);

  const effectiveMonitorEnabled = audienceMonitorEnabled ?? globalMonitorEnabled;
  const toggleMonitor = onAudienceMonitorToggle || (() => {
    window.__chatscreamToggleAudienceMonitor?.();
  });

  const renderSlider = (
    label: string,
    icon: ReactNode,
    mutedIcon: ReactNode | null,
    value: number,
    onChange: (val: number) => void,
    colorClass: string,
    levelColorClass: string,
    level: number,
    isMuted?: boolean,
    onMuteToggle?: () => void,
    isSolo?: boolean,
    onSoloToggle?: () => void,
  ) => (
    <div className="flex items-center gap-3 mb-4 last:mb-0">
      {onMuteToggle ? (
        <button
          onClick={onMuteToggle}
          className={`p-2 rounded-lg transition-all ${
            isMuted
              ? 'bg-red-500/20 text-red-400 hover:bg-red-500/30'
              : value === 0
                ? 'bg-gray-700 text-gray-400'
                : `${colorClass} hover:opacity-80`
          }`}
          title={isMuted ? `Turn ${label} on` : `Mute ${label}`}
        >
          {isMuted ? mutedIcon : value === 0 ? <VolumeX size={16} /> : icon}
        </button>
      ) : (
        <div className={`p-2 rounded-lg ${value === 0 ? 'bg-gray-700 text-gray-400' : colorClass}`}>
          {value === 0 ? <VolumeX size={16} /> : icon}
        </div>
      )}

      <div className="flex-1">
        <div className="flex justify-between text-xs text-gray-400 mb-1 font-semibold">
          <span className={isMuted ? 'text-red-400' : ''}>
            {label}
            {isMuted ? ' (Muted)' : ''}
            {isSolo ? ' (Solo)' : ''}
          </span>
          <span className="flex items-center gap-2">
            {onSoloToggle && (
              <button
                type="button"
                onClick={onSoloToggle}
                aria-pressed={isSolo}
                title={isSolo ? `Unsolo ${label}` : `Solo ${label} (silences other channels)`}
                className={`rounded px-1.5 py-0.5 text-[10px] font-bold tracking-wide transition-all ${
                  isSolo
                    ? 'bg-yellow-500 text-black'
                    : 'bg-gray-700 text-gray-400 hover:bg-gray-600 hover:text-gray-200'
                }`}
              >
                SOLO
              </button>
            )}
            <span>{Math.round(value * 100)}%</span>
          </span>
        </div>
        <input
          type="range"
          min="0"
          max="1"
          step="0.05"
          value={value}
          onChange={(e) => onChange(parseFloat(e.target.value))}
          disabled={isMuted}
          className={`w-full h-1.5 bg-gray-700 rounded-lg appearance-none cursor-pointer accent-brand-500 ${
            isMuted ? 'opacity-50 cursor-not-allowed' : ''
          }`}
        />
        <LevelMeter level={isMuted ? 0 : level} color={levelColorClass} />
      </div>
    </div>
  );

  const programAudioActive = musicLevel > 0.01 || videoLevel > 0.01 || screenLevel > 0.01;

  return (
    <div className="bg-dark-800 p-4 rounded-lg border border-gray-700 w-72 shadow-xl">
      <h3 className="text-xs font-bold text-gray-400 uppercase mb-3 flex items-center gap-2">
        <Volume2 size={14} /> Audience Audio
      </h3>

      {onMicMuteToggle && (
        <button
          type="button"
          onClick={onMicMuteToggle}
          className={`w-full mb-3 rounded-xl border px-4 py-3 flex items-center justify-between font-bold transition-all ${
            isMicMuted
              ? 'bg-red-950/40 border-red-700/60 text-red-300 hover:bg-red-900/50'
              : 'bg-green-950/40 border-green-600/60 text-green-300 hover:bg-green-900/50'
          }`}
          aria-pressed={!isMicMuted}
        >
          <span className="flex items-center gap-2">
            {isMicMuted ? <MicOff size={20} /> : <Mic size={20} />}
            Audience Mic
          </span>
          <span className="text-xs tracking-wider">{isMicMuted ? 'MUTED' : 'LIVE'}</span>
        </button>
      )}

      <button
        type="button"
        onClick={toggleMonitor}
        className={`w-full mb-3 rounded-xl border px-4 py-3 flex items-center justify-between font-bold transition-all ${
          effectiveMonitorEnabled
            ? 'bg-cyan-950/50 border-cyan-500/70 text-cyan-200'
            : 'bg-gray-900 border-gray-700 text-gray-300 hover:border-cyan-500/60'
        }`}
        aria-pressed={effectiveMonitorEnabled}
        title="Monitor the exact pre-relay audience audio mix with minimum local latency. Headphones strongly recommended."
      >
        <span className="flex items-center gap-2">
          <Headphones size={20} /> Live Monitor
        </span>
        <span className="text-xs tracking-wider">{effectiveMonitorEnabled ? 'HEARING MIX' : 'OFF'}</span>
      </button>

      {onDuckingToggle && (
        <button
          type="button"
          onClick={onDuckingToggle}
          className={`w-full mb-3 rounded-xl border px-4 py-2.5 flex items-center justify-between font-bold text-xs transition-all ${
            duckingEnabled
              ? 'bg-indigo-950/50 border-indigo-500/60 text-indigo-200'
              : 'bg-gray-900 border-gray-700 text-gray-400 hover:border-indigo-500/50'
          }`}
          aria-pressed={duckingEnabled}
          title="While you speak, music, video and screen audio automatically duck to 20% so your voice stays on top."
        >
          <span>Music Ducking</span>
          <span className="tracking-wider">{duckingEnabled ? 'ON' : 'OFF'}</span>
        </button>
      )}

      <p className="text-[11px] leading-4 text-gray-400 mb-4">
        {effectiveMonitorEnabled
          ? 'You are hearing the outgoing audience mix before internet/platform delay. Use headphones to avoid feedback.'
          : isMicMuted
            ? 'Your microphone and nearby background sound are excluded. Screen-share, video and music audio stay independent.'
            : 'Your microphone is being mixed into what the audience hears.'}
      </p>

      {renderSlider(
        'Mic level to audience',
        <Mic size={16} />,
        <MicOff size={16} />,
        micVolume,
        onMicVolumeChange,
        'bg-green-500/20 text-green-400',
        'bg-gradient-to-r from-green-500 to-green-400',
        micLevel,
        isMicMuted,
        onMicMuteToggle,
      )}

      {renderSlider(
        'Video / Program Audio',
        <Film size={16} />,
        null,
        videoVolume,
        onVideoVolumeChange,
        'bg-blue-500/20 text-blue-500',
        'bg-gradient-to-r from-blue-500 to-blue-400',
        Math.max(videoLevel, sceneVideoLevel),
        videoMuted,
        onVideoMuteToggle,
        videoSolo,
        onVideoSoloToggle,
      )}

      {renderSlider(
        'Music / SFX',
        <Music size={16} />,
        null,
        musicVolume,
        onMusicVolumeChange,
        'bg-purple-500/20 text-purple-500',
        'bg-gradient-to-r from-purple-500 to-purple-400',
        musicLevel,
        musicMuted,
        onMusicMuteToggle,
        musicSolo,
        onMusicSoloToggle,
      )}

      {onScreenVolumeChange &&
        renderSlider(
          'Screen Share Audio',
          <Monitor size={16} />,
          null,
          screenVolume,
          onScreenVolumeChange,
          'bg-orange-500/20 text-orange-400',
          'bg-gradient-to-r from-orange-500 to-orange-400',
          screenLevel,
          screenMuted,
          onScreenMuteToggle,
          screenSolo,
          onScreenSoloToggle,
        )}

      {guestChannels.length > 0 && (
        <div className="mt-4 pt-3 border-t border-gray-700">
          <p className="text-xs font-bold text-gray-400 uppercase mb-2">Guests</p>
          {guestChannels.map((g) => (
            <div key={g.id} className="flex items-center gap-3 mb-3 last:mb-0">
              <div className="flex-1">
                <div className="flex justify-between text-xs text-gray-400 mb-1 font-semibold">
                  <span className={g.muted ? 'text-red-400' : ''}>{g.name}</span>
                  {g.onMuteToggle && (
                    <button
                      type="button"
                      onClick={g.onMuteToggle}
                      className={`rounded px-1.5 py-0.5 text-[10px] font-bold tracking-wide ${
                        g.muted ? 'bg-red-500/20 text-red-400' : 'bg-gray-700 text-gray-400 hover:bg-gray-600'
                      }`}
                    >
                      {g.muted ? 'MUTED' : 'MUTE'}
                    </button>
                  )}
                </div>
                <LevelMeter level={g.muted ? 0 : g.level} color="bg-gradient-to-r from-teal-500 to-teal-400" />
                {g.onVolumeChange && (
                  <div className="flex items-center gap-2 mt-1">
                    <span className="text-[10px] text-gray-500 font-semibold">VOL</span>
                    <input
                      type="range"
                      min={0}
                      max={1}
                      step={0.01}
                      value={g.volume ?? 0.8}
                      onChange={(e) => g.onVolumeChange?.(Number(e.target.value))}
                      className="flex-1 h-1 accent-teal-400"
                      aria-label={`${g.name} volume`}
                    />
                    <span className="text-[10px] text-gray-500 w-7 text-right">
                      {Math.round((g.volume ?? 0.8) * 100)}%
                    </span>
                  </div>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      <div className="mt-4 pt-3 border-t border-gray-700">
        <div className="flex justify-between text-xs text-gray-400 mb-1 font-semibold">
          <span>Master (post-limiter)</span>
          <span>{Math.round(masterLevel * 100)}%</span>
        </div>
        <LevelMeter level={masterLevel} color="bg-gradient-to-r from-red-500 via-yellow-400 to-green-400" />
      </div>

      <div className="mt-4 pt-3 border-t border-gray-700 text-xs flex items-center justify-between">
        <span className="text-gray-500">Audience hears</span>
        <span className="text-gray-300">
          {!isMicMuted && micLevel > 0.01 ? 'Mic + program' : programAudioActive ? 'Program only' : 'Silence'}
        </span>
      </div>
    </div>
  );
};

export default AudioMixer;
