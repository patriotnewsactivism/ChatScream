import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import PWAUpdateBanner from '../PWAUpdateBanner';
import * as pwa from '../../services/pwa';

describe('PWAUpdateBanner — updates never interrupt a broadcast', () => {
  it('renders nothing when no update is waiting', () => {
    const { container } = render(
      <PWAUpdateBanner updateAvailable={false} broadcastLive={false} />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it('renders nothing while a broadcast is live, even with an update waiting', () => {
    const { container } = render(
      <PWAUpdateBanner updateAvailable broadcastLive />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it('offers the update when one is waiting and nothing is live', () => {
    render(<PWAUpdateBanner updateAvailable broadcastLive={false} />);
    expect(screen.getByText('ChatScream update ready')).toBeInTheDocument();
    expect(screen.getByText('Update now')).toBeInTheDocument();
    expect(screen.getByText('Later')).toBeInTheDocument();
  });

  it('asks the service worker to apply the update on "Update now"', async () => {
    const spy = vi.spyOn(pwa, 'applyServiceWorkerUpdate').mockResolvedValue(true);
    render(<PWAUpdateBanner updateAvailable broadcastLive={false} />);
    fireEvent.click(screen.getByText('Update now'));
    expect(spy).toHaveBeenCalledTimes(1);
    spy.mockRestore();
  });

  it('dismisses without applying on "Later"', () => {
    const onDismiss = vi.fn();
    render(<PWAUpdateBanner updateAvailable broadcastLive={false} onDismiss={onDismiss} />);
    fireEvent.click(screen.getByText('Later'));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });
});
