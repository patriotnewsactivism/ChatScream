import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getStudioPersona } from '../../services/avatarSources';
import type { AnchorDialogue } from '../../services/avatarProviders';
import type { AggregatedMessage } from '../../services/chatAggregator';
import { useStudioAnchors } from '../useStudioAnchors';

const fixture = vi.hoisted(() => ({
  shareChatContext: vi.fn(),
  disconnect: vi.fn(),
  setSource: vi.fn(),
  close: vi.fn(),
  audioInput: {} as MediaStream,
  dialogue: new Map<string, (turn: AnchorDialogue) => void>(),
}));

vi.mock('../../services/aiClient', () => ({
  requestAnamStatus: async () => ({
    configured: true,
    personas: [{ studioPersonaId: 'marcus-cole', anamPersonaId: 'anam-test' }, { studioPersonaId: 'hank-vance', anamPersonaId: 'anam-hank' }],
  }),
}));

vi.mock('../../services/avatarProviders', () => ({
  AnamAvatarProvider: class {
    connect = async (personaId: string, options: { onDialogue?: (turn: AnchorDialogue) => void }) => {
      if (options.onDialogue) fixture.dialogue.set(personaId, options.onDialogue);
      return { personaId, stream: null, hasMedia: true };
    };
    disconnect = fixture.disconnect;
    shareChatContext = fixture.shareChatContext;
  },
  createAnchorAudioInput: () => ({
    stream: fixture.audioInput,
    setSource: fixture.setSource,
    resume: async () => {},
    close: fixture.close,
  }),
}));

const message = (id: string, platform: AggregatedMessage['platform'], content: string): AggregatedMessage => ({
  id, platform, content, displayName: 'Viewer', createdAt: new Date(),
});

const connectAnchor = async (chat: AggregatedMessage[] = []) => {
  const hook = renderHook(() => useStudioAnchors('test-session', null, chat));
  act(() => hook.result.current.connect(getStudioPersona('marcus-cole')!));
  await waitFor(() => expect(hook.result.current.active[0]?.connected).toBe(true));
  return hook;
};

describe('studio anchor conversation', () => {
  beforeEach(() => { vi.clearAllMocks(); fixture.dialogue.clear(); });
  afterEach(() => vi.unstubAllGlobals());

  it('only shares viewer messages after the host enables live chat context', async () => {
    const { result } = await connectAnchor([
      message('viewer', 'youtube', 'Can you recap the story?'),
      message('studio', 'local', 'Private studio message'),
      message('bot', 'facebook', '[AI Co-Host] Automated response'),
    ]);
    expect(fixture.shareChatContext).not.toHaveBeenCalled();
    act(() => result.current.toggleChat('marcus-cole'));
    expect(fixture.shareChatContext).toHaveBeenCalledOnce();
    const context = fixture.shareChatContext.mock.calls[0][1];
    expect(context).toContain('Can you recap the story?');
    expect(context).not.toContain('Private studio message');
    expect(context).not.toContain('Automated response');
    act(() => result.current.toggleChat('marcus-cole'));
    expect(result.current.chatAnchorId).toBeNull();
  });

  it('opens the microphone on demand and releases it when the anchor is removed', async () => {
    const track = { stop: vi.fn(), addEventListener: vi.fn() };
    const stream = { getAudioTracks: () => [track], getTracks: () => [track] };
    const getUserMedia = vi.fn().mockResolvedValue(stream);
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });
    const { result } = await connectAnchor();

    expect(getUserMedia).not.toHaveBeenCalled();
    await act(() => result.current.toggleMicrophone('marcus-cole'));
    expect(fixture.setSource).toHaveBeenCalledWith(stream);
    expect(result.current.micAnchorId).toBe('marcus-cole');

    act(() => result.current.remove('marcus-cole'));
    expect(track.stop).toHaveBeenCalledOnce();
    expect(result.current.micAnchorId).toBeNull();
  });

  it('sends finished host and on-air turns to muted listeners only after opt-in', async () => {
    const track = { stop: vi.fn(), addEventListener: vi.fn() };
    const stream = { getAudioTracks: () => [track], getTracks: () => [track] };
    const getUserMedia = vi.fn().mockResolvedValue(stream);
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });
    const onProgram = { current: new Set(['marcus-cole']) };
    const { result } = renderHook(() => useStudioAnchors('test-session', null, [], onProgram));
    act(() => {
      result.current.connect(getStudioPersona('marcus-cole')!);
      result.current.connect(getStudioPersona('hank-vance')!);
    });
    await waitFor(() => expect(result.current.active.filter((avatar) => avatar.connected)).toHaveLength(2));
    act(() => result.current.setActive((anchors) => anchors.map((avatar) => ({
      ...avatar, audio: { ...avatar.audio, isMuted: avatar.persona.id === 'hank-vance' },
    }))));
    const say = (id: string, text: string, role: AnchorDialogue['role'] = 'persona') =>
      act(() => fixture.dialogue.get(id)?.({ role, text, interrupted: false }));
    say('marcus-cole', 'Before opt-in');
    expect(fixture.shareChatContext).not.toHaveBeenCalled();

    act(() => {
      result.current.toggleSharedListening();
      result.current.cueForDirector('marcus-cole');
      result.current.passSharedMicrophone('marcus-cole');
    });
    expect(getUserMedia).not.toHaveBeenCalled();
    await act(() => result.current.toggleMicrophone('marcus-cole'));
    say('marcus-cole', 'Our guest is on the way', 'user');
    say('marcus-cole', 'We just confirmed the location');
    say('hank-vance', 'This draft reply was never heard');
    expect(fixture.shareChatContext).toHaveBeenCalledTimes(2);
    for (const [recipient, context] of fixture.shareChatContext.mock.calls) {
      expect(recipient.personaId).toBe('hank-vance');
      expect(context).toContain('reference only');
    }
    expect(fixture.shareChatContext.mock.calls[0][1]).toContain('Our guest is on the way');
    expect(fixture.shareChatContext.mock.calls[1][1]).toContain('We just confirmed the location');

    act(() => result.current.cueForDirector('hank-vance'));
    expect(result.current.micAnchorId).toBe('marcus-cole');
    act(() => result.current.passSharedMicrophone('hank-vance'));
    expect(result.current.micAnchorId).toBe('hank-vance');
    expect(getUserMedia).toHaveBeenCalledOnce();
    expect(track.stop).not.toHaveBeenCalled();
    act(() => result.current.toggleSharedListening());
    say('hank-vance', 'Private after opt-out', 'user');
    expect(fixture.shareChatContext).toHaveBeenCalledTimes(2);
    act(() => result.current.stopMicrophone());
    expect(track.stop).toHaveBeenCalledOnce();
  });

});
