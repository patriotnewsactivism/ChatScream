import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  buildHermesFfmpegArgs,
  buildStandbyInputArgs,
  createHermesWorker,
  normalizePlaylistItem,
  normalizeWorkerDestination,
} from '../hermesWorkerJobs.js';

class FakeProc extends EventEmitter {
  constructor(cmd, args) {
    super();
    this.cmd = cmd;
    this.args = args;
    this.stdin = { writable: true, write: vi.fn(() => true), end: vi.fn() };
    this.stderr = new EventEmitter();
    this.kill = vi.fn();
  }
}

const makeWorker = (options = {}) => {
  const workDir = mkdtempSync(join(tmpdir(), 'hermes-worker-test-'));
  const procs = [];
  const spawn = vi.fn((cmd, args) => {
    const proc = new FakeProc(cmd, args);
    procs.push(proc);
    return proc;
  });
  const events = [];
  const worker = createHermesWorker({
    spawn,
    workDir,
    mediaDir: workDir,
    allowFileOutputs: true,
    ingestGraceMs: 10,
    onEvent: (event) => events.push(event),
    ...options,
  });
  return { worker, procs, spawn, events, workDir };
};

const fileDest = (workDir) => ({
  id: 'file1',
  platform: 'file',
  ingestUrl: `file:${join(workDir, 'out.flv')}`,
});

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

describe('normalizeWorkerDestination', () => {
  it('builds an RTMP output URL from ingest URL + stream key', () => {
    const dest = normalizeWorkerDestination({
      id: 'yt',
      platform: 'youtube',
      ingestUrl: 'rtmp://a.rtmp.youtube.com/live2/',
      streamKey: 'secret-key',
    });
    expect(dest.ingestUrl).toBe('rtmp://a.rtmp.youtube.com/live2/secret-key');
    expect(dest.streamKey).toBe('');
  });

  it('rejects private RTMP hosts and missing stream keys', () => {
    expect(() =>
      normalizeWorkerDestination({ ingestUrl: 'rtmp://10.0.0.8:1935/live', streamKey: 'x' }),
    ).toThrow();
    expect(() =>
      normalizeWorkerDestination({ ingestUrl: 'rtmp://a.rtmp.youtube.com/live2/' }),
    ).toThrow(/stream key/);
  });

  it('rejects file outputs unless validation mode is on, and escapes the work dir', () => {
    const workDir = '/tmp/work';
    expect(() => normalizeWorkerDestination({ ingestUrl: 'file:out.flv' }, { workDir })).toThrow(
      /validation/,
    );
    expect(() =>
      normalizeWorkerDestination(
        { ingestUrl: 'file:../escape.flv' },
        { allowFileOutputs: true, workDir },
      ),
    ).toThrow(/inside the worker directory/);
  });
});

describe('normalizePlaylistItem', () => {
  it('accepts public URLs and rejects private hosts', () => {
    expect(
      normalizePlaylistItem({ url: 'https://example.com/video.mp4' }, { mediaDir: '/tmp/m' }),
    ).toMatchObject({ kind: 'url', url: 'https://example.com/video.mp4' });
    expect(() =>
      normalizePlaylistItem({ url: 'http://127.0.0.1/video.mp4' }, { mediaDir: '/tmp/m' }),
    ).toThrow();
  });

  it('confines local files to the media dir', () => {
    expect(normalizePlaylistItem({ file: 'clip.mp4' }, { mediaDir: '/tmp/m' })).toMatchObject({
      kind: 'file',
      file: '/tmp/m/clip.mp4',
    });
    expect(() =>
      normalizePlaylistItem({ file: '../escape.mp4' }, { mediaDir: '/tmp/m' }),
    ).toThrow(/inside the media directory/);
  });
});

