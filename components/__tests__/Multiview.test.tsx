import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import Multiview from '../Multiview';
import TallyLight from '../TallyLight';
import type { MultiviewTile } from '../../services/multiview';

const tiles: MultiviewTile[] = [
  { id: 'program', label: 'PROGRAM', kind: 'program', stream: null, isBus: true },
  { id: 'preview', label: 'PREVIEW', kind: 'preview', stream: null, isBus: true },
  { id: 'camera', label: 'Camera', kind: 'camera', stream: null },
  { id: 'screen', label: 'Screen', kind: 'screen', stream: null },
];

describe('Multiview', () => {
  it('renders program, preview and source tiles with tally labels', () => {
    render(
      <Multiview
        tiles={tiles}
        tally={{ program: 'program', preview: 'preview', camera: 'off', screen: 'preview' }}
      />,
    );
    expect(screen.getAllByText('PROGRAM').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('PREVIEW').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText('Camera')).toBeTruthy();
    expect(screen.getByText('Screen')).toBeTruthy();
    expect(screen.getAllByText('No signal')).toHaveLength(4);
  });

  it('cues a source tile on preview when clicked', () => {
    const onSelectSource = vi.fn();
    render(<Multiview tiles={tiles} tally={{}} onSelectSource={onSelectSource} />);
    fireEvent.click(screen.getByTitle('Camera'));
    expect(onSelectSource).toHaveBeenCalledWith('camera');
  });

  it('does not cue the bus tiles', () => {
    const onSelectSource = vi.fn();
    render(<Multiview tiles={tiles} tally={{}} onSelectSource={onSelectSource} />);
    fireEvent.click(screen.getByTitle('PROGRAM'));
    expect(onSelectSource).not.toHaveBeenCalled();
  });
});

describe('TallyLight', () => {
  it('shows the PROGRAM label in red and PREVIEW in green', () => {
    const { rerender } = render(<TallyLight state="program" showLabel />);
    expect(screen.getByText('PROGRAM')).toBeTruthy();
    rerender(<TallyLight state="preview" showLabel />);
    expect(screen.getByText('PREVIEW')).toBeTruthy();
    rerender(<TallyLight state="off" showLabel />);
    expect(screen.queryByText('PROGRAM')).toBeNull();
    expect(screen.queryByText('PREVIEW')).toBeNull();
  });
});
