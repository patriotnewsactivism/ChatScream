/**
 * Shared fakes for audio tests: a fake AudioContext that records the graph
 * it was asked to build, plus fake MediaStreams / media elements.
 */
import { vi } from 'vitest';

export class FakeAudioParam {
  value = 1;
  setTargetAtTime = vi.fn((v: number) => {
    this.value = v;
  });
  linearRampToValueAtTime = vi.fn((v: number) => {
    this.value = v;
  });
  cancelScheduledValues = vi.fn();
}

export class FakeAudioNode {
  outputs: FakeAudioNode[] = [];
  connect = vi.fn((target: FakeAudioNode) => {
    this.outputs.push(target);
    return target as unknown as AudioNode;
  });
  disconnect = vi.fn(() => {
    this.outputs = [];
  });
}

export class FakeGainNode extends FakeAudioNode {
  gain = new FakeAudioParam();
}

export class FakeAnalyserNode extends FakeAudioNode {
  fftSize = 512;
  frequencyBinCount = 256;
  /** Time-domain data returned to getByteTimeDomainData (128 = silence). */
  timeData = new Uint8Array(512).fill(128);
  getByteTimeDomainData = vi.fn((arr: Uint8Array) => {
    arr.set(this.timeData.subarray(0, arr.length));
  });
}

export class FakeDynamicsCompressorNode extends FakeAudioNode {
  threshold = new FakeAudioParam();
  knee = new FakeAudioParam();
  ratio = new FakeAudioParam();
  attack = new FakeAudioParam();
  release = new FakeAudioParam();
}

export class FakeBiquadFilterNode extends FakeAudioNode {
  type: BiquadFilterType = 'highpass';
  frequency = new FakeAudioParam();
}

export const fakeMixTrack = { id: 'mix-audio', kind: 'audio' };

export class FakeMediaStreamDestination extends FakeAudioNode {
  stream = {
    getAudioTracks: () => [fakeMixTrack],
    getVideoTracks: () => [],
  } as unknown as MediaStream;
}

export class FakeAudioContext {
  state: AudioContextState = 'suspended';
  currentTime = 0;
  sampleRate = 48000;
  destination = new FakeAudioNode();
  created: Array<{ kind: string; node: FakeAudioNode }> = [];
  resume = vi.fn(async () => {
    this.state = 'running';
  });
  suspend = vi.fn(async () => {
    this.state = 'suspended';
  });
  close = vi.fn(async () => {
    this.state = 'closed';
  });
  private track<T extends FakeAudioNode>(kind: string, node: T): T {
    this.created.push({ kind, node });
    return node;
  }
  createGain = () => this.track('gain', new FakeGainNode());
  createAnalyser = () => this.track('analyser', new FakeAnalyserNode());
  createDynamicsCompressor = () =>
    this.track('compressor', new FakeDynamicsCompressorNode());
  createBiquadFilter = () => this.track('filter', new FakeBiquadFilterNode());
  createMediaStreamDestination = () =>
    this.track('destination', new FakeMediaStreamDestination());
  createMediaStreamSource = vi.fn((_stream: MediaStream) =>
    this.track('streamSource', new FakeAudioNode()),
  );
  createMediaElementSource = vi.fn((_el: HTMLMediaElement) =>
    this.track('elementSource', new FakeAudioNode()),
  );
}

export const nodesOf = (ctx: FakeAudioContext, kind: string) =>
  ctx.created.filter((c) => c.kind === kind).map((c) => c.node);

export const analysersOf = (ctx: FakeAudioContext) =>
  nodesOf(ctx, 'analyser') as FakeAnalyserNode[];

/** The analyser created for the Nth channel (index 0 is the master analyser). */
export const channelAnalyser = (ctx: FakeAudioContext, n: number) =>
  analysersOf(ctx)[n + 1];

export const setAllAnalysersLoud = (ctx: FakeAudioContext) => {
  for (const a of analysersOf(ctx)) a.timeData.fill(255);
};

export const setAllAnalysersSilent = (ctx: FakeAudioContext) => {
  for (const a of analysersOf(ctx)) a.timeData.fill(128);
};

// ── fake media ─────────────────────────────────────────────────────────────

export const makeTrack = () => {
  const listeners = new Map<string, Array<() => void>>();
  return {
    id: `track-${Math.random().toString(36).slice(2, 8)}`,
    kind: 'audio',
    enabled: true,
    readyState: 'live',
    addEventListener: vi.fn((type: string, cb: () => void) => {
      const list = listeners.get(type) ?? [];
      list.push(cb);
      listeners.set(type, list);
    }),
    removeEventListener: vi.fn((type: string, cb: () => void) => {
      const list = listeners.get(type) ?? [];
      listeners.set(
        type,
        list.filter((c) => c !== cb),
      );
    }),
    fire: (type: string) => {
      for (const cb of listeners.get(type) ?? []) cb();
    },
    stop: vi.fn(),
    getSettings: () => ({}),
  };
};

export type FakeTrack = ReturnType<typeof makeTrack>;

export const makeStream = (trackCount = 1) => {
  const tracks = Array.from({ length: trackCount }, () => makeTrack());
  return {
    tracks,
    getAudioTracks: () => tracks as unknown as MediaStreamTrack[],
    getVideoTracks: () => [] as MediaStreamTrack[],
    getTracks: () => tracks as unknown as MediaStreamTrack[],
  } as unknown as MediaStream;
};

export const makeElement = (src = 'https://example.com/video.mp4') => {
  return {
    src,
    currentSrc: src,
    muted: true,
    volume: 0.5,
    play: vi.fn(),
    pause: vi.fn(),
  } as unknown as HTMLMediaElement;
};

/** Install the fake as window.AudioContext; returns the created instances. */
export const installFakeAudioContext = () => {
  const instances: FakeAudioContext[] = [];
  const Original = window.AudioContext;
  const Ctor = function (this: unknown) {
    const ctx = new FakeAudioContext();
    instances.push(ctx);
    return ctx as unknown as AudioContext;
  } as unknown as typeof AudioContext;
  window.AudioContext = Ctor;
  return {
    instances,
    restore: () => {
      window.AudioContext = Original;
    },
  };
};