describe('buildHermesFfmpegArgs', () => {
  const base = {
    destinations: [
      { id: 'yt', platform: 'youtube', ingestUrl: 'rtmp://a.rtmp.youtube.com/live2/key' },
    ],
    quality: '720p',
    bitrateKbps: 4000,
    recording: { enabled: false },
  };

  it('builds a realtime URL input with CBR output', () => {
    const args = buildHermesFfmpegArgs({
      ...base,
      source: { provider: 'direct-url', playableUrl: 'https://example.com/video.mp4' },
    });
    expect(args.slice(0, 3)).toEqual(['-re', '-i', 'https://example.com/video.mp4']);
    expect(args).toContain('-b:v');
    expect(args).toContain('4000k');
    expect(args).toContain('rtmp://a.rtmp.youtube.com/live2/key');
  });

  it('builds a pipe input for browser ingest without +nobuffer', () => {
    const args = buildHermesFfmpegArgs({ ...base, source: { provider: 'browser-ingest' } });
    expect(args).toContain('pipe:0');
    expect(args.join(' ')).not.toContain('nobuffer');
  });

  it('builds a concat playlist input', () => {
    const args = buildHermesFfmpegArgs(
      { ...base, source: { type: 'playlist', items: [] } },
      { playlistFile: '/tmp/work/list.txt' },
    );
    expect(args).toContain('-f');
    expect(args).toContain('concat');
    expect(args).toContain('/tmp/work/list.txt');
  });

  it('rejects unsupported sources', () => {
    expect(() => buildHermesFfmpegArgs({ ...base, source: {} })).toThrow(/Unsupported/);
  });
});

describe('buildStandbyInputArgs', () => {
  it('generates a lavfi slate + silence', () => {
    const args = buildStandbyInputArgs({ quality: '720p' });
    expect(args.join(' ')).toContain('color=c=0x0b1220:s=1280x720');
    expect(args.join(' ')).toContain('anullsrc');
  });
});

describe('createHermesWorker job lifecycle', () => {
  let ctx;
  beforeEach(() => {
    ctx = makeWorker();
  });
  afterEach(() => {
    rmSync(ctx.workDir, { recursive: true, force: true });
  });

  const startPlaylistJob = (overrides = {}) =>
    ctx.worker.startJob({
      sessionId: 'cloud_test1',
      userId: 'user1',
      source: {
        type: 'playlist',
        items: [{ url: 'https://example.com/a.mp4' }, { url: 'https://example.com/b.mp4' }],
      },
      destinations: [fileDest(ctx.workDir)],
      quality: '720p',
      bitrateKbps: 4000,
      recording: { enabled: false },
      ...overrides,
    });

  it('starts a playlist job and reaches running', () => {
    const job = startPlaylistJob();
    expect(job.state).toBe('running');
    expect(ctx.spawn).toHaveBeenCalledTimes(1);
    const args = ctx.spawn.mock.calls[0][1];
    expect(args).toContain('concat');
    expect(ctx.worker.getJob('cloud_test1')).toMatchObject({ state: 'running' });
  });

  it('rejects duplicate job ids and missing destinations', () => {
    startPlaylistJob();
    expect(() => startPlaylistJob()).toThrow(/already exists/);
    expect(() =>
      ctx.worker.startJob({
        sessionId: 'cloud_test2',
        userId: 'user1',
        source: { provider: 'browser-ingest' },
        destinations: [],
      }),
    ).toThrow(/destination/);
  });

  it('stops a job and marks it completed on process close', () => {
    startPlaylistJob();
    const stopped = ctx.worker.stopJob('cloud_test1');
    expect(stopped.state).toBe('stopping');
    expect(ctx.procs[0].kill).toHaveBeenCalled();
    ctx.procs[0].emit('close', 0);
    expect(ctx.worker.getJob('cloud_test1').state).toBe('completed');
  });

  it('marks a job failed when FFmpeg exits nonzero unexpectedly', () => {
    startPlaylistJob();
    ctx.procs[0].stderr.emit('data', Buffer.from('ffmpeg: Invalid data found\n'));
    ctx.procs[0].emit('close', 1);
    const job = ctx.worker.getJob('cloud_test1');
    expect(job.state).toBe('failed');
    expect(job.lastError).toContain('Invalid data');
  });

  it('advances the playlist and restarts the input at the next item', () => {
    startPlaylistJob();
    const next = ctx.worker.playlistNext('cloud_test1');
    expect(next.playlistIndex).toBe(1);
    expect(ctx.spawn).toHaveBeenCalledTimes(2);
  });

  it('switches source to a URL and restarts the input', () => {
    startPlaylistJob();
    const switched = ctx.worker.switchSource('cloud_test1', {
      playableUrl: 'https://example.com/c.mp4',
    });
    expect(switched.source.hostname).toBe('example.com');
    expect(ctx.spawn).toHaveBeenCalledTimes(2);
    expect(ctx.spawn.mock.calls[1][1]).toContain('https://example.com/c.mp4');
  });

  it('applies control commands and rejects unknown ones', () => {
    startPlaylistJob();
    expect(ctx.worker.controlJob('cloud_test1', { type: 'playlist-next' }).playlistIndex).toBe(1);
    expect(() => ctx.worker.controlJob('cloud_test1', { type: 'take' })).toThrow(/Unsupported/);
  });

  it('mints control tokens verified by hash only', () => {
    startPlaylistJob();
    const token = ctx.worker.mintControlToken('cloud_test1');
    expect(typeof token).toBe('string');
    expect(ctx.worker.verifyControlToken('cloud_test1', token)).toBe(true);
    expect(ctx.worker.verifyControlToken('cloud_test1', 'wrong')).toBe(false);
  });
});

