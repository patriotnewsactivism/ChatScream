import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  ClipBuffer,
  DEFAULT_CLIP_BUFFER_SECONDS,
  MAX_CLIP_BUFFER_SECONDS,
  MIN_CLIP_BUFFER_SECONDS,
} from '../clipBuffer';

const makeStream = () =>
  ({ getAudioTracks: () => [], getVideoTracks: () => [] }) as unknown as MediaStream;

describe('clipBuffer (instant replay)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('defaults to a 30s buffer and clamps the configured window', () => {
    expect(new ClipBuffer(makeStream()).getBufferSeconds()).toBe(DEFAULT_CLIP_BUFFER_SECONDS);
    expect(new ClipBuffer(makeStream(), { bufferSeconds: 60 }).getBufferSeconds()).toBe(60);
    expect(new ClipBuffer(makeStream(), { bufferSeconds: 1 }).getBufferSeconds()).toBe(
      MIN_CLIP_BUFFER_SECONDS,
    );
    expect(new ClipBuffer(makeStream(), { bufferSeconds: 9999 }).getBufferSeconds()).toBe(
      MAX_CLIP_BUFFER_SECONDS,
    );
  });

  it('reports zero buffered seconds before recording', () => {
    const buf = new ClipBuffer(makeStream(), { bufferSeconds: 60 });
    expect(buf.getBufferedSeconds()).toBe(0);
    expect(buf.hasData).toBe(false);
  });

  it('falls back when the replay encoder fails at startup and stops safely', () => {
    const attemptedTypes: string[] = [];
    vi.stubGlobal('MediaRecorder', class {
      static isTypeSupported() { return true; }
      state = 'inactive';
      constructor(_stream: MediaStream, private readonly options: MediaRecorderOptions) {}
      start() {
        attemptedTypes.push(this.options.mimeType!);
        if (this.options.mimeType !== 'video/webm') {
          throw new DOMException('Encoder unavailable', 'NotSupportedError');
        }
        this.state = 'recording';
      }
      stop() { this.state = 'inactive'; }
    });
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const buffer = new ClipBuffer(makeStream());
    expect(() => buffer.start()).not.toThrow();
    expect(attemptedTypes).toEqual(['video/webm;codecs=vp8,opus', 'video/webm']);
    expect(() => buffer.stop()).not.toThrow();
  });

  it('saveClip returns false with nothing buffered', async () => {
    const buf = new ClipBuffer(makeStream());
    await expect(buf.saveClip(15)).resolves.toBe(false);
  });
});
