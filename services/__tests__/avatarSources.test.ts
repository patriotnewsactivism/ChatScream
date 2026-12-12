import { describe, it, expect, beforeEach, vi } from 'vitest';
import { SourceRegistry, sourceRegistry } from '../sourceRegistry';
import {
  STUDIO_PERSONAS,
  getStudioPersona,
  isStudioPersona,
  avatarSourceId,
  parseAvatarSourceId,
  avatarChannelId,
  defaultAvatarAudio,
  clampAvatarAudio,
  buildAvatarSourceConfig,
  createAvatarSceneSource,
  registerAvatarSource,
  attachAvatarFeed,
  releaseAvatarFeed,
  validateLiveKitFeedDescriptor,
  virtualStudioLayoutRects,
  placeAvatarsInScene,
  buildAnchorProgram,
  buildAvatarScriptFeed,
  sendAvatarScript,
  AvatarDirectorState,
} from '../avatarSources';

const fakeStream = () => {
  const track = { stop: vi.fn() } as unknown as MediaStreamTrack;
  return {
    getTracks: () => [track],
    getVideoTracks: () => [track],
    getAudioTracks: () => [track],
  } as unknown as MediaStream;
};

const overlaps = (
  a: { x: number; y: number; width: number; height: number },
  b: { x: number; y: number; width: number; height: number },
) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

const withinCanvas = (r: { x: number; y: number; width: number; height: number }) =>
  r.x >= 0 && r.y >= 0 && r.x + r.width <= 1280 && r.y + r.height <= 720;

describe('studio personas (item 23)', () => {
  it('ships Hank Vance and Marcus Cole as built-in personas', () => {
    expect(STUDIO_PERSONAS.map((p) => p.id)).toContain('hank-vance');
    expect(STUDIO_PERSONAS.map((p) => p.id)).toContain('marcus-cole');
    expect(getStudioPersona('marcus-cole')?.name).toBe('Marcus Cole');
    expect(getStudioPersona('hank-vance')?.title).toBe('Host, Bad Actors');
    expect(isStudioPersona('marcus-cole')).toBe(true);
    expect(isStudioPersona('nobody')).toBe(false);
    expect(getStudioPersona('nobody')).toBeNull();
  });
});

describe('on-screen anchors', () => {
  const anchors = STUDIO_PERSONAS.slice(0, 2).map((persona, index) => ({
    persona, connected: true, speaking: index === 1,
  }));

  it('adds live anchor layers without editing the selected scene', () => {
    const scene = { id: 'camera', name: 'Camera', sources: [] };
    const program = buildAnchorProgram(scene, anchors, 'corner');
    expect(program?.id).toBe(scene.id);
    expect(program?.sources.map((source) => source.deviceId)).toEqual(['avatar:marcus-cole', 'avatar:hank-vance']);
    expect(scene.sources).toEqual([]);
    expect(buildAnchorProgram(scene, [], 'corner')).toBe(scene);
  });

  it('keeps only the cued anchor and invited guest in an interview', () => {
    const program = buildAnchorProgram(null, anchors, 'interview', { id: 'g1', displayName: 'Guest' });
    expect(program?.sources.map((source) => source.deviceId)).toEqual(['avatar:hank-vance', 'guest:g1']);
  });
});

describe('avatar registry identity', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('uses a deterministic avatar:<personaId> id and parses it back', () => {
    expect(avatarSourceId('marcus-cole')).toBe('avatar:marcus-cole');
    expect(parseAvatarSourceId('avatar:marcus-cole')).toBe('marcus-cole');
    expect(parseAvatarSourceId('guest:g1')).toBeNull();
    expect(parseAvatarSourceId('avatar:')).toBeNull();
    expect(parseAvatarSourceId('')).toBeNull();
    expect(avatarChannelId('hank-vance')).toBe('avatar:hank-vance');
  });

  it('registers an avatar source in the registry under kind avatar', () => {
    const entry = registerAvatarSource(getStudioPersona('marcus-cole')!);
    expect(entry.id).toBe('avatar:marcus-cole');
    expect(entry.kind).toBe('avatar');
    expect(entry.name).toBe('Marcus Cole');
    expect(entry.avatar?.personaId).toBe('marcus-cole');
    const registry = new SourceRegistry();
    expect(registry.listSources('avatar')).toHaveLength(1);
    expect(registry.getSource('avatar:marcus-cole')?.avatar?.transport).toBe('mock');
  });

  it('re-registering the same persona keeps the same id', () => {
    const first = registerAvatarSource(getStudioPersona('hank-vance')!);
    const second = registerAvatarSource(getStudioPersona('hank-vance')!, { transport: 'webrtc' });
    expect(second.id).toBe(first.id);
    expect(second.avatar?.transport).toBe('webrtc');
  });

  it('attaches a live WebRTC feed only after registration, and releases it', () => {
    // A persona no earlier test registered, so the singleton registry
    // starts without it — attach must fail closed until registered.
    const testPersona = { id: 'test-anchor', name: 'Test Anchor', provider: 'mock' as const };
    expect(attachAvatarFeed('test-anchor', fakeStream())).toBe(false);
    registerAvatarSource(testPersona);
    expect(attachAvatarFeed('test-anchor', fakeStream())).toBe(true);
    // Live streams live on the singleton instance (in-memory only, never
    // persisted); a fresh registry only re-reads the metadata.
    expect(sourceRegistry.getLiveStream('avatar:test-anchor')).not.toBeNull();
    expect(releaseAvatarFeed('test-anchor')).toBe(true);
    expect(sourceRegistry.getLiveStream('avatar:test-anchor')).toBeNull();
    // Registry entry survives the release so the avatar can reconnect.
    const registry = new SourceRegistry();
    expect(registry.getSource('avatar:test-anchor')).not.toBeNull();
  });
});

