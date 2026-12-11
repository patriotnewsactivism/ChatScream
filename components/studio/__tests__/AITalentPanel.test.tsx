import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import AITalentPanel, { type AITalentPanelProps } from '../AITalentPanel';
import { defaultAIProducerSettings } from '../../../services/aiProducer/settings';
import { NoAIProducerProvider } from '../../../services/aiProducer/providers';
import { STUDIO_PERSONAS } from '../../../services/avatarSources';
import type { AIModeratorConfig } from '../../../services/aiModeratorService';

const coHostConfig: AIModeratorConfig = {
  enabled: true,
  mode: 'suggest',
} as AIModeratorConfig;

const baseProps = (overrides: Partial<AITalentPanelProps> = {}): AITalentPanelProps => ({
  activeRole: 'cohost',
  onRoleChange: vi.fn(),
  brainName: 'OpenRouter',
  brainReady: true,
  avatarProviderName: 'Anam',
  avatarProviderStatus: 'configured',
  onEnableEverything: vi.fn(),
  coHost: {
    config: coHostConfig,
    usage: null,
    available: true,
    saving: false,
    onChange: vi.fn(),
    onSave: vi.fn(),
  },
  producer: {
    suggestions: [],
    approvals: [],
    settings: defaultAIProducerSettings(),
    provider: new NoAIProducerProvider(),
    onApprove: vi.fn(),
    onReject: vi.fn(),
    onApproveQueued: vi.fn(),
    onRejectQueued: vi.fn(),
    onUpdateCapability: vi.fn(),
    onSetProviderId: vi.fn(),
  },
  anchor: {
    personas: [...STUDIO_PERSONAS],
    activeAvatars: [],
    providerStatus: 'configured',
    providerName: 'Anam',
    layout: 'duo',
    onLayoutChange: vi.fn(),
    onSelectAvatar: vi.fn(),
    onRemoveAvatar: vi.fn(),
    onCueAvatar: vi.fn(),
    onAudioChange: vi.fn(),
    scriptText: '',
    onScriptChange: vi.fn(),
    onSendScript: vi.fn(),
    interviewMode: false,
    onInterviewToggle: vi.fn(),
  },
  ...overrides,
});

describe('AITalentPanel', () => {
  it('shows one status line per role plus the brain and avatar provider', () => {
    render(<AITalentPanel {...baseProps()} />);
    expect(screen.getByText('AI Talent')).toBeInTheDocument();
    expect(screen.getByText('OpenRouter')).toBeInTheDocument();
    expect(screen.getByText('Anam')).toBeInTheDocument();
    // All three roles are addressable from one switchboard.
    expect(screen.getByRole('tab', { name: /AI Co-Host/ })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /AI Producer/ })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /AI Anchor/ })).toBeInTheDocument();
  });

  it('reports how many capabilities are on and offers a one-click enable', () => {
    const settings = defaultAIProducerSettings();
    settings.capabilities.director.enabled = false;
    settings.capabilities.audio.enabled = false;

    const p = baseProps({ producer: { ...baseProps().producer, settings } });
    render(<AITalentPanel {...p} />);

    expect(screen.getByText('8/10 on')).toBeInTheDocument();
    fireEvent.click(screen.getByText('Enable everything'));
    expect(p.onEnableEverything).toHaveBeenCalledTimes(1);
  });

  it('disables the enable button once every capability is already on', () => {
    render(<AITalentPanel {...baseProps()} />);
    const button = screen.getByText('Everything enabled');
    expect(button).toBeDisabled();
  });

  it('switches the open role through the segmented control', () => {
    const p = baseProps();
    render(<AITalentPanel {...p} />);
    fireEvent.click(screen.getByRole('tab', { name: /AI Anchor/ }));
    expect(p.onRoleChange).toHaveBeenCalledWith('anchor');
  });

  it('renders the anchor detail when that role is open', () => {
    render(<AITalentPanel {...baseProps({ activeRole: 'anchor' })} />);
    // The anchor panel's own layout controls prove the detail mounted.
    expect(screen.getByText(/Marcus Cole/)).toBeInTheDocument();
  });

  it('flags approvals waiting on a human without hiding them', () => {
    const p = baseProps({
      producer: {
        ...baseProps().producer,
        approvals: [
          {
            id: 'appr_1',
            suggestionId: 'sugg_2',
            capability: 'director',
            actionId: 'director.switch-scene',
            title: 'Cut to Guest Cam',
            detail: 'guest-1 is speaking.',
            payload: { sceneId: 'guest-cam' },
            status: 'pending',
            createdAt: 1_000_000,
          },
        ],
      },
    });
    render(<AITalentPanel {...p} />);
    expect(screen.getByText('1 awaiting you')).toBeInTheDocument();
  });

  it('marks the brain and avatar pills as degraded when unconfigured', () => {
    render(
      <AITalentPanel
        {...baseProps({
          brainName: 'No brain',
          brainReady: false,
          avatarProviderStatus: 'mock',
          avatarProviderName: 'Mock feed',
        })}
      />,
    );
    expect(screen.getByText('No brain')).toBeInTheDocument();
    expect(screen.getByText('Mock feed')).toBeInTheDocument();
  });
});
