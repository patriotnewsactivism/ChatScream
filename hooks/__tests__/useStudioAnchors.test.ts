import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getStudioPersona } from '../../services/avatarSources';
import type { AggregatedMessage } from '../../services/chatAggregator';
import { useStudioAnchors } from '../useStudioAnchors';

const fixture = vi.hoisted(() => ({
  shareChatContext: vi.fn(() => true),
  respondToChat: vi.fn((_session: unknown, _prompt: string) => true),
  connect: vi.fn(async (personaId: string, _options: { onHostSpeech: () => void }) => ({
    personaId, stream: null, hasMedia: true,
  })),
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
    connect = fixture.connect;
    disconnect = fixture.disconnect;
    shareChatContext = fixture.shareChatContext;
    respondToChat = fixture.respondToChat;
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

const connectAnchor = async (messages: AggregatedMessage[] = [], isBroadcasting = false) => {
  const hook = renderHook(
    ({ chat, live }) => useStudioAnchors('test-session', null, chat, live),
    { initialProps: { chat: messages, live: isBroadcasting } },
  );
  act(() => hook.result.current.connect(getStudioPersona('marcus-cole')!));
  await waitFor(() => expect(hook.result.current.active[0]?.connected).toBe(true));
  return hook;
};

describe('studio anchor conversation', () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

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

  it('answers public chat aloud only on program and rate-limits subsequent replies', async () => {
    const recentChat = [
      message('viewer', 'youtube', 'Can you explain what happens next?'),
      message('old', 'youtube', 'Expired question'),
      message('studio', 'local', 'Private studio message'),
      message('bot', 'facebook', '[AI Co-Host] Automated response'),
    ];
    recentChat[1].createdAt = new Date(Date.now() - 120_000);
    const { result, rerender } = await connectAnchor(recentChat);
    vi.useFakeTimers();

    act(() => result.current.toggleChat('marcus-cole', 'auto'));
    expect(fixture.respondToChat).not.toHaveBeenCalled();

    rerender({ chat: recentChat, live: true });
    act(() => vi.advanceTimersByTime(3_000));
    expect(fixture.respondToChat).not.toHaveBeenCalled();

    act(() => {
      result.current.setProgramAnchorIds(['marcus-cole']);
      vi.advanceTimersByTime(3_000);
    });
    expect(fixture.respondToChat).toHaveBeenCalledOnce();
    const prompt = fixture.respondToChat.mock.calls[0][1];
    expect(prompt).toContain('Address the livestream audience aloud now');
    expect(prompt).toContain('Can you explain what happens next?');
    expect(prompt).not.toMatch(/Expired question|Private studio message|Automated response/);

    const newChat = [...recentChat, message('new', 'twitch', 'New question from Twitch')];
    rerender({ chat: newChat, live: true });
    act(() => vi.advanceTimersByTime(27_000));
    expect(fixture.respondToChat).toHaveBeenCalledOnce();
    act(() => vi.advanceTimersByTime(3_000));
    expect(fixture.respondToChat).toHaveBeenCalledTimes(2);
    expect(fixture.respondToChat.mock.calls[1][1]).toContain('New question from Twitch');
    expect(fixture.respondToChat.mock.calls[1][1]).not.toContain('Can you explain');

    rerender({ chat: [...newChat, message('later', 'youtube', 'Off-air comment')], live: false });
    act(() => vi.advanceTimersByTime(33_000));
    expect(fixture.respondToChat).toHaveBeenCalledTimes(2);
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
    expect(result.current.micHeard).toBe(false);
    act(() => fixture.connect.mock.lastCall?.[1].onHostSpeech());
    expect(result.current.micHeard).toBe(true);

    act(() => result.current.remove('marcus-cole'));
    expect(track.stop).toHaveBeenCalledOnce();
    expect(result.current.micAnchorId).toBeNull();
    expect(result.current.micHeard).toBe(false);
  });
});
