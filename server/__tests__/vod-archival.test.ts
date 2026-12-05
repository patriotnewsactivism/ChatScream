// @vitest-environment node
/**
 * vodArchival tests — standardized MP4/H.264/AAC export (real ffmpeg on a
 * lavfi fixture) and S3 archival against an injected fake client, so no
 * credentials or network are needed.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { VODArchivalService } from '../services/vodArchival.js';
import { probeMedia } from '../services/recordingDvr.js';

let tmpDir: string;
let fixtureMp4: string;
let fixtureSilent: string;

beforeAll(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chatscream-vod-test-'));
  fixtureMp4 = path.join(tmpDir, 'source.mp4');
  fixtureSilent = path.join(tmpDir, 'silent.mp4');
  execFileSync('ffmpeg', [
    '-hide_banner', '-loglevel', 'error',
    '-f', 'lavfi', '-i', 'testsrc=duration=4:size=320x240:rate=30',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=4',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '64k',
    '-shortest', '-y', fixtureMp4,
  ]);
  execFileSync('ffmpeg', [
    '-hide_banner', '-loglevel', 'error',
    '-f', 'lavfi', '-i', 'testsrc=duration=4:size=320x240:rate=30',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
    '-an', '-y', fixtureSilent,
  ]);
}, 60000);

afterAll(() => {
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* temp dir already gone */ }
});

/** Fake S3 client: records commands, answers HeadObject from uploads. */
const makeFakeS3 = () => {
  const uploaded = new Map<string, { ContentType?: string; sizeBytes: number }>();
  const deleted: string[] = [];
  const sent: Array<{ name: string; input: Record<string, unknown> }> = [];
  const client = {
    send: vi.fn(async (command: { constructor: { name: string }; input: Record<string, unknown> }) => {
      const name = command.constructor.name;
      sent.push({ name, input: command.input });
      if (name === 'PutObjectCommand') {
        uploaded.set(String(command.input.Key), {
          ContentType: String(command.input.ContentType || ''),
          sizeBytes: Number(command.input.ContentLength) || 0,
        });
        // Drain the stream body so the test does not leak handles.
        const body = command.input.Body as Readable | undefined;
        if (body && typeof body.resume === 'function') {
          await new Promise<void>((resolve) => {
            body.on('end', resolve);
            body.on('error', resolve);
            body.resume();
          });
        }
        return {};
      }
      if (name === 'HeadObjectCommand') {
        const found = uploaded.get(String(command.input.Key));
        if (!found) {
          const error = new Error('NotFound') as Error & { name: string };
          error.name = 'NotFound';
          throw error;
        }
        return { ContentLength: found.sizeBytes, LastModified: new Date(), Metadata: {} };
      }
      if (name === 'DeleteObjectCommand') {
        deleted.push(String(command.input.Key));
        uploaded.delete(String(command.input.Key));
        return {};
      }
      throw new Error(`Unexpected command ${name}`);
    }),
  };
  return { client, uploaded, deleted, sent };
};

describe('VODArchivalService.exportMp4', () => {
  it('transcodes to MP4/H.264/AAC with a separate audio track', async () => {
    const service = new VODArchivalService({ client: makeFakeS3().client });
    const out = path.join(tmpDir, 'exported.mp4');
    const audioOut = path.join(tmpDir, 'exported.m4a');
    const result = await service.exportMp4(fixtureMp4, out, { separateAudioPath: audioOut });
    expect(result.hasAudio).toBe(true);
    expect(result.audioPath).toBe(audioOut);
    expect(result.sizeBytes).toBeGreaterThan(1024);
    expect(result.audioSizeBytes).toBeGreaterThan(100);
    const video = await probeMedia(out);
    expect(video.videoCodec).toBe('h264');
    expect(video.audioCodec).toBe('aac');
    const audio = await probeMedia(audioOut);
    expect(audio.hasVideo).toBe(false);
    expect(audio.hasAudio).toBe(true);
    expect(audio.audioCodec).toBe('aac');
  }, 60000);

  it('exports video-only sources without an audio track', async () => {
    const service = new VODArchivalService({ client: makeFakeS3().client });
    const out = path.join(tmpDir, 'silent-export.mp4');
    const result = await service.exportMp4(fixtureSilent, out, {
      separateAudioPath: path.join(tmpDir, 'silent.m4a'),
    });
    expect(result.hasAudio).toBe(false);
    expect(result.audioPath).toBeNull();
    const video = await probeMedia(out);
    expect(video.hasVideo).toBe(true);
    expect(video.hasAudio).toBe(false);
  }, 60000);

  it('throws for a missing source', async () => {
    const service = new VODArchivalService({ client: makeFakeS3().client });
    await expect(
      service.exportMp4(path.join(tmpDir, 'nope.mp4'), path.join(tmpDir, 'out.mp4')),
    ).rejects.toThrow(/not found/);
  });
});

describe('VODArchivalService.archiveStreamVOD', () => {
  it('uploads the MP4 export + audio track and verifies with HeadObject', async () => {
    const { client, uploaded, sent } = makeFakeS3();
    const service = new VODArchivalService({ client, bucket: 'test-vods' });
    const result = await service.archiveStreamVOD('stream-1', fixtureMp4, { title: 'Test' });
    expect(result.success).toBe(true);
    expect(result.format).toBe('mp4');
    expect(result.exportFallback).toBe(false);
    expect(result.key).toBe('recordings/stream-1/source.mp4');
    expect(result.audioKey).toBe('recordings/stream-1/source.m4a');
    expect(result.publicUrl).toContain('recordings/stream-1/source.mp4');
    expect(uploaded.get('recordings/stream-1/source.mp4')?.ContentType).toBe('video/mp4');
    expect(uploaded.get('recordings/stream-1/source.m4a')?.ContentType).toBe('audio/mp4');
    expect(sent.some((s) => s.name === 'HeadObjectCommand')).toBe(true);
  }, 60000);

  it('falls back to the original file when the export fails', async () => {
    const { client, uploaded } = makeFakeS3();
    const service = new VODArchivalService({
      client,
      bucket: 'test-vods',
      runFfmpeg: async () => {
        throw new Error('ffmpeg exploded');
      },
    });
    const result = await service.archiveStreamVOD('stream-2', fixtureMp4);
    expect(result.success).toBe(true);
    expect(result.exportFallback).toBe(true);
    expect(result.key).toBe('recordings/stream-2/source.mp4');
    expect(uploaded.has('recordings/stream-2/source.mp4')).toBe(true);
  });

  it('throws for missing or empty files', async () => {
    const service = new VODArchivalService({ client: makeFakeS3().client });
    await expect(service.archiveStreamVOD('s', path.join(tmpDir, 'missing.mp4'))).rejects.toThrow(/not found/);
    const empty = path.join(tmpDir, 'empty.mp4');
    fs.writeFileSync(empty, '');
    await expect(service.archiveStreamVOD('s', empty)).rejects.toThrow(/empty/);
  });

  it('reports missing objects and deletes archived keys', async () => {
    const { client, deleted } = makeFakeS3();
    const service = new VODArchivalService({ client, bucket: 'test-vods' });
    expect(await service.checkVODStatus('recordings/nope/x.mp4')).toEqual({ exists: false });
    expect(await service.deleteArchived('recordings/stream-1/source.mp4')).toEqual({
      deleted: true,
      key: 'recordings/stream-1/source.mp4',
    });
    expect(deleted).toContain('recordings/stream-1/source.mp4');
    await expect(service.deleteArchived('media/not-a-recording.mp4')).rejects.toThrow(/Invalid archival key/);
  });
});