describe('avatar scene sources', () => {
  it('creates a first-class avatar scene source bound to the registry id', () => {
    const source = createAvatarSceneSource(getStudioPersona('hank-vance')!, {
      x: 0,
      y: 0,
      width: 632,
      height: 720,
    });
    expect(source.type).toBe('avatar');
    expect(source.deviceId).toBe('avatar:hank-vance');
    expect(source.name).toBe('Hank Vance');
    expect(source.isVisible).toBe(true);
    expect(source.avatar?.personaId).toBe('hank-vance');
    expect(source.volume).toBe(0.8);
  });

  it('carries per-avatar audio config onto the scene source', () => {
    const source = createAvatarSceneSource(
      getStudioPersona('marcus-cole')!,
      { x: 0, y: 0, width: 1280, height: 720 },
      { audio: { volume: 0.5, isMuted: true } },
    );
    expect(source.avatar?.audio).toEqual({ volume: 0.5, isMuted: true, solo: false });
    expect(source.volume).toBe(0.5);
    expect(source.isMuted).toBe(true);
  });

  it('buildAvatarSourceConfig defaults to the mock transport', () => {
    const config = buildAvatarSourceConfig(getStudioPersona('marcus-cole')!);
    expect(config.transport).toBe('mock');
    expect(config.provider).toBe('mock');
    expect(config.audio.volume).toBe(0.8);
  });
});

describe('avatar audio config', () => {
  it('defaults to 0.8 volume, unmuted', () => {
    expect(defaultAvatarAudio()).toEqual({ volume: 0.8, isMuted: false, solo: false });
  });

  it('clamps volume to 0..1 and falls back on non-finite input', () => {
    expect(clampAvatarAudio({ volume: 2 }).volume).toBe(1);
    expect(clampAvatarAudio({ volume: -1 }).volume).toBe(0);
    expect(clampAvatarAudio({ volume: Number.NaN }).volume).toBe(0.8);
    expect(clampAvatarAudio({}).volume).toBe(0.8);
    expect(clampAvatarAudio({ isMuted: true }).isMuted).toBe(true);
  });
});

describe('LiveKit feed descriptor validation', () => {
  it('fails closed with every missing piece listed', () => {
    const result = validateLiveKitFeedDescriptor({});
    expect(result.valid).toBe(false);
    expect(result.problems).toHaveLength(3);
  });

  it('rejects a non-URL room address', () => {
    const result = validateLiveKitFeedDescriptor({
      roomUrl: 'not-a-url',
      roomName: 'studio',
      token: 'tok',
    });
    expect(result.valid).toBe(false);
    expect(result.problems.some((p) => p.includes('room URL'))).toBe(true);
  });

  it('accepts a complete descriptor', () => {
    expect(
      validateLiveKitFeedDescriptor({
        roomUrl: 'wss://livekit.example.test',
        roomName: 'studio',
        token: 'server-minted-token',
      }),
    ).toEqual({ valid: true, problems: [] });
  });
});

