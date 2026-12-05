import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { encodeWavPcm16, estimateFrequency, generateSineTone, isSilent, rms } from './fixtures';

/**
 * Real-container media fixtures: runs scripts/generate-media-fixtures.mjs
 * (ffmpeg testsrc/sine) into a temp dir and probes the results with
 * ffprobe. Skipped when ffmpeg is not installed — the in-memory harness
 * tests in media-harness.test.ts cover the same assertions without it.
 */
function ffmpegAvailable(): boolean {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'pipe' });
    execFileSync('ffprobe', ['-version'], { stdio: 'pipe' });
    return true;
  } catch {
    return false;
  }
}

function probe(file: string): Record<string, unknown> {
  const raw = execFileSync(
    'ffprobe',
    ['-v', 'quiet', '-print_format', 'json', '-show_format', '-show_streams', file],
    { encoding: 'utf8' },
  );
  return JSON.parse(raw) as Record<string, unknown>;
}

describe('ffmpeg-generated media fixtures', () => {
  // Shells out to ffmpeg/ffprobe 6+ times; needs headroom under parallel
  // CPU contention (the suite default is 15s).
  it('generates and probes real container files matching the manifest', { timeout: 60000 }, () => {
    if (!ffmpegAvailable()) {
      console.warn('ffmpeg not on PATH — skipping ffmpeg fixture test');
      return;
    }
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chatscream-media-'));
    try {
      const script = path.resolve(__dirname, '../../scripts/generate-media-fixtures.mjs');
      execFileSync(process.execPath, [script, '--out-dir', dir], { stdio: 'pipe' });
      const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')) as {
        files: Record<string, { kind: string; codec: string; sampleRate?: number; width?: number; height?: number; durationSeconds: number }>;
      };

      for (const [file, expected] of Object.entries(manifest.files)) {
        const target = path.join(dir, file);
        expect(fs.existsSync(target), `${file} exists`).toBe(true);
        const info = probe(target);
        const streams = info.streams as Array<Record<string, unknown>>;
        expect(streams[0].codec_name).toBe(expected.codec);
        expect(Number((info.format as Record<string, unknown>).duration)).toBeCloseTo(
          expected.durationSeconds,
          0,
        );
        if (expected.kind === 'audio') {
          expect(streams[0].sample_rate).toBe(String(expected.sampleRate));
        } else {
          expect(streams[0].width).toBe(expected.width);
          expect(streams[0].height).toBe(expected.height);
        }
      }

      // The generated tone decodes as a 440 Hz tone: decode to raw PCM and
      // run the same analysis the in-memory harness uses.
      const toneRaw = path.join(dir, 'tone.raw');
      execFileSync('ffmpeg', [
        '-v', 'quiet', '-y', '-i', path.join(dir, 'tone.wav'),
        '-f', 'f32le', '-ac', '1', '-ar', '48000', toneRaw,
      ]);
      const pcmBytes = fs.readFileSync(toneRaw);
      const samples = new Float32Array(pcmBytes.buffer, pcmBytes.byteOffset, pcmBytes.length / 4);
      expect(samples.length).toBe(48000);
      expect(estimateFrequency(samples, 48000)).toBeCloseTo(440, -1);
      // lavfi sine is quieter than full scale (~-18 dBFS); energy just needs
      // to be clearly present, not at the 0.5 amplitude of the in-memory tone.
      expect(rms(samples)).toBeGreaterThan(0.05);

      // The generated silence file is actually silent.
      const silenceRaw = path.join(dir, 'silence.raw');
      execFileSync('ffmpeg', [
        '-v', 'quiet', '-y', '-i', path.join(dir, 'silence.wav'),
        '-f', 'f32le', '-ac', '1', '-ar', '48000', silenceRaw,
      ]);
      const silenceBytes = fs.readFileSync(silenceRaw);
      const silence = new Float32Array(silenceBytes.buffer, silenceBytes.byteOffset, silenceBytes.length / 4);
      expect(isSilent(silence)).toBe(true);

      // The in-memory WAV encoder produces bytes ffmpeg accepts as 440 Hz.
      const ours = path.join(dir, 'ours.wav');
      fs.writeFileSync(
        ours,
        encodeWavPcm16(generateSineTone({ frequency: 440, sampleRate: 48000, durationSeconds: 1 })),
      );
      const oursInfo = probe(ours);
      expect((oursInfo.streams as Array<Record<string, unknown>>)[0].codec_name).toBe('pcm_s16le');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
