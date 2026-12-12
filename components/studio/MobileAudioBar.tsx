/**
 * MobileAudioBar — the phone's audio surface.
 *
 * Why this exists: the full AudioMixer only rendered in the desktop
 * column, so on a phone in portrait the studio had no meters, no listen
 * control and no mute at all. Rotating the phone widened the viewport past
 * the 768px breakpoint and "revealed" the desktop layout, which is why the
 * mixer could only be seen sideways. This bar is always on screen under
 * the stage, in portrait, with no rotation and no drawer.
 *
 * What it does:
 * - Master level is visible at all times (the thing you watch while live).
 * - "Sound" is the local listen switch: anchors, guests, music and video
 *   are audible on the phone speaker; the mic is excluded so it cannot
 *   feed back.
 * - "Headphones" is the full program monitor, including your own mic. It
 *   is off by default because it howls on a speaker.
 * - Expanding shows one row per channel so a dead anchor or a muted guest
 *   is obvious without hunting through panels.
 */
import { FC, useState } from 'react';
import { ChevronDown, ChevronUp, Headphones, Mic, MicOff, Volume2, VolumeX } from 'lucide-react';
import type { AudioLevels } from '../../hooks/useAudioPipeline';

export interface MobileMeterChannel {
  id: string;
  label: string;
  level: number;
  muted?: boolean;
}

interface MobileAudioBarProps {
  levels: AudioLevels;
  micMuted: boolean;
  onMicMuteToggle: () => void;
  localListenEnabled: boolean;
  onLocalListenToggle: () => void;
  audienceMonitorEnabled: boolean;
  onAudienceMonitorToggle: () => void;
  sceneVideoLevel?: number;
  guestChannels?: MobileMeterChannel[];
  avatarChannels?: MobileMeterChannel[];
  /** Start expanded — useful on a tablet-sized phone viewport. */
  defaultExpanded?: boolean;
}

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

const zoneClass = (level: number) => {
  if (level >= 0.9) return 'bg-red-500';
  if (level >= 0.7) return 'bg-amber-400';
  return 'bg-green-500';
};

/** Channel rows shown when the bar is expanded. Exported for tests. */
export const buildMobileMeterChannels = (
  levels: AudioLevels,
  options: {
    micMuted?: boolean;
    sceneVideoLevel?: number;
    guestChannels?: MobileMeterChannel[];
    avatarChannels?: MobileMeterChannel[];
  } = {},
): MobileMeterChannel[] => {
  const { micMuted = false, sceneVideoLevel = 0, guestChannels = [], avatarChannels = [] } = options;
  return [
    { id: 'mic', label: 'Mic', level: levels.mic ?? 0, muted: micMuted },
    ...avatarChannels,
    ...guestChannels,
    { id: 'music', label: 'Music', level: levels.music ?? 0 },
    { id: 'video', label: 'Video', level: levels.video ?? 0 },
    { id: 'screen', label: 'Screen', level: levels.screen ?? 0 },
    ...(sceneVideoLevel > 0
      ? [{ id: 'scene-video', label: 'Scene', level: sceneVideoLevel }]
      : []),
  ];
};

const ChannelRow: FC<{ channel: MobileMeterChannel }> = ({ channel }) => {
  const level = clamp01(channel.level);
  return (
    <div className="flex items-center gap-2" data-testid={`mobile-meter-${channel.id}`}>
      <span
        className={`w-16 shrink-0 truncate text-[10px] font-bold uppercase tracking-wide ${
          channel.muted ? 'text-red-400' : 'text-gray-400'
        }`}
      >
        {channel.label}
      </span>
      <div
        role="meter"
        aria-label={`${channel.label} level`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(level * 100)}
        className={`relative h-2.5 flex-1 overflow-hidden rounded-sm bg-gray-800 ${
          channel.muted ? 'opacity-40' : ''
        }`}
      >
        <div
          className={`absolute inset-y-0 left-0 ${zoneClass(level)} transition-[width] duration-100`}
          style={{ width: `${level * 100}%` }}
        />
        <div className="absolute inset-y-0 left-[70%] w-px bg-gray-950/70" />
      </div>
      <span className="w-7 shrink-0 text-right font-mono text-[10px] tabular-nums text-gray-500">
        {Math.round(level * 100)}
      </span>
    </div>
  );
};

