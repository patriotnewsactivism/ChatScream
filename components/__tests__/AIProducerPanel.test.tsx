import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import AIProducerPanel from '../AIProducerPanel';
import { defaultAIProducerSettings } from '../../services/aiProducer/settings';
import { NoAIProducerProvider } from '../../services/aiProducer/providers';
import type { ProducerSuggestion } from '../../services/aiProducer/types';
import type { ApprovalItem } from '../../services/aiProducer/approvalQueue';

const suggestion = (overrides: Partial<ProducerSuggestion> = {}): ProducerSuggestion => ({
  id: 'sugg_1',
  capability: 'audio',
  actionId: 'audio.flag-clipping',
  title: 'Master bus is clipping',
  detail: 'Master level 0.99 is at the clip threshold.',
  confidence: 0.9,
  severity: 'critical',
  source: 'heuristic',
  payload: {},
  status: 'pending',
  requiresApproval: false,
  createdAt: 1_000_000,
  ...overrides,
});

const approval = (overrides: Partial<ApprovalItem> = {}): ApprovalItem => ({
  id: 'appr_1',
  suggestionId: 'sugg_2',
  capability: 'director',
  actionId: 'director.switch-scene',
  title: 'Cut to Guest Cam',
  detail: 'guest-1 is speaking but is not in the on-air scene.',
  payload: { sceneId: 'guest-cam' },
  status: 'pending',
  createdAt: 1_000_000,
  ...overrides,
});

const props = (overrides = {}) => ({
  suggestions: [suggestion()],
  approvals: [approval()],
  settings: defaultAIProducerSettings(),
  provider: new NoAIProducerProvider(),
  onApprove: vi.fn(),
  onReject: vi.fn(),
  onApproveQueued: vi.fn(),
  onRejectQueued: vi.fn(),
  onUpdateCapability: vi.fn(),
  onSetProviderId: vi.fn(),
  ...overrides,
});

describe('AIProducerPanel', () => {
  it('shows the approval queue and calls approve for the queued item', () => {
    const p = props();
    render(<AIProducerPanel {...p} />);
    expect(screen.getByText(/Approval queue — on-air actions \(1\)/)).toBeInTheDocument();
    expect(screen.getByText('Cut to Guest Cam')).toBeInTheDocument();
    fireEvent.click(screen.getByText(/Approve & run/));
    expect(p.onApproveQueued).toHaveBeenCalledWith('appr_1');
    expect(p.onApproveQueued).toHaveBeenCalledTimes(1);
  });

  it('rejects a queued item', () => {
    const p = props();
    render(<AIProducerPanel {...p} />);
    fireEvent.click(screen.getByText('Reject'));
    expect(p.onRejectQueued).toHaveBeenCalledWith('appr_1');
  });

  it('approves and rejects suggestions from the feed', () => {
    const p = props();
    render(<AIProducerPanel {...p} />);
    fireEvent.click(screen.getByLabelText('Approve Master bus is clipping'));
    expect(p.onApprove).toHaveBeenCalledWith('sugg_1');
    fireEvent.click(screen.getByLabelText('Reject Master bus is clipping'));
    expect(p.onReject).toHaveBeenCalledWith('sugg_1');
  });

  it('explains the disabled model provider and offers the mock provider', () => {
    const p = props();
    render(<AIProducerPanel {...p} />);
    expect(screen.getByText('No model provider')).toBeInTheDocument();
    expect(screen.getByText(/No AI provider is configured/)).toBeInTheDocument();
    fireEvent.click(screen.getByText('Use mock provider'));
    expect(p.onSetProviderId).toHaveBeenCalledWith('mock');
  });

  it('toggles a capability off from the settings section', () => {
    const p = props();
    render(<AIProducerPanel {...p} />);
    fireEvent.click(screen.getByText(/Capabilities & permissions/));
    expect(screen.getByText('AI Director')).toBeInTheDocument();
    const checkboxes = screen.getAllByRole('checkbox');
    // First checkbox in the expanded list is the director enable toggle.
    fireEvent.click(checkboxes[0]);
    expect(p.onUpdateCapability).toHaveBeenCalledWith('director', { enabled: false });
  });

  it('shows an empty state when there is nothing to decide', () => {
    render(<AIProducerPanel {...props({ suggestions: [], approvals: [] })} />);
    expect(screen.getByText(/Approval queue — on-air actions \(0\)/)).toBeInTheDocument();
    expect(screen.getByText(/No pending suggestions/)).toBeInTheDocument();
  });
});
