/**
 * AudioMixerEngine tests — the mixing engine is framework-free, so it is
 * tested directly against a fake AudioContext that records the graph it
 * was asked to build. Real audible behaviour (clipping, echo, sync) cannot
 * be proven headlessly; what these tests prove is the graph shape, the
 * control behaviour and the attach/detach lifecycle.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  AudioMixerEngine,
  COMPRESSOR_CONFIG,
  LIMITER_CONFIG,
  DUCK_DEPTH,
  DUCK_THRESHOLD_RMS,
  MIC_HIGHPASS_HZ,
} from '../audioMixer';

import {
  FakeAudioContext,
  FakeAudioNode,
  FakeBiquadFilterNode,
  FakeDynamicsCompressorNode,
  FakeGainNode,
  analysersOf,
  channelAnalyser,
  makeElement,
  makeStream,
  nodesOf,
  setAllAnalysersLoud,
  setAllAnalysersSilent,
  type FakeTrack,
} from './fakeAudio';

// ── helpers ────────────────────────────────────────────────────────────────

const compressorsOf = (ctx: FakeAudioContext) =>
  nodesOf(ctx, 'compressor') as FakeDynamicsCompressorNode[];

const engineWithCtx = () => {
  const ctx = new FakeAudioContext();
  const engine = new AudioMixerEngine({
    createContext: () => ctx as unknown as AudioContext,
  });
  return { ctx, engine };
};

describe('AudioMixerEngine', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('builds a master chain of compressor then limiter into the program destination', () => {
    const { ctx, engine } = engineWithCtx();
    const program = engine.initialize();

    expect(program).toBeDefined();
    expect(program.getAudioTracks().length).toBe(1);

    const [compressor, limiter] = compressorsOf(ctx);
    expect(compressor).toBeDefined();
    expect(limiter).toBeDefined();
    expect(compressor.threshold.value).toBe(COMPRESSOR_CONFIG.threshold);
    expect(compressor.ratio.value).toBe(COMPRESSOR_CONFIG.ratio);
    expect(limiter.threshold.value).toBe(LIMITER_CONFIG.threshold);
    expect(limiter.ratio.value).toBe(LIMITER_CONFIG.ratio);

    // Compressor feeds the limiter, the limiter feeds the master analyser,
    // and the analyser feeds the MediaStreamDestination.
    expect(compressor.outputs).toContain(limiter);
    const masterAnalyser = analysersOf(ctx).find((a) => limiter.outputs.includes(a));
    expect(masterAnalyser).toBeDefined();
    const dest = nodesOf(ctx, 'destination')[0];
    expect(masterAnalyser!.outputs).toContain(dest);
  });

  it('exposes the limiter ceiling at -1 dBFS with a brick-wall ratio', () => {
    expect(LIMITER_CONFIG.threshold).toBe(-1);
    expect(LIMITER_CONFIG.ratio).toBeGreaterThanOrEqual(20);
  });

  it('resumes a suspended context on initialize and on resume()', async () => {
    const { ctx, engine } = engineWithCtx();
    expect(ctx.state).toBe('suspended');
    engine.initialize();
    await vi.waitFor(() => expect(ctx.resume).toHaveBeenCalled());
    expect(ctx.state).toBe('running');

    ctx.state = 'suspended';
    await engine.resume();
    expect(ctx.state).toBe('running');
    expect(engine.contextState).toBe('running');
  });

  it('meters move with input and sit at zero on silence', () => {
    const { ctx, engine } = engineWithCtx();
    engine.initialize();
    const mic = makeStream();
    expect(engine.attachStream('mic', mic, 'mic')).toBe(true);

    setAllAnalysersSilent(ctx);
    expect(engine.getLevels().channels['mic']).toBe(0);

    const micAnalyser = channelAnalyser(ctx, 0);
    micAnalyser.timeData.fill(255);
    const loud = engine.getLevels().channels['mic'] as number;
    expect(loud).toBeGreaterThan(0.9);

    micAnalyser.timeData.fill(200);
    const mid = engine.getLevels().channels['mic'] as number;
    expect(mid).toBeGreaterThan(0);
    expect(mid).toBeLessThan(loud);
  });

  it('applies per-source volume, mute and solo', () => {
    const { ctx, engine } = engineWithCtx();
    engine.initialize();
    engine.attachStream('mic', makeStream(), 'mic');
    engine.attachElement('music', makeElement(), 'music');

    engine.setVolume('music', 0.4);
    const music = engine.getChannel('music');
    expect(music?.volume).toBe(0.4);

    engine.setMuted('music', true);
    expect(engine.getChannel('music')?.muted).toBe(true);

    // Solo the music: the mic's mute gate closes, the music's stays open.
    engine.setMuted('music', false);
    engine.setSolo('music', true);
    const micNodes = engine.listChannels().find((c) => c.id === 'mic');
    expect(micNodes?.solo).toBe(false);
    // The mic fader chain ends in a mute gain of 0 while soloed out.
    const gains = nodesOf(ctx, 'gain') as FakeGainNode[];
    const micMuteGain = gains.find((g) => g.gain.value === 0);
    expect(micMuteGain).toBeDefined();

    engine.setSolo('music', false);
    const reopened = gains.some((g) => g.gain.value === 1);
    expect(reopened).toBe(true);
  });

  it('ducks music while the mic is speaking and releases when speech stops', () => {
    const { ctx, engine } = engineWithCtx();
    engine.initialize();
    engine.attachStream('mic', makeStream(), 'mic');
    const musicEl = makeElement();
    engine.attachElement('music', musicEl, 'music');

    // Find the music channel's duck gain: the last gain node created for
    // the music channel chain. Drive ticks and watch the duck level.
    expect(engine.getDuckLevel()).toBe(1);

    // Mic loud -> ducking engages.
    const micAnalyser = channelAnalyser(ctx, 0);
    micAnalyser.timeData.fill(255);
    for (let i = 0; i < 10; i++) engine.tick();
    expect(engine.getDuckLevel()).toBeLessThan(0.6);
    expect(engine.getDuckLevel()).toBeGreaterThanOrEqual(DUCK_DEPTH - 0.01);

    // Mic silent -> ducking releases back to full level.
    micAnalyser.timeData.fill(128);
    for (let i = 0; i < 40; i++) engine.tick();
    expect(engine.getDuckLevel()).toBeGreaterThan(0.95);
  });

  it('does not duck when ducking is disabled', () => {
    const { ctx, engine } = engineWithCtx();
    engine.initialize();
    engine.attachStream('mic', makeStream(), 'mic');
    engine.attachElement('music', makeElement(), 'music');
    engine.setDuckingEnabled(false);

    const micAnalyser = channelAnalyser(ctx, 0);
    micAnalyser.timeData.fill(255);
    for (let i = 0; i < 10; i++) engine.tick();
    expect(engine.getDuckLevel()).toBe(1);
  });

  it('does not duck for mic levels below the speech threshold', () => {
    const { ctx, engine } = engineWithCtx();
    engine.initialize();
    engine.attachStream('mic', makeStream(), 'mic');
    engine.attachElement('music', makeElement(), 'music');

    // Barely-above-silence data: RMS below DUCK_THRESHOLD_RMS.
    const micAnalyser = channelAnalyser(ctx, 0);
    micAnalyser.timeData.fill(128 + Math.round(DUCK_THRESHOLD_RMS * 128 * 0.5));
    for (let i = 0; i < 10; i++) engine.tick();
    expect(engine.getDuckLevel()).toBe(1);
  });

  it('puts a high-pass filter on the mic channel and none on music', () => {
    const { ctx, engine } = engineWithCtx();
    engine.initialize();
    engine.attachStream('mic', makeStream(), 'mic');
    engine.attachElement('music', makeElement(), 'music');

    const filters = nodesOf(ctx, 'filter') as FakeBiquadFilterNode[];
    expect(filters.length).toBe(1);
    expect(filters[0].type).toBe('highpass');
    expect(filters[0].frequency.value).toBe(MIC_HIGHPASS_HZ);
  });

  it('attaches each stream once, detaches cleanly, and never re-attaches a dead stream', () => {
    const { ctx, engine } = engineWithCtx();
    engine.initialize();
    const stream = makeStream();
    const track = (stream as unknown as { tracks: FakeTrack[] }).tracks[0];

    expect(engine.attachStream('mic', stream, 'mic')).toBe(true);
    const sourceCalls = ctx.createMediaStreamSource.mock.calls.length;
    expect(engine.attachStream('mic', stream, 'mic')).toBe(true);
    expect(ctx.createMediaStreamSource.mock.calls.length).toBe(sourceCalls);

    // A second channel cannot claim the same stream.
    expect(engine.attachStream('screen', stream, 'screen')).toBe(false);

    // Track ends -> channel auto-detaches.
    track.fire('ended');
    expect(engine.getChannel('mic')).toBeNull();

    // The same dead stream is refused afterwards.
    expect(engine.attachStream('mic', stream, 'mic')).toBe(false);
    expect(engine.attachStream('screen', stream, 'screen')).toBe(false);
  });

  it('manual detach disconnects the source node and removes the channel', () => {
    const { ctx, engine } = engineWithCtx();
    engine.initialize();
    engine.attachStream('mic', makeStream(), 'mic');
    const source = nodesOf(ctx, 'streamSource')[0];
    expect(engine.detach('mic')).toBe(true);
    expect(source.disconnect).toHaveBeenCalled();
    expect(engine.getChannel('mic')).toBeNull();
    expect(engine.detach('mic')).toBe(false);
  });

  it('refuses streams with no audio tracks', () => {
    const { engine } = engineWithCtx();
    engine.initialize();
    const silent = { getAudioTracks: () => [], getVideoTracks: () => [] } as unknown as MediaStream;
    expect(engine.attachStream('mic', silent, 'mic')).toBe(false);
    expect(engine.getChannel('mic')).toBeNull();
  });

  it('takes over a media element on attach and restores it on detach', () => {
    const { ctx, engine } = engineWithCtx();
    engine.initialize();
    const el = makeElement();
    expect(el.muted).toBe(true);
    expect(el.volume).toBe(0.5);

    expect(engine.attachElement('video', el, 'video')).toBe(true);
    expect(el.muted).toBe(false);
    expect(el.volume).toBe(1);

    // Second attach of the same element is a no-op, not a second source.
    const calls = ctx.createMediaElementSource.mock.calls.length;
    expect(engine.attachElement('video', el, 'video')).toBe(true);
    expect(ctx.createMediaElementSource.mock.calls.length).toBe(calls);

    expect(engine.detach('video')).toBe(true);
    expect(el.muted).toBe(true);
    expect(el.volume).toBe(0.5);
  });

  it('keeps config set before attach and applies it when the source arrives', () => {
    const { engine } = engineWithCtx();
    engine.initialize();
    engine.setVolume('music', 0.25);
    engine.setMuted('music', true);
    engine.attachElement('music', makeElement(), 'music');
    const music = engine.getChannel('music');
    expect(music?.volume).toBe(0.25);
    expect(music?.muted).toBe(true);
  });

  it('monitor is off by default and toggles the monitor gain', () => {
    const { ctx, engine } = engineWithCtx();
    engine.initialize();
    expect(engine.isMonitorEnabled()).toBe(false);

    engine.setMonitorEnabled(true);
    expect(engine.isMonitorEnabled()).toBe(true);
    const monitorGain = (nodesOf(ctx, 'gain') as FakeGainNode[]).find((g) =>
      g.outputs.includes(ctx.destination as unknown as FakeAudioNode),
    );
    expect(monitorGain).toBeDefined();
    expect(monitorGain!.gain.value).toBe(1);

    engine.setMonitorEnabled(false);
    expect(monitorGain!.gain.value).toBe(0);
  });

  it('an off-program channel leaves the program bus but still reaches the monitor', () => {
    const { ctx, engine } = engineWithCtx();
    engine.initialize();
    engine.setMonitorEnabled(true);
    engine.attachStream('guest:g1', makeStream(), 'guest', { name: 'Ann' });
    const gains = nodesOf(ctx, 'gain') as FakeGainNode[];
    const monitorGain = gains.find((g) => g.outputs.includes(ctx.destination as unknown as FakeAudioNode))!;
    const talkback = gains.find((g) => g.outputs.includes(monitorGain) && !g.outputs.includes(ctx.destination as unknown as FakeAudioNode))!;
    const duck = gains.find((g) => g.outputs.includes(talkback))!;
    const programSend = duck.outputs.find((n) => n !== talkback) as FakeGainNode;
    expect(talkback).toBeDefined();
    expect(programSend).toBeDefined();

    // On program by default: program send open, talkback closed.
    expect(engine.getChannel('guest:g1')?.onProgram).toBe(true);
    expect(programSend.gain.value).toBe(1);
    expect(talkback.gain.value).toBe(0);

    engine.setOnProgram('guest:g1', false);
    expect(engine.getChannel('guest:g1')?.onProgram).toBe(false);
    expect(programSend.gain.value).toBe(0);
    expect(talkback.gain.value).toBe(1);

    engine.setOnProgram('guest:g1', true);
    expect(programSend.gain.value).toBe(1);
    expect(talkback.gain.value).toBe(0);
  });

  it('off-program config set before attach is applied on attach', () => {
    const { engine } = engineWithCtx();
    engine.initialize();
    engine.setOnProgram('guest:g2', false);
    engine.attachStream('guest:g2', makeStream(), 'guest');
    expect(engine.getChannel('guest:g2')?.onProgram).toBe(false);
  });

  it('master level reflects the post-limiter analyser', () => {
    const { ctx, engine } = engineWithCtx();
    engine.initialize();
    setAllAnalysersSilent(ctx);
    expect(engine.getLevels().master).toBe(0);
    setAllAnalysersLoud(ctx);
    expect(engine.getLevels().master).toBeGreaterThan(0.9);
  });

  it('dispose clears channels and closes the context', async () => {
    const { ctx, engine } = engineWithCtx();
    engine.initialize();
    engine.attachStream('mic', makeStream(), 'mic');
    engine.attachElement('music', makeElement(), 'music');
    expect(engine.listChannels().length).toBe(2);

    engine.dispose();
    expect(engine.listChannels().length).toBe(0);
    expect(engine.initialized).toBe(false);
    expect(engine.getProgramStream()).toBeNull();
    expect(ctx.close).toHaveBeenCalled();
  });
});

describe('AudioMixerEngine — local studio sound', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  /** The gain node feeding the speakers that is NOT the headphone monitor. */
  const listenBus = (ctx: FakeAudioContext): FakeGainNode => {
    const gains = nodesOf(ctx, 'gain') as FakeGainNode[];
    const [compressor] = compressorsOf(ctx);
    const limiter = compressor.outputs[0] as unknown as FakeDynamicsCompressorNode;
    // limiter ──► master analyser (program) and ──► monitor gain (speakers).
    const fromLimiter = limiter.outputs.find(
      (n) => n !== limiter.outputs[0],
    ) as FakeGainNode | undefined;
    const toDestination = gains.filter((g) =>
      g.outputs.includes(ctx.destination as unknown as FakeAudioNode),
    );
    expect(toDestination.length).toBe(2);
    const bus = toDestination.find((g) => g !== fromLimiter)!;
    expect(bus).toBeDefined();
    return bus;
  };

  /** The listen send for the Nth channel (0 = first attached channel). */
  const listenSendOf = (ctx: FakeAudioContext, n: number): FakeGainNode => {
    const analyser = channelAnalyser(ctx, n);
    const fader = analyser.outputs[0] as FakeGainNode;
    const mute = fader.outputs[0] as FakeGainNode;
    const duck = mute.outputs[0] as FakeGainNode;
    // duck feeds program, talkback and listen sends, in that order.
    return duck.outputs[2] as FakeGainNode;
  };

  it('is on by default and plays non-mic channels to the speakers', () => {
    const { ctx, engine } = engineWithCtx();
    engine.initialize();
    expect(engine.isLocalListenEnabled()).toBe(true);
    engine.attachStream('avatar:a1', makeStream(), 'avatar');
    engine.attachStream('mic', makeStream(), 'mic');

    const bus = listenBus(ctx);
    expect(bus.gain.value).toBe(1);
    // The avatar is audible locally even though the headphone monitor is off.
    expect(engine.isMonitorEnabled()).toBe(false);
    expect(listenSendOf(ctx, 0).gain.value).toBe(1);
    // The mic is never sent to the local bus: that is the feedback path.
    expect(listenSendOf(ctx, 1).gain.value).toBe(0);
  });

  it('closes the local sends while the headphone monitor is on', () => {
    const { ctx, engine } = engineWithCtx();
    engine.initialize();
    engine.attachStream('avatar:a1', makeStream(), 'avatar');
    const send = listenSendOf(ctx, 0);
    expect(send.gain.value).toBe(1);

    engine.setMonitorEnabled(true);
    expect(send.gain.value).toBe(0);

    engine.setMonitorEnabled(false);
    expect(send.gain.value).toBe(1);
  });

  it('turns local sound off and back on', () => {
    const { ctx, engine } = engineWithCtx();
    engine.initialize();
    engine.attachStream('guest:g1', makeStream(), 'guest');
    const send = listenSendOf(ctx, 0);

    engine.setLocalListenEnabled(false);
    expect(engine.isLocalListenEnabled()).toBe(false);
    expect(send.gain.value).toBe(0);
    expect(listenBus(ctx).gain.value).toBe(0);

    engine.setLocalListenEnabled(true);
    expect(send.gain.value).toBe(1);
    expect(listenBus(ctx).gain.value).toBe(1);
  });

  it('a muted channel is silent on the local bus too', () => {
    const { ctx, engine } = engineWithCtx();
    engine.initialize();
    engine.attachStream('avatar:a1', makeStream(), 'avatar');
    const analyser = channelAnalyser(ctx, 0);
    const fader = analyser.outputs[0] as FakeGainNode;
    const mute = fader.outputs[0] as FakeGainNode;

    engine.setMuted('avatar:a1', true);
    expect(mute.gain.value).toBe(0);
    engine.setMuted('avatar:a1', false);
    expect(mute.gain.value).toBe(1);
  });
});
