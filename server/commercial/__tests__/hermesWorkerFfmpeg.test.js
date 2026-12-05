// @vitest-environment node
/**
 * Real-FFmpeg smoke test for the Hermes worker (Assembly Bible Phase 4,
 * item 15).
 *
 * Unlike the fake-spawn tests, this proves the generated FFmpeg argv
 * actually runs against the FFmpeg installed on the host: a playlist job
 * plays a generated clip to a local file output, the standby slate takes
 * over on switch, and the job completes on stop. It runs in this
 * environment (ffmpeg 8.1.2 on PATH); on Hermes it proves the same argv
 * against the Hermes FFmpeg before any RTMP destination is trusted.
 */
import { describe, expect, it, beforeAll, afterAll } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHermesWorker } from '../hermesWorkerJobs.js';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const waitFor = async (predicate, timeoutMs = 10000, stepMs = 100) => {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (predicate()) return true;
    await sleep(stepMs);
  }
  return predicate();
};

describe('hermesWorker real ffmpeg', () => {
  let workDir;
  let worker;
  let clipPath;
  let outPath;

  beforeAll(() => {
    workDir = mkdtempSync(join(tmpdir(), 'hermes-worker-ffmpeg-test-'));
    clipPath = join(workDir, 'clip.mp4');
    outPath = join(workDir, 'out.flv');
    execFileSync(
      'ffmpeg',
      [
        '-y',
        '-f', 'lavfi', '-i', 'testsrc=duration=2:size=640x360:rate=30',
        '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2',
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
        '-c:a', 'aac', '-shortest', clipPath,
      ],
      { timeout: 30000, stdio: 'ignore' },
    );
    expect(existsSync(clipPath)).toBe(true);
    worker = createHermesWorker({
      workDir,
      mediaDir: workDir,
      allowFileOutputs: true,
      ingestGraceMs: 100,
    });
  }, 60000);

  afterAll(() => {
    try {
      worker?.stopJob('cloud_ff1');
    } catch {
      // Already stopped.
    }
    rmSync(workDir, { recursive: true, force: true });
  });

  it('plays a playlist to a file output, survives standby, and completes on stop', async () => {
    const job = worker.startJob({
      sessionId: 'cloud_ff1',
      userId: 'user1',
      source: { type: 'playlist', items: [{ file: 'clip.mp4' }] },
      destinations: [{ id: 'file1', platform: 'file', ingestUrl: `file:${outPath}` }],
      quality: '720p',
      bitrateKbps: 2000,
      recording: { enabled: false },
    });
    expect(job.state).toBe('running');

    expect(await waitFor(() => existsSync(outPath) && statSync(outPath).size > 1000)).toBe(true);
    const size1 = statSync(outPath).size;
    await sleep(1500);
    const size2 = statSync(outPath).size;
    expect(size2).toBeGreaterThan(size1);
    expect(worker.getJob('cloud_ff1').state).toBe('running');

    // Standby slate: same output keeps being written by a new FFmpeg.
    const standby = worker.switchToStandby('cloud_ff1', 'test-standby');
    expect(standby.state).toBe('standby');
    await sleep(1200);
    expect(existsSync(outPath)).toBe(true);
    expect(worker.getJob('cloud_ff1').state).toBe('standby');

    const restored = worker.restorePrimary('cloud_ff1');
    expect(restored.state).toBe('running');
    await sleep(800);
    expect(worker.getJob('cloud_ff1').state).toBe('running');

    worker.stopJob('cloud_ff1');
    expect(await waitFor(() => worker.getJob('cloud_ff1').state === 'completed')).toBe(true);
  }, 30000);
});
