#!/usr/bin/env node
/**
 * Generate synthetic media fixtures with a local ffmpeg into a scratch
 * directory (default /tmp/chatscream-media-fixtures). Nothing is written
 * into the repo and no binary is committed.
 *
 * Outputs + a manifest.json describing the expected properties, so the
 * Vitest media suite (tests/media/ffmpeg-fixtures.test.ts) can assert the
 * real container files match what the harness asked for:
 *   tone.wav      — 440 Hz sine, 48 kHz, 16-bit mono, 1 s
 *   silence.wav   — digital silence, 48 kHz, 1 s
 *   testsrc.mp4   — 320x180 testsrc2, 30 fps, 1 s, H.264
 *   colorbars.mp4 — 320x180 SMPTE bars, 30 fps, 1 s, H.264
 *
 * Usage: node scripts/generate-media-fixtures.mjs [--out-dir <dir>]
 * Exits non-zero when ffmpeg/ffprobe is missing.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
const outDirFlag = args.indexOf('--out-dir');
const outDir =
  outDirFlag >= 0 && args[outDirFlag + 1]
    ? path.resolve(args[outDirFlag + 1])
    : '/tmp/chatscream-media-fixtures';

function run(cmd, cmdArgs) {
  execFileSync(cmd, cmdArgs, { stdio: 'pipe' });
}

try {
  run('ffmpeg', ['-version']);
  run('ffprobe', ['-version']);
} catch {
  console.error('generate-media-fixtures: ffmpeg and ffprobe must be on PATH');
  process.exit(1);
}

fs.mkdirSync(outDir, { recursive: true });

const jobs = [
  {
    file: 'tone.wav',
    args: ['-y', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=1', '-c:a', 'pcm_s16le'],
    expect: { kind: 'audio', codec: 'pcm_s16le', sampleRate: 48000, durationSeconds: 1 },
  },
  {
    file: 'silence.wav',
    args: ['-y', '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=mono', '-t', '1', '-c:a', 'pcm_s16le'],
    expect: { kind: 'audio', codec: 'pcm_s16le', sampleRate: 48000, durationSeconds: 1 },
  },
  {
    file: 'testsrc.mp4',
    args: ['-y', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=30:duration=1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p'],
    expect: { kind: 'video', codec: 'h264', width: 320, height: 180, durationSeconds: 1 },
  },
  {
    file: 'colorbars.mp4',
    args: ['-y', '-f', 'lavfi', '-i', 'smptebars=size=320x180:rate=30:duration=1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p'],
    expect: { kind: 'video', codec: 'h264', width: 320, height: 180, durationSeconds: 1 },
  },
];

const manifest = { generatedAt: new Date().toISOString(), outDir, files: {} };
for (const job of jobs) {
  const target = path.join(outDir, job.file);
  run('ffmpeg', [...job.args, target]);
  manifest.files[job.file] = job.expect;
}
fs.writeFileSync(path.join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2));
console.log(`generate-media-fixtures: wrote ${jobs.length} fixtures + manifest.json to ${outDir}`);
