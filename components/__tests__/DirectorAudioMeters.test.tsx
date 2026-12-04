import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import React from 'react';
import DirectorAudioMeters, { buildDirectorMeterChannels } from '../DirectorAudioMeters';
import type { AudioLevels } from '../../hooks/useAudioPipeline';

const levels: AudioLevels = { mic: 0.5, screen: 0.1, music: 0.25, video: 0, master: 0.8 };

describe('buildDirectorMeterChannels', () => {
  it('maps pipeline levels to master/mic/music/video/screen channels', () => {
    const channels = buildDirectorMeterChannels(levels);
    expect(channels.map((c) => c.id)).toEqual(['master', 'mic', 'music', 'video', 'screen']);
    expect(channels.find((c) => c.id === 'mic')?.level).toBe(0.5);
    expect(channels.find((c) => c.id === 'master')?.level).toBe(0.8);
  });

  it('marks the mic muted without hiding its level', () => {
    const channels = buildDirectorMeterChannels(levels, [], true);
    const mic = channels.find((c) => c.id === 'mic');
    expect(mic?.muted).toBe(true);
    expect(mic?.level).toBe(0.5);
  });

  it('treats missing levels as silence', () => {
    const partial = { mic: 0.4 } as AudioLevels;
    const channels = buildDirectorMeterChannels(partial);
    expect(channels.find((c) => c.id === 'master')?.level).toBe(0);
    expect(channels.find((c) => c.id === 'screen')?.level).toBe(0);
  });

  it('appends extra channels after the core five', () => {
    const channels = buildDirectorMeterChannels(levels, [
      { id: 'guest:1', label: 'Guest', level: 0.3 },
    ]);
    expect(channels).toHaveLength(6);
    expect(channels[5].id).toBe('guest:1');
  });
});

describe('DirectorAudioMeters', () => {
  it('renders a meter per channel with live values', () => {
    render(<DirectorAudioMeters levels={levels} />);
    expect(screen.getByTestId('director-audio-meters')).toBeInTheDocument();
    expect(screen.getByRole('meter', { name: 'Mic level' })).toHaveAttribute('aria-valuenow', '50');
    expect(screen.getByRole('meter', { name: 'Master level' })).toHaveAttribute(
      'aria-valuenow',
      '80',
    );
    expect(screen.getByRole('meter', { name: 'Video level' })).toHaveAttribute('aria-valuenow', '0');
  });

  it('labels a muted mic instead of showing a dead bar', () => {
    render(<DirectorAudioMeters levels={levels} micMuted />);
    expect(screen.getByText('Mic · MUTE')).toBeInTheDocument();
  });

  it('clamps out-of-range levels to the meter', () => {
    render(<DirectorAudioMeters levels={{ ...levels, master: 1.6, mic: -0.2 }} />);
    expect(screen.getByRole('meter', { name: 'Master level' })).toHaveAttribute(
      'aria-valuenow',
      '100',
    );
    expect(screen.getByRole('meter', { name: 'Mic level' })).toHaveAttribute('aria-valuenow', '0');
  });
});
