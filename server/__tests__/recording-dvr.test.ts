// @vitest-environment node
/**
 * recordingDvr unit tests — replay buffer, transcripts, clip validation,
 * crash-recovery journal, and real-ffmpeg clip/preview (fixture generated
 * with lavfi so no network or checked-in media is needed).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  ReplayBuffer,
  validateClipRange,
  buildTranscriptVtt,
  buildTranscriptSrt,
  buildTranscriptText,
  normalizeTranscriptChunks,
  createClip,
  generatePreview,
  probeMedia,
  writeRecordingManifest,
  readRecordingManifest,
  deleteRecordingManifest,
  findOrphanedRecordings,
  writeRecoveredManifest,
  readRecoveredManifests,
  deleteRecoveredManifest,
} from '../services/recordingDvr.js';

let tmpDir: string;
let fixtureMp4: string;
let fixtureWebm: string;

beforeAll(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chatscream-dvr-test-'));
  fixtureMp4 = path.join(tmpDir, 'fixture.mp4');
  fixtureWebm = path.join(tmpDir, 'fixture.webm');
  execFileSync('ffmpeg', [
    '-hide_banner', '-loglevel', 'error',
    '-f', 'lavfi', '-i', 'testsrc=duration=6:size=320x240:rate=30',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=6',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '64k',
    '-shortest', '-y', fixtureMp4,
  ]);
  execFileSync('ffmpeg', [
    '-hide_banner', '-loglevel', 'error',
    '-f', 'lavfi', '-i', 'testsrc=duration=6:size=320x240:rate=30',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=6',
    '-c:v', 'libvpx', '-b:v', '200k',
    '-c:a', 'libopus', '-b:a', '32k',
    '-shortest', '-y', fixtureWebm,
  ]);
}, 60000);

afterAll(() => {
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* temp dir already gone */ }
});

describe('ReplayBuffer', () => {
  it('returns null without an init segment', () => {
    const buffer = new ReplayBuffer({ maxSeconds: 60 });
    buffer.push(Buffer.from([1, 2, 3]), 1000);
    expect(buffer.clipWindow(0, 2000)).toBeNull();
  });

  it('clips a window inside coverage and rejects windows outside it', () => {
    const buffer = new ReplayBuffer({ maxSeconds: 60 });
    buffer.setInitSegment(Buffer.from('init'));
    buffer.push(Buffer.from('a'), 1000);
    buffer.push(Buffer.from('b'), 2000);
    buffer.push(Buffer.from('c'), 3000);
    const clip = buffer.clipWindow(1000, 3000);
    expect(clip).not.toBeNull();
    expect(clip!.init.toString()).toBe('init');
    expect(clip!.chunks.map((c) => c.toString())).toEqual(['a', 'b', 'c']);
    expect(buffer.clipWindow(0, 2000)).toBeNull(); // starts before coverage
    expect(buffer.clipWindow(2000, 9000)).toBeNull(); // ends after coverage
    expect(buffer.clipWindow(3000, 2000)).toBeNull(); // inverted
  });

  it('prunes by time and by bytes', () => {
    const buffer = new ReplayBuffer({ maxSeconds: 2, maxBytes: 2 * 1024 * 1024 });
    buffer.setInitSegment(Buffer.from('init'));
    const oneMb = Buffer.alloc(1024 * 1024, 0);
    buffer.push(oneMb, 0);
    buffer.push(oneMb, 1000);
    // 2 MB total: at the cap. One more push evicts the oldest.
    buffer.push(oneMb, 2000);
    expect(buffer.stats().entries).toBe(2);
    // Time pruning: a push 5s later drops everything older than 2s.
    buffer.push(Buffer.from('x'), 7000);
    expect(buffer.stats().entries).toBe(1);
  });
});

describe('validateClipRange', () => {
  it('accepts a range inside the recording', () => {
    expect(validateClipRange({ startSeconds: 10, endSeconds: 40, durationSeconds: 120 })).toMatchObject({
      valid: true,
      startSeconds: 10,
      endSeconds: 40,
      durationSeconds: 30,
    });
  });

  it('rejects inverted, negative, over-long and out-of-bounds ranges', () => {
    expect(validateClipRange({ startSeconds: 40, endSeconds: 10, durationSeconds: 120 }).valid).toBe(false);
    expect(validateClipRange({ startSeconds: -1, endSeconds: 10, durationSeconds: 120 }).valid).toBe(false);
    expect(validateClipRange({ startSeconds: 0, endSeconds: 601, durationSeconds: 900 }).valid).toBe(false);
    expect(validateClipRange({ startSeconds: 110, endSeconds: 130, durationSeconds: 120 }).valid).toBe(false);
  });
});

