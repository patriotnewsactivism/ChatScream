import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import RundownPanel from '../RundownPanel';
import { createDefaultNewsRundown, type RundownSnapshot } from '../../services/rundown';
import type { UseRundownResult } from '../../hooks/useRundown';
import type { Scene } from '../../types';

const scenes: Scene[] = [
  { id: 'starting-soon', name: 'Starting Soon', sources: [] },
  { id: 'camera-only', name: 'Camera Only', sources: [] },
  { id: 'screen-cam-pip', name: 'Screen + Cam PIP', sources: [] },
  { id: 'just-chatting', name: 'Just Chatting', sources: [] },
  { id: 'brb', name: 'BRB', sources: [] },
];

const baseSnapshot = (overrides: Partial<RundownSnapshot> = {}): RundownSnapshot => {
  const rundown = createDefaultNewsRundown();
  return {
    status: 'idle',
    rundown,
    currentIndex: -1,
    currentSegment: null,
    remainingMs: null,
    elapsedMs: 0,
    waitingForSchedule: false,
    scheduledInMs: null,
    loopsCompleted: 0,
    totalElapsedMs: 0,
    interruptedFrom: null,
    totalPlannedSeconds: 225,
    ...overrides,
  };
};

const makeRundown = (overrides: Partial<UseRundownResult> = {}): UseRundownResult => {
  const rundown = createDefaultNewsRundown();
  const snapshot = baseSnapshot();
  return {
    rundowns: [rundown],
    rundown,
    snapshot,
    status: 'idle',
    problems: [],
    loadRundown: vi.fn(() => true),
    createRundown: vi.fn(() => rundown),
    duplicateRundown: vi.fn(() => null),
    renameRundown: vi.fn(),
    deleteRundown: vi.fn(),
    loadDefaultRundown: vi.fn(() => rundown),
    addSegment: vi.fn(() => null),
    updateSegment: vi.fn(),
    removeSegment: vi.fn(),
    moveSegment: vi.fn(),
    setRepeat: vi.fn(),
    start: vi.fn(() => true),
    startAt: vi.fn(() => true),
    pause: vi.fn(() => true),
    resume: vi.fn(() => true),
    stop: vi.fn(),
    next: vi.fn(() => true),
    previous: vi.fn(() => true),
    goTo: vi.fn(() => true),
    skipWait: vi.fn(() => true),
    interrupt: vi.fn(() => true),
    resumeFromInterrupt: vi.fn(() => true),
    ...overrides,
  };
};

describe('RundownPanel', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('renders the spec example rundown as a cue sheet', () => {
    render(<RundownPanel rundown={makeRundown()} scenes={scenes} />);
    expect(screen.getByTestId('rundown-panel')).toBeTruthy();
    // "Opening"/"Commercial"/"Closing" are both segment titles and type
    // labels, so assert presence rather than uniqueness.
    for (const title of ['Opening', 'Introduction', 'News report', 'Commercial', 'Interview', 'Closing']) {
      expect(screen.getAllByText(title).length).toBeGreaterThanOrEqual(1);
    }
    expect(screen.getByText('Ready')).toBeTruthy();
    expect(screen.getByText('2:30')).toBeTruthy();
    expect(screen.getAllByText('AUTO')).toHaveLength(4);
    expect(screen.getAllByText('MANUAL')).toHaveLength(2);
  });

  it('shows the live countdown and transport controls while running', () => {
    const rundown = createDefaultNewsRundown();
    const snapshot = baseSnapshot({
      status: 'running',
      currentIndex: 0,
      currentSegment: rundown.segments[0],
      remainingMs: 12_000,
      elapsedMs: 3000,
    });
    const props = makeRundown({ snapshot, status: 'running' });
    render(<RundownPanel rundown={props} scenes={scenes} />);
    expect(screen.getByText('On air')).toBeTruthy();
    expect(screen.getByTestId('rundown-countdown').textContent).toBe('0:12');
    expect(screen.getByText('Pause')).toBeTruthy();
    expect(screen.getByText('Next')).toBeTruthy();
    expect(screen.getByText('Interrupt')).toBeTruthy();
  });

  it('start calls the rundown start action', () => {
    const props = makeRundown();
    render(<RundownPanel rundown={props} scenes={scenes} />);
    fireEvent.click(screen.getByText('Start'));
    expect(props.start).toHaveBeenCalledTimes(1);
  });

  it('interrupt and resume-from-interrupt call their actions', () => {
    const rundown = createDefaultNewsRundown();
    const running = makeRundown({
      status: 'running',
      snapshot: baseSnapshot({
        status: 'running',
        currentIndex: 0,
        currentSegment: rundown.segments[0],
        remainingMs: 10_000,
        elapsedMs: 5000,
      }),
    });
    const { unmount } = render(<RundownPanel rundown={running} scenes={scenes} />);
    fireEvent.click(screen.getByText('Interrupt'));
    expect(running.interrupt).toHaveBeenCalledTimes(1);
    unmount();

    const interrupted = makeRundown({
      status: 'interrupted',
      snapshot: baseSnapshot({
        status: 'interrupted',
        currentIndex: 0,
        currentSegment: rundown.segments[0],
        remainingMs: 10_000,
        elapsedMs: 5000,
        interruptedFrom: { segmentIndex: 0, elapsedMs: 5000 },
      }),
    });
    render(<RundownPanel rundown={interrupted} scenes={scenes} />);
    expect(screen.getByText('INTERRUPTED')).toBeTruthy();
    fireEvent.click(screen.getByText('Resume show'));
    expect(interrupted.resumeFromInterrupt).toHaveBeenCalledTimes(1);
  });

  it('clicking a segment jumps to it while running', () => {
    const rundown = createDefaultNewsRundown();
    const props = makeRundown({
      status: 'running',
      snapshot: baseSnapshot({
        status: 'running',
        currentIndex: 0,
        currentSegment: rundown.segments[0],
        remainingMs: 10_000,
        elapsedMs: 5000,
      }),
    });
    render(<RundownPanel rundown={props} scenes={scenes} />);
    // "Commercial" is both the segment title and its type label; the
    // title span comes first in the row.
    fireEvent.click(screen.getAllByText('Commercial')[0]);
    expect(props.goTo).toHaveBeenCalledWith(3);
  });

  it('adds a segment through the add-segment form', () => {
    const props = makeRundown();
    render(<RundownPanel rundown={props} scenes={scenes} />);
    fireEvent.click(screen.getByText('Add segment'));
    fireEvent.change(screen.getByLabelText('Segment title'), {
      target: { value: 'Weather' },
    });
    // The form toggle is replaced by the form once open, so only the
    // submit button carries this label now.
    fireEvent.click(screen.getByText('Add segment', { selector: 'button' }));
    expect(props.addSegment).toHaveBeenCalledTimes(1);
    expect(props.addSegment).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Weather', advance: 'auto' }),
    );
  });

  it('shows validation problems instead of letting a broken rundown start', () => {
    const props = makeRundown({
      problems: ['Segment 1 (No clock): auto-advance needs a duration.'],
    });
    render(<RundownPanel rundown={props} scenes={scenes} />);
    expect(
      screen.getByText('Segment 1 (No clock): auto-advance needs a duration.'),
    ).toBeTruthy();
    expect(screen.getByText('Start')).toBeDisabled();
  });
});