describe('virtual-studio layouts', () => {
  it('solo is one full-frame rect', () => {
    expect(virtualStudioLayoutRects('solo', 1)).toEqual([{ x: 0, y: 0, width: 1280, height: 720 }]);
    expect(virtualStudioLayoutRects('solo', 0)).toEqual([]);
  });

  it('duo and interview are two non-overlapping halves inside the canvas', () => {
    for (const layout of ['duo', 'interview'] as const) {
      const rects = virtualStudioLayoutRects(layout, 2);
      expect(rects).toHaveLength(2);
      expect(rects.every(withinCanvas)).toBe(true);
      expect(overlaps(rects[0], rects[1])).toBe(false);
    }
  });

  it('grid is a 2x2 of non-overlapping cells inside the canvas', () => {
    const rects = virtualStudioLayoutRects('grid', 4);
    expect(rects).toHaveLength(4);
    expect(rects.every(withinCanvas)).toBe(true);
    for (let i = 0; i < rects.length; i++) {
      for (let j = i + 1; j < rects.length; j++) {
        expect(overlaps(rects[i], rects[j])).toBe(false);
      }
    }
  });

  it('more than two slots in duo falls back to the grid instead of overlapping', () => {
    const rects = virtualStudioLayoutRects('duo', 3);
    expect(rects).toHaveLength(3);
    expect(overlaps(rects[0], rects[1])).toBe(false);
    expect(overlaps(rects[0], rects[2])).toBe(false);
  });

  it('scales rects to a different canvas size', () => {
    const rects = virtualStudioLayoutRects('solo', 1, 640, 360);
    expect(rects).toEqual([{ x: 0, y: 0, width: 640, height: 360 }]);
  });

  it('placeAvatarsInScene re-stages sources and keeps their ids', () => {
    const marcus = createAvatarSceneSource(getStudioPersona('marcus-cole')!, { x: 0, y: 0, width: 1280, height: 720 });
    const hank = createAvatarSceneSource(getStudioPersona('hank-vance')!, { x: 0, y: 0, width: 1280, height: 720 });
    const placed = placeAvatarsInScene([marcus, hank], 'duo');
    expect(placed.map((s) => s.id)).toEqual([marcus.id, hank.id]);
    expect(placed[0]).toMatchObject({ x: 0, y: 0, width: 632, height: 720 });
    expect(placed[1]).toMatchObject({ x: 648, y: 0, width: 632, height: 720 });
  });
});

describe('avatar script feed (teleprompter)', () => {
  it('splits a script into cue lines and drops blanks', () => {
    const feed = buildAvatarScriptFeed('marcus-cole', 'Welcome back.\n\nTonight: the record.\n');
    expect(feed.personaId).toBe('marcus-cole');
    expect(feed.cues).toEqual(['Welcome back.', 'Tonight: the record.']);
    expect(feed.command).toEqual({ type: 'set-script', text: 'Welcome back.\n\nTonight: the record.' });
  });

  it('an empty script never feeds the prompter', () => {
    expect(sendAvatarScript('marcus-cole', '   \n  ')).toBeNull();
    expect(buildAvatarScriptFeed('marcus-cole', '').cues).toEqual([]);
  });
});

describe('AvatarDirectorState — item 22 AI-producer seam', () => {
  it('feeds a script, tracks cues, and advances them', () => {
    const state = new AvatarDirectorState();
    const feed = state.feedScript('marcus-cole', 'Line one.\nLine two.\nLine three.');
    expect(feed?.cues).toHaveLength(3);
    const entry = state.getAvatarState('marcus-cole');
    expect(entry?.cueIndex).toBe(0);
    expect(entry?.lastLine).toBe('Line one.');
    expect(state.nextCue('marcus-cole')).toBe('Line two.');
    expect(state.nextCue('marcus-cole')).toBe('Line three.');
    expect(state.nextCue('marcus-cole')).toBeNull();
  });

  it('cueAvatar makes one avatar speak and idles the others', () => {
    const state = new AvatarDirectorState();
    state.addAvatar('marcus-cole');
    state.addAvatar('hank-vance');
    expect(state.cueAvatar('hank-vance')).toBe(true);
    expect(state.getAvatarState('hank-vance')?.status).toBe('speaking');
    expect(state.cueAvatar('marcus-cole')).toBe(true);
    expect(state.getAvatarState('hank-vance')?.status).toBe('idle');
    expect(state.getAvatarState('marcus-cole')?.status).toBe('speaking');
  });

  it('setAvatarSpeaking, unknown personas and removal fail cleanly', () => {
    const state = new AvatarDirectorState();
    expect(state.cueAvatar('nobody')).toBe(false);
    expect(state.setAvatarSpeaking('nobody', 'speaking')).toBe(false);
    expect(state.nextCue('nobody')).toBeNull();
    expect(state.getAvatarState('nobody')).toBeNull();
    expect(state.feedScript('nobody', '   ')).toBeNull();
    state.addAvatar('hank-vance');
    expect(state.setAvatarSpeaking('hank-vance', 'listening')).toBe(true);
    expect(state.listAvatars()).toHaveLength(1);
    expect(state.removeAvatar('hank-vance')).toBe(true);
    expect(state.removeAvatar('hank-vance')).toBe(false);
    expect(state.listAvatars()).toHaveLength(0);
  });
});
