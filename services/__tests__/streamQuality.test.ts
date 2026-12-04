import { describe, it, expect } from 'vitest';
import {
  QUALITY_PROFILES,
  QUALITY_ORDER,
  StreamQualityController,
  qualityProfileForResolution,
  type QualitySignals,
} from '../streamQuality';
import { OUTPUT_PROFILES } from '../compositor/profiles';

/** Healthy signals: ample upload, fast encoder, empty queue, cool device. */
const goodSignals = (overrides: Partial<QualitySignals> = {}): QualitySignals => ({
  throughputKbps: 12_000,
  encoderFrameMs: 5,
  droppedFrames: 0,
  queueBytes: 0,
  droppedChunksDelta: 0,
  memoryPressure: 0.2,
  level: 'green',
  fps: 60,
  ...overrides,
});

/** Controller with a controllable clock (ms). */
const makeController = (initialProfile: 'emergency' | 'low' | 'mobile' | 'professional' | 'high' = 'mobile') => {
  let now = 0;
  const controller = new StreamQualityController({
    initialProfile,
    now: () => now,
  });
  return {
    controller,
    advance: (ms: number) => {
      now += ms;
    },
  };
};

describe('quality profiles (docx item 5)', () => {
  it('defines the five docx profiles with resolution, fps and bitrate', () => {
    expect(QUALITY_PROFILES.emergency).toMatchObject({
      compositorProfile: '360p',
      frameRate: 24,
      videoBitrateBps: 600_000,
    });
    expect(QUALITY_PROFILES.low).toMatchObject({
      compositorProfile: '480p',
      frameRate: 30,
      videoBitrateBps: 1_200_000,
    });
    expect(QUALITY_PROFILES.mobile).toMatchObject({
      compositorProfile: '720p',
      frameRate: 30,
      videoBitrateBps: 2_500_000,
    });
    expect(QUALITY_PROFILES.professional).toMatchObject({
      compositorProfile: '1080p',
      frameRate: 30,
      videoBitrateBps: 5_000_000,
    });
    expect(QUALITY_PROFILES.high).toMatchObject({
      compositorProfile: '1080p',
      frameRate: 60,
      videoBitrateBps: 8_000_000,
    });
  });

  it('maps each profile onto an Item 2 compositor profile with matching dimensions', () => {
    for (const id of QUALITY_ORDER) {
      const profile = QUALITY_PROFILES[id];
      const compositor = OUTPUT_PROFILES[profile.compositorProfile];
      expect(compositor).toBeDefined();
      expect(compositor.frameRates).toContain(profile.frameRate);
    }
    expect(OUTPUT_PROFILES[QUALITY_PROFILES.emergency.compositorProfile]).toMatchObject({
      width: 640,
      height: 360,
    });
    expect(OUTPUT_PROFILES[QUALITY_PROFILES.professional.compositorProfile]).toMatchObject({
      width: 1920,
      height: 1080,
    });
  });

  it('orders profiles lowest-to-highest', () => {
    expect(QUALITY_ORDER).toEqual(['emergency', 'low', 'mobile', 'professional', 'high']);
    const bitrates = QUALITY_ORDER.map((id) => QUALITY_PROFILES[id].videoBitrateBps);
    expect([...bitrates].sort((a, b) => a - b)).toEqual(bitrates);
  });

  it('maps manual compositor resolutions onto quality profiles', () => {
    expect(qualityProfileForResolution('360p')).toBe('emergency');
    expect(qualityProfileForResolution('480p')).toBe('low');
    expect(qualityProfileForResolution('720p')).toBe('mobile');
    expect(qualityProfileForResolution('1080p')).toBe('professional');
  });
});

