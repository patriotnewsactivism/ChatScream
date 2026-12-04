import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import React from 'react';
import DirectorSceneGrid, { DIRECTOR_MANUAL_SCENE_ID } from '../DirectorSceneGrid';
import type { Scene } from '../../types';

// The thumbnail paints a canvas at 4 fps; the grid behaviour under test is
// the tap/badge logic, so stub the painting out.
vi.mock('../SceneThumbnail', () => ({
  default: ({ scene }: { scene: Scene }) => <div data-testid={`thumb-${scene.id}`} />,
}));

const scene = (id: string, name: string): Scene => ({ id, name, sources: [] });
const scenes = [scene('cam', 'Camera Only'), scene('brb', 'BRB'), scene('screen', 'Screen + Cam')];

const baseProps = {
  scenes,
  programSceneId: 'cam' as string | null,
  previewSceneId: 'brb' as string | null,
  locked: false,
  tapMode: 'preview-first' as const,
  cameraStream: null,
  screenStream: null,
  onPreviewScene: vi.fn(),
  onTakeScene: vi.fn(),
  onLockedTap: vi.fn(),
};

describe('DirectorSceneGrid', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('badges the program scene red and the preview scene green', () => {
    render(<DirectorSceneGrid {...baseProps} />);
    const programTile = screen.getByRole('button', { name: 'Camera Only' });
    expect(programTile).toHaveTextContent('● Program');
    expect(programTile).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'BRB' })).toHaveTextContent('Preview');
    expect(screen.getByRole('button', { name: 'Screen + Cam' })).not.toHaveTextContent('Preview');
  });

  it('preview-first: tapping a plain scene previews it, tapping preview again takes it', () => {
    const onPreviewScene = vi.fn();
    const onTakeScene = vi.fn();
    render(
      <DirectorSceneGrid {...baseProps} onPreviewScene={onPreviewScene} onTakeScene={onTakeScene} />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Screen + Cam' }));
    expect(onPreviewScene).toHaveBeenCalledWith(scenes[2]);
    expect(onTakeScene).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'BRB' }));
    expect(onTakeScene).toHaveBeenCalledWith(scenes[1]);
    expect(onPreviewScene).toHaveBeenCalledTimes(1);
  });

  it('direct-take: a single tap on any scene cuts it live', () => {
    const onPreviewScene = vi.fn();
    const onTakeScene = vi.fn();
    render(
      <DirectorSceneGrid
        {...baseProps}
        tapMode="direct-take"
        onPreviewScene={onPreviewScene}
        onTakeScene={onTakeScene}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Screen + Cam' }));
    expect(onTakeScene).toHaveBeenCalledWith(scenes[2]);
    expect(onPreviewScene).not.toHaveBeenCalled();
  });

  it('locked: every tap reports the lock and changes nothing', () => {
    const onPreviewScene = vi.fn();
    const onTakeScene = vi.fn();
    const onLockedTap = vi.fn();
    render(
      <DirectorSceneGrid
        {...baseProps}
        locked
        onPreviewScene={onPreviewScene}
        onTakeScene={onTakeScene}
        onLockedTap={onLockedTap}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Screen + Cam' }));
    fireEvent.click(screen.getByRole('button', { name: 'BRB' }));
    expect(onLockedTap).toHaveBeenCalledTimes(2);
    expect(onPreviewScene).not.toHaveBeenCalled();
    expect(onTakeScene).not.toHaveBeenCalled();
  });

  it('manual layout tile previews and takes a null scene', () => {
    const onPreviewScene = vi.fn();
    const onTakeScene = vi.fn();
    render(
      <DirectorSceneGrid
        {...baseProps}
        programSceneId="cam"
        previewSceneId="brb"
        onPreviewScene={onPreviewScene}
        onTakeScene={onTakeScene}
      />,
    );
    const manual = screen.getByRole('button', { name: 'Manual layout' });
    expect(manual).toHaveAttribute('data-scene-id', DIRECTOR_MANUAL_SCENE_ID);
    fireEvent.click(manual);
    expect(onPreviewScene).toHaveBeenCalledWith(null);
    expect(onTakeScene).not.toHaveBeenCalled();
  });

  it('uses three columns in landscape, two in portrait', () => {
    const { rerender } = render(<DirectorSceneGrid {...baseProps} isLandscape={false} />);
    expect(screen.getByTestId('director-scene-grid').querySelector('.grid-cols-2')).not.toBeNull();
    rerender(<DirectorSceneGrid {...baseProps} isLandscape />);
    expect(screen.getByTestId('director-scene-grid').querySelector('.grid-cols-3')).not.toBeNull();
  });

  it('says what tap mode is in effect', () => {
    const { rerender } = render(<DirectorSceneGrid {...baseProps} />);
    expect(screen.getByText('Scenes — tap to preview, tap again to take')).toBeInTheDocument();
    rerender(<DirectorSceneGrid {...baseProps} tapMode="direct-take" />);
    expect(screen.getByText('Scenes — tap to take live')).toBeInTheDocument();
  });
});
