import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act, cleanup } from '@testing-library/react';
import React from 'react';
import DirectorMode from '../DirectorMode';
import { useDirectorMode, type UseDirectorModeResult } from '../../hooks/useDirectorMode';
import { LayoutMode, type Scene } from '../../types';

// ProgramPreview owns canvases; the surface behaviour under test is the
// wiring around it (preview selection, lock, take), so stub the monitors.
vi.mock('../ProgramPreview', () => ({
  default: ({
    controlledPreviewScene,
    controlledTransition,
    onTake,
    programLayout,
  }: {
    controlledPreviewScene: Scene | null;
    controlledTransition: string;
    onTake: (layout: LayoutMode, scene: Scene | null) => void;
    programLayout: LayoutMode;
  }) => (
    <div
      data-testid="program-preview"
      data-preview={controlledPreviewScene?.id ?? 'manual'}
      data-transition={controlledTransition}
    >
      <button onClick={() => onTake(programLayout, controlledPreviewScene)}>mock-take</button>
    </div>
  ),
}));

vi.mock('../SceneThumbnail', () => ({
  default: ({ scene }: { scene: Scene }) => <div data-testid={`thumb-${scene.id}`} />,
}));

const scene = (id: string, name: string): Scene => ({ id, name, sources: [] });
const scenes = [scene('cam', 'Camera Only'), scene('brb', 'BRB')];

const baseProps = {
  scenes,
  activeScene: scenes[0],
  programLayout: LayoutMode.FULL_CAM,
  cameraStream: null,
  screenStream: null,
  activeMediaUrl: null,
  activeVideoUrl: null,
  backgroundUrl: null,
  videoVolume: 0.8,
  branding: {
    showLowerThird: false,
    showTicker: false,
    showLogo: false,
    showNowPlaying: false,
    logoPosition: 'top-left',
    logoOpacity: 1,
    primaryColor: '#000000',
    accentColor: '#ffffff',
    presenterName: 'Test',
    presenterTitle: 'Anchor',
    tickerText: '',
  },
  showWatermark: false,
  activeScream: null,
  onTake: vi.fn(),
  programCanvasRef: { current: null },
  levels: { mic: 0.4, screen: 0, music: 0, video: 0, master: 0.6 },
  isMicMuted: false,
  onToggleMic: vi.fn(),
  isStreaming: true,
  streamDuration: 125,
  onSaveClip: vi.fn(),
  onAddMarker: vi.fn(),
  onExit: vi.fn(),
};

describe('DirectorMode', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
    vi.useFakeTimers();
    Object.defineProperty(window, 'innerWidth', { writable: true, configurable: true, value: 390 });
    Object.defineProperty(window, 'innerHeight', {
      writable: true,
      configurable: true,
      value: 844,
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    cleanup();
  });

  const renderSurface = (overrides: Partial<typeof baseProps> = {}) => {
    let latest: UseDirectorModeResult | null = null;
    const Harness: React.FC = () => {
      const director = useDirectorMode();
      latest = director;
      return <DirectorMode {...baseProps} {...overrides} director={director} />;
    };
    render(<Harness />);
    return () => latest as unknown as UseDirectorModeResult;
  };

  it('renders monitors, scene wall, shortcuts and persistent meters', () => {
    renderSurface();
    expect(screen.getByTestId('director-mode')).toBeInTheDocument();
    expect(screen.getByTestId('program-preview')).toBeInTheDocument();
    expect(screen.getByTestId('director-scene-grid')).toBeInTheDocument();
    expect(screen.getByTestId('director-shortcut-bar')).toBeInTheDocument();
    expect(screen.getByTestId('director-audio-meters')).toBeInTheDocument();
    expect(screen.getByText(/LIVE 2:05/)).toBeInTheDocument();
  });

  it('mirrors the program scene in preview until the director picks another', () => {
    renderSurface();
    const preview = screen.getByTestId('program-preview');
    expect(preview).toHaveAttribute('data-preview', 'cam');

    fireEvent.click(screen.getByRole('button', { name: 'BRB' }));
    expect(screen.getByTestId('program-preview')).toHaveAttribute('data-preview', 'brb');
  });

  it('take pushes the preview scene live through onTake', () => {
    const onTake = vi.fn();
    renderSurface({ onTake });
    fireEvent.click(screen.getByRole('button', { name: 'BRB' }));
    fireEvent.click(screen.getByRole('button', { name: 'mock-take' }));
    expect(onTake).toHaveBeenCalledWith(LayoutMode.FULL_CAM, scenes[1]);
  });

  it('locked: scene taps are blocked and the hint shows', () => {
    const onTake = vi.fn();
    const get = renderSurface({ onTake });
    act(() => {
      get().lock();
    });
    fireEvent.click(screen.getByRole('button', { name: 'BRB' }));
    expect(onTake).not.toHaveBeenCalled();
    expect(screen.getByRole('status')).toHaveTextContent(/Production lock is on/);
    expect(screen.getByTestId('program-preview')).toHaveAttribute('data-preview', 'cam');
  });

  it('locked: a quick tap on the lock does not unlock; a hold does', () => {
    const get = renderSurface();
    act(() => {
      get().lock();
    });
    const lockBtn = screen.getByRole('button', { name: /hold to unlock/i });

    fireEvent.pointerDown(lockBtn);
    fireEvent.pointerUp(lockBtn);
    expect(get().locked).toBe(true);

    fireEvent.pointerDown(lockBtn);
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(get().locked).toBe(false);
  });

  it('transition and tap-mode toggles update the surface', () => {
    renderSurface();
    fireEvent.click(screen.getByRole('button', { name: /MIX/i }));
    expect(screen.getByTestId('program-preview')).toHaveAttribute('data-transition', 'mix');
    expect(screen.getByRole('button', { name: /One-touch: OFF/i })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /One-touch: OFF/i }));
    expect(screen.getByRole('button', { name: /One-touch: ON/i })).toBeInTheDocument();
  });

  it('exit calls onExit', () => {
    const onExit = vi.fn();
    renderSurface({ onExit });
    fireEvent.click(screen.getByRole('button', { name: 'Exit Director Mode' }));
    expect(onExit).toHaveBeenCalledTimes(1);
  });
});
