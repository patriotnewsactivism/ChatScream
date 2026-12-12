/**
 * MobileAudioBar tests — the phone's always-on audio surface.
 *
 * Proves the two things the phone layout got wrong before: the master
 * meter is on screen without expanding anything (no rotation, no drawer),
 * and the local sound / mic controls are reachable in portrait. Channel
 * rows and the headphone monitor sit behind the chevron.
 */
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import MobileAudioBar, { buildMobileMeterChannels } from '../studio/MobileAudioBar';

const levels = { mic: 0.2, screen: 0, music: 0.4, video: 0, master: 0.55 };

const renderBar = (overrides: Partial<React.ComponentProps<typeof MobileAudioBar>> = {}) =>
  render(
    <MobileAudioBar
      levels={levels}
      micMuted={false}
      onMicMuteToggle={vi.fn()}
      localListenEnabled
      onLocalListenToggle={vi.fn()}
      audienceMonitorEnabled={false}
      onAudienceMonitorToggle={vi.fn()}
      {...overrides}
    />,
  );

describe('MobileAudioBar', () => {
  it('shows the master level without expanding or rotating', () => {
    renderBar();
    const master = screen.getByRole('meter', { name: 'Master level' });
    expect(master.getAttribute('aria-valuenow')).toBe('55');
    expect(screen.getByText('Sound on')).toBeTruthy();
  });

  it('toggles local sound and the mic from the bar', () => {
    const onLocalListenToggle = vi.fn();
    const onMicMuteToggle = vi.fn();
    renderBar({ onLocalListenToggle, onMicMuteToggle });

    fireEvent.click(screen.getByRole('button', { name: 'Turn studio sound off' }));
    expect(onLocalListenToggle).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Mute microphone' }));
    expect(onMicMuteToggle).toHaveBeenCalledTimes(1);
  });

  it('lists every channel once expanded, including anchors and guests', () => {
    renderBar({
      avatarChannels: [{ id: 'avatar-1', label: 'Marcus', level: 0.8 }],
      guestChannels: [{ id: 'guest-1', label: 'Ann', level: 0.1, muted: true }],
      micMuted: true,
    });

    expect(screen.queryByTestId('mobile-meter-mic')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Show audio channels' }));

    expect(screen.getByTestId('mobile-meter-mic')).toBeTruthy();
    expect(screen.getByTestId('mobile-meter-avatar-1')).toBeTruthy();
    expect(screen.getByTestId('mobile-meter-guest-1')).toBeTruthy();
    expect(screen.getByRole('meter', { name: 'Marcus level' }).getAttribute('aria-valuenow')).toBe('80');
    expect(screen.getByText('Marcus')).toBeTruthy();
  });

  it('offers the headphone monitor with its feedback warning', () => {
    const onAudienceMonitorToggle = vi.fn();
    renderBar({ audienceMonitorEnabled: false, onAudienceMonitorToggle });
    fireEvent.click(screen.getByRole('button', { name: 'Show audio channels' }));

    fireEvent.click(screen.getByRole('button', { name: /Hear program/ }));
    expect(onAudienceMonitorToggle).toHaveBeenCalledTimes(1);
  });

  it('builds channels in a stable order with the mic first', () => {
    const channels = buildMobileMeterChannels(levels, {
      micMuted: true,
      avatarChannels: [{ id: 'avatar-1', label: 'Marcus', level: 0.8 }],
      guestChannels: [{ id: 'guest-1', label: 'Ann', level: 0.1 }],
      sceneVideoLevel: 0.3,
    });
    expect(channels.map((c) => c.id)).toEqual([
      'mic',
      'avatar-1',
      'guest-1',
      'music',
      'video',
      'screen',
      'scene-video',
    ]);
    expect(channels[0].muted).toBe(true);
  });
});