describe('transcripts', () => {
  const chunks = [
    { text: 'Hello world', timestamp: 2 },
    { text: 'Second line', timestamp: 7.5 },
    { text: '  ', timestamp: 9 },
  ];

  it('normalizes: drops empties, sorts by timestamp', () => {
    expect(normalizeTranscriptChunks([
      { text: 'b', timestamp: 5 },
      { text: '', timestamp: 1 },
      { text: 'a', timestamp: 2 },
    ])).toEqual([
      { text: 'a', timestamp: 2 },
      { text: 'b', timestamp: 5 },
    ]);
  });

  it('builds WebVTT with cue end times', () => {
    const vtt = buildTranscriptVtt(chunks);
    expect(vtt.startsWith('WEBVTT')).toBe(true);
    expect(vtt).toContain('00:00:02.000 --> 00:00:07.500');
    expect(vtt).toContain('Hello world');
    expect(vtt).toContain('00:00:07.500 --> 00:00:11.500');
    expect(vtt).toContain('Second line');
  });

  it('builds SRT with numbered cues and comma milliseconds', () => {
    const srt = buildTranscriptSrt(chunks);
    expect(srt).toContain('1\n00:00:02,000 --> 00:00:07,500\nHello world');
    expect(srt).toContain('2\n00:00:07,500 --> 00:00:11,500\nSecond line');
  });

  it('builds plain text with [mm:ss] markers', () => {
    expect(buildTranscriptText(chunks)).toBe('[0:02] Hello world\n[0:07] Second line');
    expect(buildTranscriptText([])).toBe('No transcript captured.');
  });
});

describe('probeMedia / createClip / generatePreview (real ffmpeg)', () => {
  it('probes duration and codecs', async () => {
    const info = await probeMedia(fixtureMp4);
    expect(info.hasVideo).toBe(true);
    expect(info.hasAudio).toBe(true);
    expect(info.videoCodec).toBe('h264');
    expect(info.audioCodec).toBe('aac');
    expect(info.durationSeconds).toBeGreaterThan(5);
    expect(info.durationSeconds).toBeLessThan(7);
  }, 30000);

  it('cuts a standardized MP4 clip from a WebM source', async () => {
    const out = path.join(tmpDir, 'clip.mp4');
    const clip = await createClip({
      sourcePath: fixtureWebm,
      startSeconds: 1,
      endSeconds: 3,
      outputPath: out,
      durationSeconds: 6,
    });
    expect(clip.durationSeconds).toBe(2);
    expect(clip.sizeBytes).toBeGreaterThan(1024);
    const info = await probeMedia(out);
    expect(info.videoCodec).toBe('h264');
    expect(info.audioCodec).toBe('aac');
    expect(info.durationSeconds).toBeGreaterThan(1.5);
    expect(info.durationSeconds).toBeLessThan(2.5);
  }, 60000);

  it('rejects an out-of-range clip before invoking ffmpeg', async () => {
    await expect(
      createClip({
        sourcePath: fixtureMp4,
        startSeconds: 5,
        endSeconds: 99,
        outputPath: path.join(tmpDir, 'bad.mp4'),
        durationSeconds: 6,
      }),
    ).rejects.toThrow(/beyond the end/);
  });

  it('generates a preview clip and a poster frame', async () => {
    const out = path.join(tmpDir, 'preview.mp4');
    const poster = path.join(tmpDir, 'poster.jpg');
    const preview = await generatePreview({
      sourcePath: fixtureMp4,
      atSeconds: 1,
      previewSeconds: 2,
      outputPath: out,
      posterPath: poster,
      durationSeconds: 6,
    });
    expect(preview.previewSeconds).toBe(2);
    expect(preview.previewSizeBytes).toBeGreaterThan(1024);
    expect(preview.posterSizeBytes).toBeGreaterThan(100);
    expect(fs.existsSync(poster)).toBe(true);
  }, 60000);
});

describe('crash-recovery journal', () => {
  it('round-trips a manifest and finds orphaned archives', () => {
    const dir = path.join(tmpDir, 'recovery');
    fs.mkdirSync(dir, { recursive: true });
    const manifest = {
      recordingId: 'rec_abc',
      userId: 'user-1',
      startedAt: Date.now(),
      filePath: path.join(dir, 'rec_abc.mkv'),
    };
    writeRecordingManifest(dir, manifest);
    expect(readRecordingManifest(dir, 'rec_abc')).toMatchObject({ recordingId: 'rec_abc', userId: 'user-1' });
    fs.writeFileSync(path.join(dir, 'rec_abc.mkv'), Buffer.alloc(2048, 0));
    fs.writeFileSync(path.join(dir, 'rec_live.mkv'), Buffer.alloc(2048, 0));
    fs.writeFileSync(path.join(dir, 'tiny.mkv'), Buffer.alloc(10, 0));

    const orphans = findOrphanedRecordings(dir, new Set(['rec_live']));
    expect(orphans.map((o) => o.recordingId)).toEqual(['rec_abc']);
    expect(orphans[0].manifest).toMatchObject({ userId: 'user-1' });
    expect(orphans[0].sizeBytes).toBe(2048);

    deleteRecordingManifest(dir, 'rec_abc');
    expect(readRecordingManifest(dir, 'rec_abc')).toBeNull();
  });

  it('round-trips recovered manifests', () => {
    const dir = path.join(tmpDir, 'recovered-test');
    writeRecoveredManifest(dir, {
      recordingId: 'rec_xyz',
      userId: 'user-1',
      storageKey: 'recordings/user-1/rec_xyz.mkv',
      url: '',
      sizeBytes: 1234,
      durationSeconds: 60,
      startedAt: new Date().toISOString(),
    });
    const list = readRecoveredManifests(dir);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ recordingId: 'rec_xyz', storageKey: 'recordings/user-1/rec_xyz.mkv' });
    deleteRecoveredManifest(dir, 'rec_xyz');
    expect(readRecoveredManifests(dir)).toHaveLength(0);
  });
});
