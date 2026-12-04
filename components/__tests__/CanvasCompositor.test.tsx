import { describe, it, expect } from 'vitest';
import React from 'react';
import { render } from '@testing-library/react';
import CanvasCompositor from '../CanvasCompositor';
import type { CanvasRef } from '../CanvasCompositor';
import { LayoutMode } from '../../types';

const branding = {
  showLowerThird: false,
  showTicker: false,
  showLogo: false,
  showNowPlaying: false,
  logoPosition: 'top-left' as const,
  logoOpacity: 1,
  primaryColor: '#000',
  accentColor: '#fff',
  presenterName: '',
  presenterTitle: '',
  tickerText: '',
};

describe('CanvasCompositor (React shell)', () => {
  it('renders a canvas and exposes a stable output stream', () => {
    const ref = React.createRef<CanvasRef>();
    const { container, rerender } = render(
      <CanvasCompositor
        ref={ref}
        layout={LayoutMode.FULL_CAM}
        cameraStream={null}
        screenStream={null}
        activeMediaUrl={null}
        activeVideoUrl={null}
        backgroundUrl={null}
        videoVolume={1}
        branding={branding}
        resolution="720p"
      />,
    );
    expect(container.querySelector('canvas')).not.toBeNull();
    expect(ref.current).not.toBeNull();

    // jsdom has no captureStream; the shell still returns a stable stream
    // object, and a profile change must not replace it.
    const first = ref.current?.getStream();
    expect(first).toBeDefined();
    rerender(
      <CanvasCompositor
        ref={ref}
        layout={LayoutMode.FULL_CAM}
        cameraStream={null}
        screenStream={null}
        activeMediaUrl={null}
        activeVideoUrl={null}
        backgroundUrl={null}
        videoVolume={1}
        branding={branding}
        resolution="1080p"
      />,
    );
    expect(ref.current?.getStream()).toBe(first);
    expect(ref.current?.getVideoElement()).not.toBeNull();
  });

  it('accepts the new 360p/480p profiles and a frame rate', () => {
    const ref = React.createRef<CanvasRef>();
    const { container } = render(
      <CanvasCompositor
        ref={ref}
        layout={LayoutMode.FULL_CAM}
        cameraStream={null}
        screenStream={null}
        activeMediaUrl={null}
        activeVideoUrl={null}
        backgroundUrl={null}
        videoVolume={1}
        branding={branding}
        resolution="360p"
        frameRate={24}
      />,
    );
    expect(container.querySelector('canvas')).not.toBeNull();
    expect(ref.current?.getStream()).toBeDefined();
  });

  it('renders with an active scene without crashing', () => {
    const ref = React.createRef<CanvasRef>();
    const { container } = render(
      <CanvasCompositor
        ref={ref}
        layout={LayoutMode.FULL_CAM}
        cameraStream={null}
        screenStream={null}
        activeMediaUrl={null}
        activeVideoUrl={null}
        backgroundUrl={null}
        videoVolume={1}
        branding={branding}
        activeScene={{
          id: 's1',
          name: 'S1',
          transition: { type: 'fade', duration: 400, easing: 'linear' },
          sources: [
            { id: 't', type: 'text', x: 10, y: 20, width: 200, height: 32, zIndex: 0, opacity: 1, isVisible: true },
          ],
        }}
      />,
    );
    expect(container.querySelector('canvas')).not.toBeNull();
  });
});
