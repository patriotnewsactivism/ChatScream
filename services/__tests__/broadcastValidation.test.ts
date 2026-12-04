import { describe, expect, it } from 'vitest';
import { validateProgramStream } from '../streaming/broadcastValidation';

const liveTrack = (kind: string) => ({ kind, readyState: 'live', enabled: true });
const endedTrack = (kind: string) => ({ kind, readyState: 'ended', enabled: true });
const disabledTrack = (kind: string) => ({ kind, readyState: 'live', enabled: false });

const streamWith = (video: any[], audio: any[]) => ({
  getVideoTracks: () => video,
  getAudioTracks: () => audio,
});

describe('validateProgramStream', () => {
  it('accepts a stream with live video and audio tracks', () => {
    const result = validateProgramStream(
      streamWith([liveTrack('video')], [liveTrack('audio')]) as any,
    );
    expect(result.ok).toBe(true);
    expect(result.issues).toEqual([]);
    expect(result.videoTracks).toBe(1);
    expect(result.audioTracks).toBe(1);
  });

  it('refuses a stream with no audio track', () => {
    const result = validateProgramStream(streamWith([liveTrack('video')], []) as any);
    expect(result.ok).toBe(false);
    expect(result.issues.join(' ')).toMatch(/audio/i);
    expect(result.videoTracks).toBe(1);
  });

  it('refuses a stream with no video track', () => {
    const result = validateProgramStream(streamWith([], [liveTrack('audio')]) as any);
    expect(result.ok).toBe(false);
    expect(result.issues.join(' ')).toMatch(/video/i);
  });

  it('refuses a null stream', () => {
    const result = validateProgramStream(null);
    expect(result.ok).toBe(false);
    expect(result.issues.length).toBeGreaterThan(0);
  });

  it('treats ended tracks as non-functioning', () => {
    const result = validateProgramStream(
      streamWith([endedTrack('video')], [liveTrack('audio')]) as any,
    );
    expect(result.ok).toBe(false);
    expect(result.videoTracks).toBe(0);
  });

  it('treats disabled tracks as non-functioning', () => {
    const result = validateProgramStream(
      streamWith([liveTrack('video')], [disabledTrack('audio')]) as any,
    );
    expect(result.ok).toBe(false);
    expect(result.audioTracks).toBe(0);
  });
});
