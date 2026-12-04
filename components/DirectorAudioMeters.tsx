/**
 * DirectorAudioMeters — the persistent audio strip at the foot of Director
 * Mode. It renders the live levels the Phase 1 audio pipeline already
 * produces (hooks/useAudioPipeline `levels`, ~10 updates/second) as
 * horizontal bars; it owns no audio itself.
 *
 * Levels are 0..1 RMS. Colour zones: green below 0.7, amber to 0.9, red
 * above (hot / clipping). A muted channel keeps its bar visible but dimmed
 * and labelled, so a muted mic is obvious at a glance instead of looking
 * dead.
 */
import React from 'react';
import type { AudioLevels } from '../hooks/useAudioPipeline';

export interface DirectorMeterChannel {
  id: string;
  label: string;
  level: number;
  muted?: boolean;
}

interface DirectorAudioMetersProps {
  levels: AudioLevels;
  micMuted?: boolean;
  /** Extra channels (guests, scene video) rendered after the core four. */
  extraChannels?: DirectorMeterChannel[];
}

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

const zoneClass = (level: number) => {
  if (level >= 0.9) return 'bg-red-500';
  if (level >= 0.7) return 'bg-amber-400';
  return 'bg-green-500';
};

const Meter: React.FC<{ channel: DirectorMeterChannel }> = ({ channel }) => {
  const level = clamp01(channel.level);
  return (
    <div className="flex items-center gap-2 min-w-0" data-testid={`director-meter-${channel.id}`}>
      <span
        className={`w-12 shrink-0 text-[10px] font-bold uppercase tracking-wider text-right ${
          channel.muted ? 'text-red-400' : 'text-gray-400'
        }`}
      >
        {channel.muted ? `${channel.label} · MUTE` : channel.label}
      </span>
      <div
        role="meter"
        aria-label={`${channel.label} level`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(level * 100)}
        className={`relative flex-1 h-3 rounded-sm bg-gray-800 overflow-hidden ${
          channel.muted ? 'opacity-40' : ''
        }`}
      >
        <div
          className={`absolute inset-y-0 left-0 ${zoneClass(level)} transition-[width] duration-100`}
          style={{ width: `${level * 100}%` }}
        />
        {/* -6 dB-ish mark: the level a healthy voice should stay under. */}
        <div className="absolute inset-y-0 left-[70%] w-px bg-gray-950/70" />
      </div>
      <span className="w-8 shrink-0 text-[10px] font-mono text-gray-500 text-right tabular-nums">
        {Math.round(level * 100)}
      </span>
    </div>
  );
};

/**
 * Build the channel list Director Mode shows. Exported for tests: the
 * mapping from pipeline levels to meter channels is the behaviour worth
 * pinning, not the bar markup.
 */
export const buildDirectorMeterChannels = (
  levels: AudioLevels,
  extraChannels: DirectorMeterChannel[] = [],
  micMuted = false,
): DirectorMeterChannel[] => [
  { id: 'master', label: 'Master', level: levels.master ?? 0 },
  { id: 'mic', label: 'Mic', level: levels.mic ?? 0, muted: micMuted },
  { id: 'music', label: 'Music', level: levels.music ?? 0 },
  { id: 'video', label: 'Video', level: levels.video ?? 0 },
  { id: 'screen', label: 'Screen', level: levels.screen ?? 0 },
  ...extraChannels,
];

const DirectorAudioMeters: React.FC<DirectorAudioMetersProps> = ({
  levels,
  micMuted = false,
  extraChannels = [],
}) => {
  const channels = buildDirectorMeterChannels(levels, extraChannels, micMuted);
  return (
    <div
      className="flex flex-col gap-1.5 w-full"
      aria-label="Audio levels"
      data-testid="director-audio-meters"
    >
      {channels.map((channel) => (
        <Meter key={channel.id} channel={channel} />
      ))}
    </div>
  );
};

export default DirectorAudioMeters;
