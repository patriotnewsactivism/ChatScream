import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getStudioPersona } from '../../services/avatarSources';
import type { AggregatedMessage } from '../../services/chatAggregator';
import { useStudioAnchors } from '../useStudioAnchors';

const fixture = vi.hoisted(() => ({
  shareChatContext: vi.fn(),
  disconnect: vi.fn(),
  setSource: vi.fn(),
  close: vi.fn(),
  audioInput: {} as MediaStream,
}));

vi.mock('../../services/aiClient', () => ({
  requestAnamStatus: async () => ({
    configured: true,
    personas: [{ studioPersonaId: 'marcus-cole', anamPersonaId: 'anam-test' }],
  }),
}));

vi.mock('../../services/avatarProviders', () => ({
  AnamAvatarProvider: class {
    connect = async (personaId: string) => ({ personaId, stream: null, hasMedia: true });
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
  beforeEach(() => vi.clearAllMocks());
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
});