describe('createHermesWorker disconnect fallback', () => {
  let ctx;
  beforeEach(() => {
    ctx = makeWorker();
  });
  afterEach(() => {
    rmSync(ctx.workDir, { recursive: true, force: true });
  });

  const startIngestJob = () =>
    ctx.worker.startJob({
      sessionId: 'cloud_cam1',
      userId: 'user1',
      source: { provider: 'browser-ingest' },
      destinations: [fileDest(ctx.workDir)],
      quality: '720p',
      recording: { enabled: false },
    });

  it('falls back to the standby slate when the only camera disconnects', async () => {
    const job = startIngestJob();
    expect(job.state).toBe('running');
    ctx.worker.noteIngestConnected('cloud_cam1');
    expect(ctx.worker.writeIngest('cloud_cam1', Buffer.from('chunk'))).toBe(true);
    ctx.worker.noteIngestDisconnected('cloud_cam1');
    await sleep(50);
    const standby = ctx.worker.getJob('cloud_cam1');
    expect(standby.state).toBe('standby');
    expect(standby.fallback).toBe('standby');
    expect(standby.fallbackReason).toBe('camera-ingest-lost');
    // Standby input is a lavfi slate, not the camera pipe.
    expect(ctx.spawn.mock.calls[1][1].join(' ')).toContain('color=c=0x0b1220');
    // Ingest writes stop while on standby.
    expect(ctx.worker.writeIngest('cloud_cam1', Buffer.from('chunk'))).toBe(false);
  });

  it('restores the camera input when ingest resumes', async () => {
    startIngestJob();
    ctx.worker.noteIngestConnected('cloud_cam1');
    ctx.worker.noteIngestDisconnected('cloud_cam1');
    await sleep(50);
    expect(ctx.worker.getJob('cloud_cam1').state).toBe('standby');
    ctx.worker.noteIngestConnected('cloud_cam1');
    const restored = ctx.worker.getJob('cloud_cam1');
    expect(restored.state).toBe('running');
    expect(restored.fallback).toBe('none');
    expect(ctx.spawn.mock.calls[2][1]).toContain('pipe:0');
  });

  it('does not fall back for non-camera sources', async () => {
    ctx.worker.startJob({
      sessionId: 'cloud_url1',
      userId: 'user1',
      source: { provider: 'direct-url', playableUrl: 'https://example.com/video.mp4' },
      destinations: [fileDest(ctx.workDir)],
      recording: { enabled: false },
    });
    ctx.worker.noteIngestDisconnected('cloud_url1');
    await sleep(50);
    expect(ctx.worker.getJob('cloud_url1').state).toBe('running');
  });
});
