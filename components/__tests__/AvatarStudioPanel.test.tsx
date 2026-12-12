import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import AvatarStudioPanel from '../AvatarStudioPanel';
import type { AvatarStudioPanelProps, ActiveAvatar } from '../AvatarStudioPanel';
import { STUDIO_PERSONAS } from '../../services/avatarSources';

const marcus = STUDIO_PERSONAS.find((p) => p.id === 'marcus-cole')!;
const hank = STUDIO_PERSONAS.find((p) => p.id === 'hank-vance')!;

const activeMarcus: ActiveAvatar = {
  persona: marcus,
  connected: true,
  speaking: true,
  audio: { volume: 0.8, isMuted: false, solo: false },
  level: 0.5,
};
const activeHank: ActiveAvatar = {
  persona: hank,
  connected: true,
  speaking: false,
  audio: { volume: 0.6, isMuted: false, solo: false },
};

const baseProps = (overrides: Partial<AvatarStudioPanelProps> = {}): AvatarStudioPanelProps => ({
  personas: [...STUDIO_PERSONAS],
  activeAvatars: [activeMarcus],
  providerStatus: 'mock',
  layout: 'solo',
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
  ...overrides,
});

describe('AvatarStudioPanel', () => {
  it('lists Hank Vance and Marcus Cole in the picker', () => {
    render(<AvatarStudioPanel {...baseProps()} />);
    expect(screen.getByLabelText('Add Marcus Cole to the scene')).toBeInTheDocument();
    expect(screen.getByLabelText('Add Hank Vance to the scene')).toBeInTheDocument();
  });

  it('says plainly when it runs on the mock feed', () => {
    render(<AvatarStudioPanel {...baseProps()} />);
    expect(screen.getByTestId('avatar-provider-status')).toHaveTextContent('Demo avatar feed');
  });

  it('says plainly when the provider is not configured', () => {
    render(<AvatarStudioPanel {...baseProps({ providerStatus: 'not-configured', providerName: 'Anam' })} />);
    expect(screen.getByTestId('avatar-provider-status')).toHaveTextContent('Ask your studio admin to enable Anam anchors');
  });

  it('picking a persona reports it, and cueing switches the speaker', () => {
    const props = baseProps({ activeAvatars: [activeMarcus, activeHank] });
    render(<AvatarStudioPanel {...props} />);
    fireEvent.click(screen.getByLabelText('Add Hank Vance to the scene'));
    expect(props.onSelectAvatar).toHaveBeenCalledWith(hank);
    fireEvent.click(screen.getByLabelText('Cue Hank Vance to speak'));
    expect(props.onCueAvatar).toHaveBeenCalledWith('hank-vance');
  });

  it('changing a layout reports it, and removing an avatar reports it', () => {
    const props = baseProps();
    render(<AvatarStudioPanel {...props} />);
    fireEvent.click(screen.getByLabelText('Two anchors layout'));
    expect(props.onLayoutChange).toHaveBeenCalledWith('duo');
    fireEvent.click(screen.getByLabelText('Remove Marcus Cole from the scene'));
    expect(props.onRemoveAvatar).toHaveBeenCalledWith('marcus-cole');
  });

  it('per-avatar volume and mute report the new audio config', () => {
    const props = baseProps();
    render(<AvatarStudioPanel {...props} />);
    fireEvent.change(screen.getByLabelText('Marcus Cole volume'), { target: { value: '0.3' } });
    expect(props.onAudioChange).toHaveBeenCalledWith('marcus-cole', {
      volume: 0.3,
      isMuted: false,
      solo: false,
    });
    fireEvent.click(screen.getByLabelText('Mute Marcus Cole'));
    expect(props.onAudioChange).toHaveBeenCalledWith('marcus-cole', {
      volume: 0.8,
      isMuted: true,
      solo: false,
    });
  });

  it('offers a separate opt-in for spoken replies and confirms detected mic speech', () => {
    const conversation = {
      micAnchorId: 'marcus-cole',
      micStarting: false,
      micHeard: true,
      toggleMicrophone: vi.fn(),
      chatAnchorId: null,
      autoChatOn: false,
      toggleChat: vi.fn(),
    };
    render(<AvatarStudioPanel {...baseProps({ conversation })} />);
    expect(screen.getByRole('status')).toHaveTextContent('Anam detected your speech.');
    const autoReply = screen.getByRole('button', { name: 'Auto-answer chat aloud' });
    expect(autoReply).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(autoReply);
    expect(conversation.toggleChat).toHaveBeenCalledWith('marcus-cole', 'auto');
  });

  it('the script box sends the drafted script to the cued avatar', () => {
    const props = baseProps({ scriptText: 'Welcome back.\nTonight: the record.' });
    render(<AvatarStudioPanel {...props} />);
    fireEvent.click(screen.getByText('Read script aloud'));
    expect(props.onSendScript).toHaveBeenCalledWith('marcus-cole', 'Welcome back.\nTonight: the record.');
  });

  it('the send button is disabled with no avatar or an empty script', () => {
    const { rerender } = render(<AvatarStudioPanel {...baseProps({ activeAvatars: [] })} />);
    expect(screen.getByText('Read script aloud')).toBeDisabled();
    rerender(<AvatarStudioPanel {...baseProps({ scriptText: '   ' })} />);
    expect(screen.getByText('Read script aloud')).toBeDisabled();
  });

  it('live-interview mode shows the guest slot and the cue-guest control', () => {
    const onCueGuest = vi.fn();
    render(
      <AvatarStudioPanel
        {...baseProps({ interviewMode: true, interviewGuestName: 'Caller from Mobile', onCueGuest })}
      />,
    );
    expect(screen.getByText(/Guest: Caller from Mobile/)).toBeInTheDocument();
    fireEvent.click(screen.getByText('Cue guest'));
    expect(onCueGuest).toHaveBeenCalled();
  });

  it('interview mode with no guest says so instead of failing', () => {
    render(<AvatarStudioPanel {...baseProps({ interviewMode: true, interviewGuestName: null })} />);
    expect(screen.getByText(/no guest connected/)).toBeInTheDocument();
  });
});