const MobileAudioBar: FC<MobileAudioBarProps> = ({
  levels,
  micMuted,
  onMicMuteToggle,
  localListenEnabled,
  onLocalListenToggle,
  audienceMonitorEnabled,
  onAudienceMonitorToggle,
  sceneVideoLevel = 0,
  guestChannels = [],
  avatarChannels = [],
  defaultExpanded = false,
}) => {
  const [expanded, setExpanded] = useState(defaultExpanded);
  const master = clamp01(levels.master ?? 0);
  const channels = buildMobileMeterChannels(levels, {
    micMuted,
    sceneVideoLevel,
    guestChannels,
    avatarChannels,
  });

  return (
    <section
      aria-label="Studio audio"
      data-testid="mobile-audio-bar"
      className="sticky top-0 z-20 -mx-1 rounded-xl border border-gray-800 bg-dark-900/95 px-3 py-2 backdrop-blur"
    >
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={onLocalListenToggle}
          aria-pressed={localListenEnabled}
          aria-label={localListenEnabled ? 'Turn studio sound off' : 'Turn studio sound on'}
          className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border transition-colors active:scale-95 ${
            localListenEnabled
              ? 'border-brand-500 bg-brand-500/20 text-brand-400'
              : 'border-gray-700 bg-dark-950 text-gray-500'
          }`}
        >
          {localListenEnabled ? <Volume2 size={18} /> : <VolumeX size={18} />}
        </button>

        <div className="min-w-0 flex-1">
          <div className="mb-1 flex items-baseline justify-between">
            <span className="text-[10px] font-bold uppercase tracking-wider text-gray-400">
              {localListenEnabled ? 'Sound on' : 'Sound off'}
            </span>
            <span className="font-mono text-[10px] tabular-nums text-gray-500">
              {Math.round(master * 100)}
            </span>
          </div>
          <div
            role="meter"
            aria-label="Master level"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(master * 100)}
            className="relative h-3 w-full overflow-hidden rounded-sm bg-gray-800"
          >
            <div
              className={`absolute inset-y-0 left-0 ${zoneClass(master)} transition-[width] duration-100`}
              style={{ width: `${master * 100}%` }}
            />
            <div className="absolute inset-y-0 left-[70%] w-px bg-gray-950/70" />
          </div>
        </div>

        <button
          type="button"
          onClick={onMicMuteToggle}
          aria-pressed={micMuted}
          aria-label={micMuted ? 'Unmute microphone' : 'Mute microphone'}
          className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border transition-colors active:scale-95 ${
            micMuted
              ? 'border-red-500 bg-red-600/20 text-red-400'
              : 'border-gray-700 bg-dark-950 text-gray-300'
          }`}
        >
          {micMuted ? <MicOff size={18} /> : <Mic size={18} />}
        </button>

        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          aria-expanded={expanded}
          aria-label={expanded ? 'Hide audio channels' : 'Show audio channels'}
          className="flex h-10 w-8 shrink-0 items-center justify-center rounded-lg border border-gray-700 bg-dark-950 text-gray-400 active:scale-95"
        >
          {expanded ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
        </button>
      </div>

      {expanded && (
        <div className="mt-2 space-y-1.5 border-t border-gray-800 pt-2">
          {channels.map((channel) => (
            <ChannelRow key={channel.id} channel={channel} />
          ))}
          <button
            type="button"
            onClick={onAudienceMonitorToggle}
            aria-pressed={audienceMonitorEnabled}
            className={`mt-1 flex w-full items-center justify-center gap-2 rounded-lg border px-3 py-2 text-[11px] font-semibold transition-colors active:scale-95 ${
              audienceMonitorEnabled
                ? 'border-yellow-500 bg-yellow-500/15 text-yellow-300'
                : 'border-gray-700 bg-dark-950 text-gray-400'
            }`}
          >
            <Headphones size={14} />
            {audienceMonitorEnabled ? 'Program monitor on' : 'Hear program (headphones)'}
          </button>
          {audienceMonitorEnabled && (
            <p className="text-[10px] leading-snug text-yellow-300/80">
              Use headphones. On the phone speaker this feeds your mic back.
            </p>
          )}
        </div>
      )}
    </section>
  );
};

export default MobileAudioBar;