describe('StreamQualityController — step-down', () => {
  it('holds steady on healthy signals', () => {
    const { controller } = makeController('professional');
    expect(controller.evaluate(goodSignals())).toBeNull();
    expect(controller.evaluate(goodSignals())).toBeNull();
    expect(controller.current.id).toBe('professional');
  });

  it('steps down on a throughput drop, naming the signal and direction', () => {
    const { controller } = makeController('professional');
    // 3,000 kbps sustains Mobile (2,500) but not Professional (5,000).
    const slow = goodSignals({ throughputKbps: 3000 });
    expect(controller.evaluate(slow)).toBeNull(); // 1st confirmation: hold
    const change = controller.evaluate(slow);
    expect(change).toMatchObject({
      direction: 'down',
      signal: 'throughput',
      profile: { id: 'mobile' },
      previous: { id: 'professional' },
    });
    expect(change!.reason).toMatch(/3,?000 kbps/);
    expect(controller.current.id).toBe('mobile');
    expect(controller.lastChange).toBe(change);
  });

  it('steps down on dropped frames', () => {
    const { controller } = makeController('mobile');
    const dropping = goodSignals({ droppedFrames: 25 });
    expect(controller.evaluate(dropping)).toBeNull();
    const change = controller.evaluate(dropping);
    expect(change).toMatchObject({ direction: 'down', signal: 'dropped-frames', profile: { id: 'low' } });
    expect(change!.reason).toMatch(/25 dropped frames/);
  });

  it('steps down on queue depth and on chunks dropped under backpressure', () => {
    const { controller } = makeController('mobile');
    const queued = goodSignals({ queueBytes: 5 * 1024 * 1024 });
    expect(controller.evaluate(queued)).toBeNull();
    expect(controller.evaluate(queued)).toMatchObject({ signal: 'queue-depth', profile: { id: 'low' } });

    const { controller: c2 } = makeController('mobile');
    const dropping = goodSignals({ droppedChunksDelta: 2 });
    expect(c2.evaluate(dropping)).toBeNull();
    expect(c2.evaluate(dropping)).toMatchObject({ signal: 'queue-depth', profile: { id: 'low' } });
  });

  it('steps down on encoder overruns', () => {
    const { controller } = makeController('mobile');
    // 40 ms avg draw vs a 33.3 ms budget at 30 fps.
    const slow = goodSignals({ encoderFrameMs: 40 });
    expect(controller.evaluate(slow)).toBeNull();
    expect(controller.evaluate(slow)).toMatchObject({ signal: 'encoder', profile: { id: 'low' } });
  });

  it('steps down on device pressure from the ResourceGuard', () => {
    const { controller } = makeController('professional');
    const red = goodSignals({ level: 'red' });
    expect(controller.evaluate(red)).toBeNull();
    // Critical pressure jumps straight to Emergency.
    expect(controller.evaluate(red)).toMatchObject({
      signal: 'device-pressure',
      profile: { id: 'emergency' },
    });

    const { controller: c2 } = makeController('professional');
    const yellow = goodSignals({ level: 'yellow' });
    expect(c2.evaluate(yellow)).toBeNull();
    expect(c2.evaluate(yellow)).toMatchObject({ signal: 'device-pressure', profile: { id: 'low' } });

    const { controller: c3 } = makeController('professional');
    const hotMemory = goodSignals({ memoryPressure: 0.9 });
    expect(c3.evaluate(hotMemory)).toBeNull();
    expect(c3.evaluate(hotMemory)).toMatchObject({ signal: 'device-pressure', profile: { id: 'emergency' } });
  });

  it('does not step down on a single bad tick (confirmation required)', () => {
    const { controller } = makeController('mobile');
    expect(controller.evaluate(goodSignals({ throughputKbps: 1000 }))).toBeNull();
    // One good tick clears the streak: no change.
    expect(controller.evaluate(goodSignals())).toBeNull();
    expect(controller.current.id).toBe('mobile');
  });

  it('floors at Emergency: no change when already at the bottom', () => {
    const { controller } = makeController('emergency');
    const terrible = goodSignals({ throughputKbps: 100, level: 'red', droppedFrames: 50 });
    expect(controller.evaluate(terrible)).toBeNull();
    expect(controller.evaluate(terrible)).toBeNull();
    expect(controller.current.id).toBe('emergency');
  });
});

describe('StreamQualityController — step-up with hysteresis', () => {
  it('does not step up immediately after a step-down (dwell)', () => {
    const { controller, advance } = makeController('professional');
    const slow = goodSignals({ throughputKbps: 3000 });
    controller.evaluate(slow);
    controller.evaluate(slow); // down to Mobile at t=0
    expect(controller.current.id).toBe('mobile');

    // Three good ticks inside the dwell: no step up.
    expect(controller.evaluate(goodSignals())).toBeNull();
    expect(controller.evaluate(goodSignals())).toBeNull();
    expect(controller.evaluate(goodSignals())).toBeNull();
    expect(controller.current.id).toBe('mobile');
    expect(controller.lastChange!.direction).toBe('down');

    // Past the 30 s dwell, the next good tick steps up one level only
    // (the three in-dwell ticks already counted as recovery evidence).
    advance(31_000);
    const change = controller.evaluate(goodSignals());
    expect(change).toMatchObject({
      direction: 'up',
      signal: 'recovered',
      profile: { id: 'professional' },
    });
    expect(controller.current.id).toBe('professional');
  });

  it('does not flap: alternating good and marginal ticks never step up', () => {
    const { controller, advance } = makeController('low');
    advance(60_000); // dwell satisfied
    // Marginal: sustains Low (1,200) but not Mobile (2,500) at 1.25x headroom.
    const marginal = goodSignals({ throughputKbps: 2000 });
    for (let i = 0; i < 6; i++) {
      expect(controller.evaluate(i % 2 === 0 ? goodSignals() : marginal)).toBeNull();
    }
    expect(controller.current.id).toBe('low');
  });

  it('steps up one level at a time, never jumping to the top', () => {
    const { controller, advance } = makeController('emergency');
    advance(60_000);
    controller.evaluate(goodSignals());
    controller.evaluate(goodSignals());
    const change = controller.evaluate(goodSignals());
    expect(change).toMatchObject({ direction: 'up', profile: { id: 'low' } });
  });

  it('refuses a step up while any signal is still marginal', () => {
    const { controller, advance } = makeController('mobile');
    advance(60_000);
    // Throughput is fine for Professional, but the queue is still deep.
    const queued = goodSignals({ queueBytes: 2 * 1024 * 1024 });
    expect(controller.evaluate(queued)).toBeNull();
    expect(controller.evaluate(queued)).toBeNull();
    expect(controller.evaluate(queued)).toBeNull();
    expect(controller.current.id).toBe('mobile');
  });
});

describe('StreamQualityController — manual override', () => {
  it('applies a director selection immediately, bypassing hysteresis', () => {
    const { controller } = makeController('mobile');
    const change = controller.setProfile('high', goodSignals());
    expect(change).toMatchObject({ direction: 'manual', signal: 'manual', profile: { id: 'high' } });
    expect(change!.reason).toMatch(/Director/);
    expect(controller.current.id).toBe('high');
  });

  it('returns null when the manual selection is already current', () => {
    const { controller } = makeController('mobile');
    expect(controller.setProfile('mobile', goodSignals())).toBeNull();
  });
});
