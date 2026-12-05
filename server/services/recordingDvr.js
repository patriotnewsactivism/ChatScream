/**
 * recordingDvr — DVR toolkit for the ChatScream recording system
 * (Assembly Bible Phase 3, item 13).
 *
 * Pure/testable pieces of the DVR, kept free of HTTP and WebSocket
 * concerns so the relay and the API can both use them:
 *
 * - ReplayBuffer: bounded in-memory ring of recent ingest chunks (the
 *   instant-replay buffer). Clips are cut from it without touching the
 *   live archive process or the broadcast.
 * - Transcript builders: WebVTT / SRT / plain-text from live-caption
 *   chunks ({ text, timestamp }) captured by useStreamTranscript.
 * - FFmpeg helpers: probe, trim-to-MP4 clip, preview clip + poster frame.
 * - Crash-recovery journal: a small JSON manifest written next to each
 *   in-progress archive so a relay crash leaves a recoverable record.
 * - Retention helpers live in recordingPolicy.js; this module handles
 *   the on-disk side (finding orphaned archives).
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const DEFAULT_FFMPEG_TIMEOUT_MS = 120_000;

/** Run ffmpeg, resolving on exit 0 and rejecting with stderr otherwise. */
export const runFfmpeg = (args, { timeoutMs = DEFAULT_FFMPEG_TIMEOUT_MS } = {}) =>
  new Promise((resolve, reject) => {
    let proc;
    try {
      proc = spawn('ffmpeg', args, { stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (error) {
      reject(error);
      return;
    }
    let stderr = '';
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { proc.kill('SIGKILL'); } catch {}
      reject(new Error(`ffmpeg timed out after ${timeoutMs}ms: ${stderr.slice(-500)}`));
    }, timeoutMs);
    timer.unref?.();
    proc.stderr?.on('data', (chunk) => {
      stderr += chunk.toString();
      if (stderr.length > 8192) stderr = stderr.slice(-8192);
    });
    proc.on('error', (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(error);
    });
    proc.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code === 0) resolve({ stderr });
      else reject(new Error(`ffmpeg exited with code ${code}: ${stderr.slice(-500)}`));
    });
  });

