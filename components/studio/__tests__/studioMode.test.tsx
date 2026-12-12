import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { StudioModeProvider, useStudioMode } from '../studioMode';
import CollapsibleSection from '../CollapsibleSection';
import GetOnAirStrip from '../GetOnAirStrip';

function ModeProbe() {
  const { mode, toggleMode } = useStudioMode();
  return (
    <button type="button" onClick={toggleMode}>
      mode:{mode}
    </button>
  );
}

beforeEach(() => {
  window.localStorage.clear();
});

describe('studio mode', () => {
  it('starts in simple mode and persists the switch', () => {
    render(
      <StudioModeProvider>
        <ModeProbe />
      </StudioModeProvider>,
    );
    const button = screen.getByRole('button', { name: /mode:simple/i });
    fireEvent.click(button);
    expect(screen.getByRole('button', { name: /mode:advanced/i })).toBeTruthy();
    expect(window.localStorage.getItem('chatscream.studio.mode')).toBe('advanced');
  });

  it('reads a stored preference back on mount', () => {
    window.localStorage.setItem('chatscream.studio.mode', 'advanced');
    render(
      <StudioModeProvider>
        <ModeProbe />
      </StudioModeProvider>,
    );
    expect(screen.getByRole('button', { name: /mode:advanced/i })).toBeTruthy();
  });

  it('keeps advanced-only sections mounted but hidden in simple mode', () => {
    const { container } = render(
      <StudioModeProvider initialMode="simple">
        <CollapsibleSection title="Newsroom" advancedOnly id="section-newsroom">
          <p>Evidence markers</p>
        </CollapsibleSection>
      </StudioModeProvider>,
    );
    const section = container.querySelector('[data-studio-section="section-newsroom"]');
    expect(section).not.toBeNull();
    // Hidden, not unmounted, so panel state survives a mode switch.
    expect(section?.hasAttribute('hidden')).toBe(true);
    expect(screen.getByText('Evidence markers')).toBeTruthy();
  });

  it('shows advanced-only sections in advanced mode', () => {
    const { container } = render(
      <StudioModeProvider initialMode="advanced">
        <CollapsibleSection title="Newsroom" advancedOnly id="section-newsroom">
          <p>Evidence markers</p>
        </CollapsibleSection>
      </StudioModeProvider>,
    );
    const section = container.querySelector('[data-studio-section="section-newsroom"]');
    expect(section?.hasAttribute('hidden')).toBe(false);
  });
});

describe('GetOnAirStrip', () => {
  it('shows the three steps and reports progress from real state', () => {
    render(
      <GetOnAirStrip hasSource hasDestination={false} isLive={false} onGoLive={vi.fn()} />,
    );
    expect(screen.getByText('Add a source')).toBeTruthy();
    expect(screen.getByText('Choose where it goes')).toBeTruthy();
    expect(screen.getByText('1 of 3 done')).toBeTruthy();
  });

  it('fires the go-live handler and disappears once live', () => {
    const onGoLive = vi.fn();
    const { rerender } = render(
      <GetOnAirStrip hasSource hasDestination isLive={false} onGoLive={onGoLive} />,
    );
    fireEvent.click(screen.getByRole('button', { name: /go live/i }));
    expect(onGoLive).toHaveBeenCalledTimes(1);

    rerender(<GetOnAirStrip hasSource hasDestination isLive onGoLive={onGoLive} />);
    expect(screen.queryByText('Add a source')).toBeNull();
  });

  it('stays dismissed after the user closes it', () => {
    const { unmount } = render(
      <GetOnAirStrip hasSource hasDestination={false} isLive={false} onGoLive={vi.fn()} />,
    );
    fireEvent.click(screen.getByRole('button', { name: /dismiss/i }));
    expect(screen.queryByText('Add a source')).toBeNull();
    unmount();
    render(<GetOnAirStrip hasSource hasDestination={false} isLive={false} onGoLive={vi.fn()} />);
    expect(screen.queryByText('Add a source')).toBeNull();
  });
});
