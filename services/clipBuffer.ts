/**
 * Clip Buffer Service — instant replay
 *
 * Maintains a rolling buffer of the canvas stream so creators can save
 * "that moment" at any time during a live broadcast. The buffer length is
 * configurable (ChatScream Assembly Bible Phase 3, item 14: instant
 * replay); the default 30 seconds preserves the original behavior.
 *
 * Usage:
 *   const buf = new ClipBuffer(canvasStream, { bufferSeconds: 60 });
 *   buf.start();
 *   // later…
 *   buf.saveClip(15); // save the last 15 seconds as a WebM download
 *   buf.stop();
 */

export interface ClipBufferOptions {
  /** Rolling window in seconds. Default 30. */
  bufferSeconds?: number;
  /** MediaRecorder segment length in seconds. Default 2. */
  segmentSeconds?: number;
}

export const DEFAULT_CLIP_BUFFER_SECONDS = 30;
export const MIN_CLIP_BUFFER_SECONDS = 5;
export const MAX_CLIP_BUFFER_SECONDS = 300;

export class ClipBuffer {
  private stream: MediaStream;
  private recorder: MediaRecorder | null = null;
  private chunks: { blob: Blob; ts: number }[] = [];
  private running = false;
  private bufferSeconds: number;
  private segmentSeconds: number;

  constructor(stream: MediaStream, options: ClipBufferOptions = {}) {
    this.stream = stream;
    this.bufferSeconds = Math.min(
      MAX_CLIP_BUFFER_SECONDS,
      Math.max(MIN_CLIP_BUFFER_SECONDS, options.bufferSeconds ?? DEFAULT_CLIP_BUFFER_SECONDS),
    );
    this.segmentSeconds = Math.max(1, options.segmentSeconds ?? 2);
  }

  /** Rolling window in seconds. */
  getBufferSeconds(): number {
    return this.bufferSeconds;
  }

  /** Seconds currently buffered (0 when nothing recorded yet). */
  getBufferedSeconds(): number {
    if (this.chunks.length === 0) return 0;
    const oldest = this.chunks[0].ts;
    return Math.min(this.bufferSeconds, (Date.now() - oldest) / 1000);
  }

  start() {
    if (this.running) return;
    this.running = true;
    this.chunks = [];
    this.record();
  }

  stop() {
    this.running = false;
    this.recorder?.stop();
    this.recorder = null;
  }

  /**
   * Save the last `seconds` of video as a WebM download. Defaults to the
   * whole buffer. `filename` defaults to a timestamped clip name.
   * Returns false when nothing is buffered yet.
   */
  async saveClip(seconds?: number, filename?: string): Promise<boolean> {
    const wantSeconds = Math.min(
      this.bufferSeconds,
      Math.max(1, seconds ?? this.bufferSeconds),
    );
    const cutoff = Date.now() - wantSeconds * 1000;
    const recent = this.chunks.filter((c) => c.ts >= cutoff).map((c) => c.blob);
    if (recent.length === 0) {
      console.warn('[ClipBuffer] No clip data available yet.');
      return false;
    }
    const blob = new Blob(recent, { type: recent[0].type || 'video/webm' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename ?? `clip-${Date.now()}.webm`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
    return true;
  }

  /** True when we have at least 5 seconds buffered. */
  get hasData(): boolean {
    const cutoff = Date.now() - 5_000;
    return this.chunks.some((c) => c.ts >= cutoff);
  }

  private record() {
    if (!this.running) return;

    const mimeType = MediaRecorder.isTypeSupported('video/webm;codecs=h264,aac')
      ? 'video/webm;codecs=h264,aac'
      : 'video/webm';

    try {
      this.recorder = new MediaRecorder(this.stream, { mimeType });
    } catch {
      this.recorder = new MediaRecorder(this.stream);
    }

    this.recorder.ondataavailable = (evt) => {
      if (evt.data.size > 0) {
        this.chunks.push({ blob: evt.data, ts: Date.now() });
        // Prune old chunks beyond buffer window + 5s margin
        const cutoff = Date.now() - (this.bufferSeconds + 5) * 1000;
        this.chunks = this.chunks.filter((c) => c.ts >= cutoff);
      }
    };

    this.recorder.onstop = () => {
      // Chain into the next recording segment immediately
      if (this.running) this.record();
    };

    // Record in short segments so pruning is precise
    this.recorder.start(this.segmentSeconds * 1000);

    // Stop the segment after the buffer window so the buffer cycles cleanly
    setTimeout(() => {
      if (this.recorder?.state === 'recording') this.recorder.stop();
    }, this.bufferSeconds * 1000);
  }
}