/** Run ffprobe and return the parsed JSON for a media file. */
export const runFfprobe = (filePath, { timeoutMs = 30_000 } = {}) =>
  new Promise((resolve, reject) => {
    let proc;
    try {
      proc = spawn(
        'ffprobe',
        ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', filePath],
        { stdio: ['ignore', 'pipe', 'pipe'] },
      );
    } catch (error) {
      reject(error);
      return;
    }
    let stdout = '';
    let stderr = '';
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { proc.kill('SIGKILL'); } catch {}
      reject(new Error(`ffprobe timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    timer.unref?.();
    proc.stdout?.on('data', (chunk) => { stdout += chunk.toString(); });
    proc.stderr?.on('data', (chunk) => { stderr += chunk.toString(); });
    proc.on('error', (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(error);
    });
    proc.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code !== 0) {
        reject(new Error(`ffprobe exited with code ${code}: ${stderr.slice(-500)}`));
        return;
      }
      try {
        resolve(JSON.parse(stdout));
      } catch (error) {
        reject(new Error(`ffprobe returned invalid JSON: ${error.message}`));
      }
    });
  });

/**
 * Probe a media file: duration, codecs, dimensions, audio presence.
 * Returns null-shaped info instead of throwing when the file has no
 * usable streams, so callers can decide (e.g. audio-only sources).
 */
export const probeMedia = async (filePath, deps = {}) => {
  const probe = deps.runFfprobe || runFfprobe;
  const data = await probe(filePath);
  const format = data?.format || {};
  const streams = Array.isArray(data?.streams) ? data.streams : [];
  const video = streams.find((s) => s?.codec_type === 'video');
  const audio = streams.find((s) => s?.codec_type === 'audio');
  const durationSeconds = Number(format.duration) || 0;
  return {
    durationSeconds,
    hasVideo: Boolean(video),
    hasAudio: Boolean(audio),
    videoCodec: video?.codec_name || null,
    audioCodec: audio?.codec_name || null,
    width: Number(video?.width) || 0,
    height: Number(video?.height) || 0,
  };
};

// ── Instant-replay buffer ──────────────────────────────────────────────────

/**
 * Bounded ring buffer of recent ingest chunks, keyed by wall-clock time.
 * The init segment (WebM/MP4 header) is stored separately: a clip is
 * init + the chunks inside the requested window, which is what makes a
 * cut playable without re-encoding the whole broadcast.
 *
 * Bounds are enforced on both time and bytes so a long broadcast can
 * never grow the buffer without limit.
 */
export class ReplayBuffer {
  constructor({ maxSeconds = 120, maxBytes = 96 * 1024 * 1024 } = {}) {
    this.maxSeconds = Math.max(1, Number(maxSeconds) || 120);
    this.maxBytes = Math.max(1024 * 1024, Number(maxBytes) || 96 * 1024 * 1024);
    this.initSegment = null;
    this.entries = []; // [{ data: Buffer, atMs }]
    this.bytes = 0;
  }

  setInitSegment(data) {
    if (data && data.length > 0) this.initSegment = Buffer.from(data);
  }

  get hasInit() {
    return Boolean(this.initSegment);
  }

  push(data, atMs = Date.now()) {
    if (!data || data.length === 0) return;
    const buf = Buffer.isBuffer(data) ? data : Buffer.from(data);
    this.entries.push({ data: buf, atMs: Number(atMs) });
    this.bytes += buf.length;
    this.prune(Number(atMs));
  }

  prune(nowMs = Date.now()) {
    const cutoff = nowMs - this.maxSeconds * 1000;
    while (this.entries.length > 0 && (this.entries[0].atMs < cutoff || this.bytes > this.maxBytes)) {
      const removed = this.entries.shift();
      this.bytes -= removed.data.length;
    }
  }

  /** [oldestMs, newestMs] covered by the buffer, or null when empty. */
  window() {
    if (this.entries.length === 0) return null;
    return {
      startMs: this.entries[0].atMs,
      endMs: this.entries[this.entries.length - 1].atMs,
    };
  }

  /**
   * Chunks whose timestamps fall inside [startMs, endMs], plus the init
   * segment. Returns null when the buffer cannot cover the window.
   */
  clipWindow(startMs, endMs) {
    if (!this.initSegment) return null;
    const win = this.window();
    if (!win) return null;
    if (startMs < win.startMs || endMs > win.endMs + 1000 || endMs <= startMs) return null;
    const chunks = this.entries
      .filter((entry) => entry.atMs >= startMs && entry.atMs <= endMs)
      .map((entry) => entry.data);
    if (chunks.length === 0) return null;
    return { init: this.initSegment, chunks };
  }

  clear() {
    this.entries = [];
    this.bytes = 0;
    this.initSegment = null;
  }

  stats() {
    const win = this.window();
    return {
      entries: this.entries.length,
      bytes: this.bytes,
      hasInit: this.hasInit,
      windowSeconds: win ? Math.round((win.endMs - win.startMs) / 1000) : 0,
    };
  }
}

// ── Clip / preview validation ──────────────────────────────────────────────

export const MAX_CLIP_SECONDS = 600; // 10 minutes per clip

export const validateClipRange = ({
  startSeconds,
  endSeconds,
  durationSeconds,
  maxClipSeconds = MAX_CLIP_SECONDS,
}) => {
  const start = Number(startSeconds);
  const end = Number(endSeconds);
  const duration = Number(durationSeconds);
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start) {
    return { valid: false, error: 'Clip start must be before clip end, both at or after 0.' };
  }
  if (Number.isFinite(duration) && duration > 0 && end > duration) {
    return { valid: false, error: 'Clip end is beyond the end of the recording.' };
  }
  if (end - start > maxClipSeconds) {
    return { valid: false, error: `Clips are limited to ${maxClipSeconds} seconds.` };
  }
  return { valid: true, startSeconds: start, endSeconds: end, durationSeconds: end - start };
};

// ── FFmpeg clip / preview ──────────────────────────────────────────────────

/** Standardized MP4/H.264/AAC clip arguments (re-encode: accurate cuts). */
export const buildClipArgs = (sourcePath, startSeconds, endSeconds, outputPath) => [
  '-ss', String(startSeconds),
  '-i', sourcePath,
  '-t', String(endSeconds - startSeconds),
  '-map', '0:v:0',
  '-map', '0:a?',
  '-c:v', 'libx264',
  '-preset', 'veryfast',
  '-crf', '23',
  '-c:a', 'aac',
  '-b:a', '128k',
  '-movflags', '+faststart',
  '-y',
  outputPath,
];

/**
 * Cut a standardized MP4/H.264/AAC clip out of a recording without
 * touching the live broadcast (separate ffmpeg process, read-only input).
 */
export const createClip = async ({
  sourcePath,
  startSeconds,
  endSeconds,
  outputPath,
  durationSeconds,
  runFfmpeg: run = runFfmpeg,
}) => {
  const checked = validateClipRange({ startSeconds, endSeconds, durationSeconds });
  if (!checked.valid) throw new Error(checked.error);
  if (!fs.existsSync(sourcePath)) throw new Error(`Clip source not found at ${sourcePath}`);
  await run(buildClipArgs(sourcePath, checked.startSeconds, checked.endSeconds, outputPath));
  const stat = fs.statSync(outputPath);
  if (stat.size < 1024) throw new Error('Clip export produced an empty file.');
  return {
    outputPath,
    sizeBytes: stat.size,
    startSeconds: checked.startSeconds,
    endSeconds: checked.endSeconds,
    durationSeconds: checked.durationSeconds,
  };
};

/**
 * Recording preview: a short MP4 clip starting at `atSeconds` plus a
 * poster JPEG frame at the same position. Either output may be skipped
 * by passing a null path.
 */
export const generatePreview = async ({
  sourcePath,
  atSeconds = 0,
  previewSeconds = 15,
  outputPath = null,
  posterPath = null,
  durationSeconds,
  runFfmpeg: run = runFfmpeg,
}) => {
  if (!fs.existsSync(sourcePath)) throw new Error(`Preview source not found at ${sourcePath}`);
  const at = Math.max(0, Number(atSeconds) || 0);
  const result = { atSeconds: at, previewPath: null, previewSizeBytes: 0, posterPath: null, posterSizeBytes: 0 };
  if (posterPath) {
    await run([
      '-ss', String(at),
      '-i', sourcePath,
      '-frames:v', '1',
      '-q:v', '3',
      '-y',
      posterPath,
    ]);
    result.posterPath = posterPath;
    result.posterSizeBytes = fs.statSync(posterPath).size;
  }
  if (outputPath) {
    const end = at + Math.max(1, Number(previewSeconds) || 15);
    // A preview past the end of a short recording just clips to the end.
    const clipEnd = Number.isFinite(durationSeconds) && durationSeconds > 0
      ? Math.min(end, durationSeconds)
      : end;
    if (clipEnd <= at) throw new Error('Preview start is beyond the end of the recording.');
    await run(buildClipArgs(sourcePath, at, clipEnd, outputPath));
    result.previewPath = outputPath;
    result.previewSizeBytes = fs.statSync(outputPath).size;
    result.previewSeconds = clipEnd - at;
  }
  return result;
};

// ── Transcripts ────────────────────────────────────────────────────────────

const pad = (value, length = 2) => String(value).padStart(length, '0');

const formatVttTime = (seconds) => {
  const total = Math.max(0, Number(seconds) || 0);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = Math.floor(total % 60);
  const ms = Math.round((total - Math.floor(total)) * 1000);
  return `${pad(h)}:${pad(m)}:${pad(s)}.${pad(ms, 3)}`;
};

const formatSrtTime = (seconds) => formatVttTime(seconds).replace('.', ',');

/** Normalize caption chunks: drop empties, sort by timestamp, coerce numbers. */
export const normalizeTranscriptChunks = (chunks) => {
  const list = (Array.isArray(chunks) ? chunks : [])
    .map((chunk) => ({
      text: String(chunk?.text || '').trim(),
      timestamp: Math.max(0, Number(chunk?.timestamp) || 0),
    }))
    .filter((chunk) => chunk.text.length > 0)
    .sort((a, b) => a.timestamp - b.timestamp);
  return list;
};

/** WebVTT transcript from live-caption chunks. */
export const buildTranscriptVtt = (chunks) => {
  const list = normalizeTranscriptChunks(chunks);
  const lines = ['WEBVTT', ''];
  list.forEach((chunk, index) => {
    const next = list[index + 1];
    const end = next ? Math.min(next.timestamp, chunk.timestamp + 30) : chunk.timestamp + 4;
    lines.push(`${formatVttTime(chunk.timestamp)} --> ${formatVttTime(Math.max(end, chunk.timestamp + 0.5))}`);
    lines.push(chunk.text);
    lines.push('');
  });
  return lines.join('\n');
};

/** SubRip (SRT) transcript from live-caption chunks. */
export const buildTranscriptSrt = (chunks) => {
  const list = normalizeTranscriptChunks(chunks);
  const lines = [];
  list.forEach((chunk, index) => {
    const next = list[index + 1];
    const end = next ? Math.min(next.timestamp, chunk.timestamp + 30) : chunk.timestamp + 4;
    lines.push(String(index + 1));
    lines.push(`${formatSrtTime(chunk.timestamp)} --> ${formatSrtTime(Math.max(end, chunk.timestamp + 0.5))}`);
    lines.push(chunk.text);
    lines.push('');
  });
  return lines.join('\n');
};

/** Plain-text transcript with [mm:ss] markers, for download/export. */
export const buildTranscriptText = (chunks) => {
  const list = normalizeTranscriptChunks(chunks);
  if (list.length === 0) return 'No transcript captured.';
  const lines = list.map((chunk) => {
    const total = Math.floor(chunk.timestamp);
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    const stamp = h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
    return `[${stamp}] ${chunk.text}`;
  });
  return lines.join('\n');
};

// ── Crash-recovery journal ─────────────────────────────────────────────────

export const recordingManifestPath = (dir, recordingId) =>
  path.join(dir, `${String(recordingId).replace(/[^a-zA-Z0-9_-]/g, '_')}.json`);

export const recoveredManifestPath = (dir, recordingId) =>
  path.join(dir, 'recovered', `${String(recordingId).replace(/[^a-zA-Z0-9_-]/g, '_')}.json`);

/**
 * Journal written when an archive starts and removed when it finalizes
 * cleanly. A manifest left behind means the relay died mid-recording:
 * the archive file next to it is recoverable.
 */
export const writeRecordingManifest = (dir, manifest) => {
  fs.mkdirSync(dir, { recursive: true });
  const file = recordingManifestPath(dir, manifest.recordingId);
  fs.writeFileSync(file, JSON.stringify({ ...manifest, journalVersion: 1 }, null, 2));
  return file;
};

export const readRecordingManifest = (dir, recordingId) => {
  const file = recordingManifestPath(dir, recordingId);
  if (!fs.existsSync(file)) return null;
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
};

export const deleteRecordingManifest = (dir, recordingId) => {
  try {
    const file = recordingManifestPath(dir, recordingId);
    if (fs.existsSync(file)) fs.unlinkSync(file);
  } catch {}
};

/**
 * Scan a recording directory for archive files whose session is no
 * longer active (a crash, or a relay restart). Each entry carries its
 * journal manifest when one exists, so the recovery pass knows the
 * owner and start time without guessing from the filename.
 */
export const findOrphanedRecordings = (dir, activeRecordingIds = new Set()) => {
  if (!fs.existsSync(dir)) return [];
  const active = activeRecordingIds instanceof Set
    ? activeRecordingIds
    : new Set(activeRecordingIds || []);
  const out = [];
  for (const name of fs.readdirSync(dir)) {
    if (!name.endsWith('.mkv') && !name.endsWith('.mp4') && !name.endsWith('.webm')) continue;
    const recordingId = name.replace(/\.(mkv|mp4|webm)$/, '');
    if (active.has(recordingId)) continue;
    const filePath = path.join(dir, name);
    let stat;
    try {
      stat = fs.statSync(filePath);
    } catch {
      continue;
    }
    if (!stat.isFile() || stat.size < 1024) continue;
    out.push({
      recordingId,
      filePath,
      sizeBytes: stat.size,
      mtimeMs: stat.mtimeMs,
      manifest: readRecordingManifest(dir, recordingId),
    });
  }
  return out.sort((a, b) => a.mtimeMs - b.mtimeMs);
};

/** A recovered recording: uploaded to storage, awaiting registration. */
export const writeRecoveredManifest = (dir, manifest) => {
  const recoveredDir = path.join(dir, 'recovered');
  fs.mkdirSync(recoveredDir, { recursive: true });
  const file = recoveredManifestPath(dir, manifest.recordingId);
  fs.writeFileSync(file, JSON.stringify({ ...manifest, recoveredAt: new Date().toISOString() }, null, 2));
  return file;
};

export const readRecoveredManifests = (dir) => {
  const recoveredDir = path.join(dir, 'recovered');
  if (!fs.existsSync(recoveredDir)) return [];
  const out = [];
  for (const name of fs.readdirSync(recoveredDir)) {
    if (!name.endsWith('.json')) continue;
    try {
      const parsed = JSON.parse(fs.readFileSync(path.join(recoveredDir, name), 'utf8'));
      if (parsed && parsed.recordingId && parsed.storageKey) out.push(parsed);
    } catch {}
  }
  return out.sort((a, b) => String(a.recoveredAt || '').localeCompare(String(b.recoveredAt || '')));
};

export const deleteRecoveredManifest = (dir, recordingId) => {
  try {
    const file = recoveredManifestPath(dir, recordingId);
    if (fs.existsSync(file)) fs.unlinkSync(file);
  } catch {}
};
