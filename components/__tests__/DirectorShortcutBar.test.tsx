import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import React from 'react';
import DirectorShortcutBar from '../DirectorShortcutBar';
import { createDefaultDirectorShortcuts, assignShortcutScene } from '../../services/directorShortcuts';
import type { Scene } from '../../types';

const scene = (id: string, name: string): Scene => ({ id, name, sources: [] });
const scenes = [scene('cam', 'Camera Only'), scene('brb', 'BRB')];

const bound = assignShortcutScene(
  assignShortcutScene(createDefaultDirectorShortcuts(), 'slot-1', scenes[0]),
  'slot-2',
  scenes[1],
);

const baseProps = {
  shortcuts: bound,
  scenes,
  previewSceneId: 'brb' as string | null,
  programSceneId: 'cam' as string | null,
  locked: false,
  tapMode: 'preview-first' as const,
  editing: false,
  isMicMuted: false,
  onToggleEditing: vi.fn(),
  onAssignSlot: vi.fn(),
  onClearSlot: vi.fn(),
  onTapSlot: vi.fn(),
  onTake: vi.fn(),
  onToggleMic: vi.fn(),
  onSaveClip: vi.fn(),
  onAddMarker: vi.fn(),
  onLockedTap: vi.fn(),
};

describe('DirectorShortcutBar', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('shows bound scene names and empty slots', () => {
    render(<DirectorShortcutBar {...baseProps} />);
    expect(screen.getByRole('button', { name: 'Shortcut: Camera Only' })).toHaveTextContent('On air');
    expect(screen.getByRole('button', { name: 'Shortcut: BRB' })).toHaveTextContent('Preview');
    expect(screen.getByRole('button', { name: 'Empty shortcut slot 3' })).toBeDisabled();
  });

  it('tapping a bound slot reports the shortcut; tapping empty does nothing', () => {
    const onTapSlot = vi.fn();
    render(<DirectorShortcutBar {...baseProps} onTapSlot={onTapSlot} />);
    fireEvent.click(screen.getByRole('button', { name: 'Shortcut: BRB' }));
    expect(onTapSlot).toHaveBeenCalledWith(bound[1]);
    fireEvent.click(screen.getByRole('button', { name: 'Empty shortcut slot 3' }));
    expect(onTapSlot).toHaveBeenCalledTimes(1);
  });

  it('locked: scene slots and Take are blocked, Mic stays live', () => {
    const onTapSlot = vi.fn();
    const onTake = vi.fn();
    const onToggleMic = vi.fn();
    const onLockedTap = vi.fn();
    render(
      <DirectorShortcutBar
        {...baseProps}
        locked
        onTapSlot={onTapSlot}
        onTake={onTake}
        onToggleMic={onToggleMic}
        onLockedTap={onLockedTap}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Shortcut: BRB' }));
    fireEvent.click(screen.getByRole('button', { name: 'Take preview live' }));
    expect(onTapSlot).not.toHaveBeenCalled();
    expect(onTake).not.toHaveBeenCalled();
    expect(onLockedTap).toHaveBeenCalledTimes(2);

    fireEvent.click(screen.getByRole('button', { name: 'Mute microphone' }));
    expect(onToggleMic).toHaveBeenCalledTimes(1);
  });

  it('fixed actions call through', () => {
    const onTake = vi.fn();
    const onSaveClip = vi.fn();
    const onAddMarker = vi.fn();
    render(
      <DirectorShortcutBar
        {...baseProps}
        onTake={onTake}
        onSaveClip={onSaveClip}
        onAddMarker={onAddMarker}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Take preview live' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save last 30 seconds clip' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add evidence marker' }));
    expect(onTake).toHaveBeenCalledTimes(1);
    expect(onSaveClip).toHaveBeenCalledTimes(1);
    expect(onAddMarker).toHaveBeenCalledTimes(1);
  });

  it('edit mode: assigning a scene via the picker and clearing a slot', () => {
    const onAssignSlot = vi.fn();
    const onClearSlot = vi.fn();
    render(
      <DirectorShortcutBar
        {...baseProps}
        editing
        onAssignSlot={onAssignSlot}
        onClearSlot={onClearSlot}
      />,
    );
    const picker = screen.getByLabelText('Assign scene to slot-3');
    fireEvent.change(picker, { target: { value: 'brb' } });
    expect(onAssignSlot).toHaveBeenCalledWith('slot-3', scenes[1]);

    fireEvent.click(screen.getByRole('button', { name: 'Clear BRB' }));
    expect(onClearSlot).toHaveBeenCalledWith('slot-2');
  });

  it('edit toggle reports through onToggleEditing', () => {
    const onToggleEditing = vi.fn();
    render(<DirectorShortcutBar {...baseProps} onToggleEditing={onToggleEditing} />);
    fireEvent.click(screen.getByRole('button', { name: 'Edit shortcuts' }));
    expect(onToggleEditing).toHaveBeenCalledTimes(1);
  });
});
