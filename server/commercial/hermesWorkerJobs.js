/**
 * Hermes broadcast worker — job manager (Assembly Bible Phase 4, item 15).
 *
 * This is the Hermes-local replacement for the Cloud Run / AWS external
 * worker providers. It runs FFmpeg child processes on the Hermes host
 * (144.126.142.194) — the same host that already runs the API and the
 * relay — so no cloud resources are provisioned. The job contract mirrors
 * server/commercial/cloudWorker.js (the external worker HTTP API) so the
 * control plane in server/commercial/cloudProvider.js can treat Hermes as
 * just another provider.
 *
 * Job sources:
 * - `browser-ingest`: a camera (usually the director's phone) publishes
 *   MediaRecorder chunks over the worker's WebSocket ingest endpoint;
 *   chunks are piped to FFmpeg stdin (same pattern as server/relay.js).
 * - `url`: a direct public media URL (`-re -i <url>`), validated by
 *   server/commercial/mediaSources.js (public hosts only, no credentials).
 * - `playlist`: an ordered list of media items (public URLs and/or local
 *   files under the configured media dir), played via the FFmpeg concat
 *   demuxer, looped. This is what automated broadcasting runs on.
 *
 * Disconnect fallback (spec): the worker is a server-side process, so a
 * director phone disconnecting never stops playback — cloud-hosted media
 * keeps playing. If the disconnected phone was also the only camera
 * (browser-ingest source), the worker swaps the FFmpeg input to a
 * server-generated standby slate after a short grace period, and swaps
 * back when ingest resumes.
 *
 * Pure logic + injectable `spawn`: unit tests run with a fake spawn; the
 * real-FFmpeg smoke test (hermesWorkerFfmpeg.test.js) proves the args
 * against the FFmpeg installed on the host.
 */
import { spawn as nodeSpawn } from "node:child_process";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { assertPublicHostname } from "./mediaSources.js";

export const HERMES_PROVIDER = "hermes";

export const WORKER_JOB_STATES = Object.freeze({
  STARTING: "starting",
  RUNNING: "running",
  STANDBY: "standby",
  STOPPING: "stopping",
  COMPLETED: "completed",
  FAILED: "failed",
});

const TERMINAL_STATES = new Set([WORKER_JOB_STATES.COMPLETED, WORKER_JOB_STATES.FAILED]);

const clamp = (value, min, max, fallback) => {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, number));
};

const normalizeQuality = (value) =>
  String(value || "").toLowerCase() === "1080p" ? "1080p" : "720p";

const dimensionsForQuality = (quality) =>
  quality === "1080p" ? { width: 1920, height: 1080 } : { width: 1280, height: 720 };

const defaultBitrate = (quality) => (quality === "1080p" ? 6000 : 4000);

/** A destination the worker may write to. `file:` outputs are validation-only. */
export const normalizeWorkerDestination = (dest, { allowFileOutputs = false, workDir = "" } = {}) => {
  const ingestUrl = String(dest?.ingestUrl || dest?.rtmpUrl || dest?.url || "").trim();
  const streamKey = String(dest?.streamKey || "").trim();
  if (!ingestUrl) throw new Error("Each worker destination requires an ingest URL.");
  if (ingestUrl.startsWith("file:")) {
    if (!allowFileOutputs) {
      throw new Error("File destinations are only allowed for local validation.");
    }
    const filePath = resolve(workDir || ".", ingestUrl.slice("file:".length));
    const root = resolve(workDir || ".");
    if (filePath !== root && !filePath.startsWith(root + sep)) {
      throw new Error("File destinations must stay inside the worker directory.");
    }
    return {
      id: String(dest?.id || "file").slice(0, 120),
      platform: String(dest?.platform || "file").slice(0, 40),
      ingestUrl: `file:${filePath}`,
      filePath,
      streamKey: "",
    };
  }
  const url = new URL(ingestUrl);
  if (!["rtmp:", "rtmps:"].includes(url.protocol)) {
    throw new Error("Worker destinations must use RTMP or RTMPS (or file: for validation).");
  }
  if (url.username || url.password) {
    throw new Error("Embedded URL credentials are not allowed.");
  }
  assertPublicHostname(url.hostname);
  if (!streamKey) throw new Error("Each RTMP destination requires a stream key.");
  const base = url.toString().endsWith("/") ? url.toString() : `${url.toString()}/`;
  return {
    id: String(dest?.id || "").slice(0, 120),
    platform: String(dest?.platform || dest?.type || "custom").slice(0, 40),
    ingestUrl: `${base}${streamKey}`,
    streamKey: "",
  };
};

/** Validate one playlist item. Returns a normalized { kind, url|file, durationSeconds }. */
export const normalizePlaylistItem = (item, { mediaDir = "" } = {}) => {
  const durationSeconds =
    item?.durationSeconds == null ? null : Math.max(1, Math.floor(Number(item.durationSeconds) || 1));
  const rawUrl = String(item?.url || item?.playableUrl || "").trim();
  if (rawUrl) {
    const url = new URL(rawUrl);
    if (!["http:", "https:"].includes(url.protocol)) {
      throw new Error("Playlist URLs must use HTTP(S).");
    }
    if (url.username || url.password) {
      throw new Error("Embedded URL credentials are not allowed.");
    }
    assertPublicHostname(url.hostname);
    return { kind: "url", url: url.toString(), durationSeconds };
  }
  const rawFile = String(item?.file || item?.path || "").trim();
  if (rawFile) {
    if (!mediaDir) throw new Error("Local playlist files need a configured media directory.");
    const filePath = resolve(mediaDir, rawFile);
    const root = resolve(mediaDir);
    if (filePath !== root && !filePath.startsWith(root + sep)) {
      throw new Error("Playlist files must stay inside the media directory.");
    }
    return { kind: "file", file: filePath, durationSeconds };
  }
  throw new Error("Each playlist item needs a url or a file.");
};

const standbyFont = [
  "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
  "/usr/share/fonts/TTF/DejaVuSans-Bold.ttf",
].find((p) => {
  try {
    return existsSync(p);
  } catch {
    return false;
  }
});

/** Server-generated standby slate: dark slate + silence, keeps RTMP alive. */
export const buildStandbyInputArgs = ({ quality = "720p" } = {}) => {
  const { width, height } = dimensionsForQuality(quality);
  const args = [
    "-f", "lavfi",
    "-i", `color=c=0x0b1220:s=${width}x${height}:r=30`,
    "-f", "lavfi",
    "-i", "anullsrc=r=44100:cl=stereo",
  ];
  if (standbyFont) {
    args.push(
      "-vf",
      `drawtext=fontfile=${standbyFont}:text='Standby \\u2014 stream resumes shortly':fontcolor=white:fontsize=48:x=(w-text_w)/2:y=(h-text_h)/2:box=1:boxcolor=black@0.5:boxborderw=20`,
    );
  }
  return args;
};

const buildOutputArgs = ({ destinations, quality, bitrateKbps, recording }) => {
  const bitrate = clamp(bitrateKbps, 1000, 12000, defaultBitrate(quality));
  const args = [
    // Overwrite file outputs: standby/source restarts write to the same
    // destination path. RTMP outputs ignore this flag.
    "-y",
    "-map", "0:v:0",
    "-map", "0:a?",
    "-c:v", "libx264",
    "-preset", "veryfast",
    "-tune", "zerolatency",
    "-g", "60",
    "-b:v", `${bitrate}k`,
    "-maxrate", `${bitrate}k`,
    "-bufsize", `${bitrate * 2}k`,
    "-c:a", "aac",
    "-b:a", "128k",
    "-ar", "44100",
  ];
  for (const dest of destinations) {
    if (dest.filePath) {
      args.push("-f", "flv", dest.filePath);
    } else {
      args.push("-f", "flv", dest.ingestUrl);
    }
  }
  if (recording?.enabled && recording.filePath) {
    args.push("-map", "0:v:0", "-map", "0:a?", "-c", "copy", "-f", "matroska", "-y", recording.filePath);
  }
  return args;
};

/** Build the full FFmpeg argv for a job input. Pure — no processes started. */
export const buildHermesFfmpegArgs = (job, { playlistFile = null } = {}) => {
  const quality = normalizeQuality(job.quality);
  const source = job.source || {};
  let inputArgs;
  if (source.type === "playlist" || Array.isArray(source.items)) {
    if (!playlistFile) throw new Error("A playlist source needs a built playlist file.");
    inputArgs = ["-re", "-f", "concat", "-safe", "0", "-stream_loop", "-1", "-i", playlistFile];
  } else if (source.provider === "browser-ingest" || source.type === "browser-ingest") {
    // NOTE: no +nobuffer — on FFmpeg 8.x it breaks VP8/VP9-in-WebM decoding
    // from a pipe, which is exactly what browsers send (see server/relay.js).
    inputArgs = ["-fflags", "+flush_packets", "-flags", "low_delay", "-i", "pipe:0"];
  } else if (source.playableUrl || source.url) {
    const url = new URL(String(source.playableUrl || source.url));
    if (!["http:", "https:"].includes(url.protocol)) {
      throw new Error("URL sources must use HTTP(S).");
    }
    assertPublicHostname(url.hostname);
    inputArgs = ["-re", "-i", url.toString()];
  } else if (source.type === "standby") {
    inputArgs = buildStandbyInputArgs({ quality });
  } else {
    throw new Error("Unsupported worker source: provide browser-ingest, a playableUrl, or a playlist.");
  }
  return [...inputArgs, ...buildOutputArgs(job)];
};

/** Write an FFmpeg concat-demuxer playlist file for items starting at startIndex. */
export const buildPlaylistFile = (items, startIndex, filePath) => {
  const ordered = [...items.slice(startIndex), ...items.slice(0, startIndex)];
  const lines = [];
  for (const item of ordered) {
    const value = item.kind === "file" ? item.file : item.url;
    lines.push(`file '${String(value).replace(/'/g, "'\\''")}'`);
    if (item.durationSeconds) lines.push(`duration ${item.durationSeconds}`);
  }
  writeFileSync(filePath, `${lines.join("\n")}\n`, "utf8");
  return filePath;
};

export const hashControlToken = (token) =>
  createHash("sha256").update(String(token || "")).digest("hex");

export const verifyControlToken = (presented, storedHash) => {
  try {
    const a = Buffer.from(hashControlToken(presented), "utf8");
    const b = Buffer.from(String(storedHash || ""), "utf8");
    if (a.length !== b.length) return false;
    return timingSafeEqual(a, b);
  } catch {
    return false;
  }
};

export const createHermesWorker = ({
  spawn = nodeSpawn,
  ffmpegPath = process.env.HERMES_FFMPEG_PATH || "ffmpeg",
  workDir = process.env.HERMES_WORKER_DIR || "/tmp/chatscream-worker",
  mediaDir = process.env.HERMES_WORKER_MEDIA_DIR || "",
  now = () => Date.now(),
  onEvent = () => {},
  allowFileOutputs = String(process.env.HERMES_WORKER_ALLOW_FILE_OUTPUTS || "") === "true",
  ingestGraceMs = Number(process.env.HERMES_INGEST_GRACE_MS || 3000),
  killGraceMs = 2000,
} = {}) => {
  const jobs = new Map();
  try {
    mkdirSync(workDir, { recursive: true });
  } catch {
    // A missing work dir surfaces when the first job starts.
  }

  const publicJob = (job) => ({
    jobId: job.jobId,
    sessionId: job.sessionId,
    userId: job.userId,
    provider: HERMES_PROVIDER,
    state: job.state,
    fallback: job.fallback,
    fallbackReason: job.fallbackReason,
    source: job.publicSource,
    destinations: job.destinations.map((d) => ({ id: d.id, platform: d.platform })),
    quality: job.quality,
    bitrateKbps: job.bitrateKbps,
    playlistIndex: job.playlistIndex,
    startedAt: job.startedAt,
    endedAt: job.endedAt,
    lastError: job.lastError,
    ingestConnected: job.ingestConnected,
  });

  const killProc = (job, { intentional = true } = {}) => {
    const proc = job.proc;
    if (!proc) return;
    job.proc = null;
    // Per-proc flag, not per-job: the next spawn resets job state before
    // this proc's close event fires, so a job-level flag would be stale
    // by then (ffmpeg exits 255 on SIGTERM — an intentional kill must
    // never read as a job failure).
    proc.__hermesIntentionalKill = intentional;
    try {
      proc.stdin?.end?.();
    } catch {
      // stdin may already be closed.
    }
    try {
      proc.kill("SIGTERM");
    } catch {
      // Already dead.
    }
    proc.__hermesKillTimer = setTimeout(() => {
      try {
        proc.kill("SIGKILL");
      } catch {
        // Already dead.
      }
    }, killGraceMs);
    proc.__hermesKillTimer.unref?.();
  };

  const spawnFfmpeg = (job, inputArgs, { playlistFile = null } = {}) => {
    const args = [...inputArgs, ...buildOutputArgs(job)];
    job.playlistFile = playlistFile;
    const proc = spawn(ffmpegPath, args, { stdio: ["pipe", "ignore", "pipe"] });
    job.proc = proc;
    job.stderrTail = "";
    proc.stderr?.on("data", (chunk) => {
      job.stderrTail = `${job.stderrTail}${chunk.toString()}`.slice(-2048);
    });
    proc.on("error", (error) => {
      job.lastError = `FFmpeg failed to start: ${error.message}`;
      if (!TERMINAL_STATES.has(job.state)) {
        job.state = WORKER_JOB_STATES.FAILED;
        job.endedAt = new Date(now()).toISOString();
      }
      onEvent({ type: "job-failed", jobId: job.jobId, error: job.lastError });
    });
    proc.on("close", (code) => {
      if (proc.__hermesKillTimer) clearTimeout(proc.__hermesKillTimer);
      const isCurrent = job.proc === proc;
      if (isCurrent) job.proc = null;
      if (job.stopping) {
        job.state = WORKER_JOB_STATES.COMPLETED;
        job.endedAt = new Date(now()).toISOString();
        onEvent({ type: "job-completed", jobId: job.jobId });
        return;
      }
      // Intentional kills (standby swap, source switch, playlist advance)
      // never fail the job — ffmpeg exits 255 on SIGTERM.
      if (proc.__hermesIntentionalKill) return;
      // A replaced proc dying late is not the job dying.
      if (!isCurrent) return;
      if (code !== 0 && code !== null) {
        job.state = WORKER_JOB_STATES.FAILED;
        job.endedAt = new Date(now()).toISOString();
        job.lastError = job.stderrTail
          ? job.stderrTail.split("\n").filter(Boolean).slice(-3).join(" | ")
          : `FFmpeg exited with code ${code}.`;
        onEvent({ type: "job-failed", jobId: job.jobId, error: job.lastError });
      }
    });
    return proc;
  };

  /** (Re)start FFmpeg for the job's current input, honouring standby fallback. */
  const startInput = (job) => {
    if (job.fallback === "standby") {
      spawnFfmpeg(job, buildStandbyInputArgs({ quality: job.quality }));
      job.state = WORKER_JOB_STATES.STANDBY;
      return;
    }
    const source = job.source;
    if (source.type === "playlist" || Array.isArray(source.items)) {
      const playlistFile = join(workDir, `${job.jobId}.playlist.txt`);
      buildPlaylistFile(job.playlistItems, job.playlistIndex, playlistFile);
      spawnFfmpeg(job, ["-re", "-f", "concat", "-safe", "0", "-stream_loop", "-1", "-i", playlistFile], {
        playlistFile,
      });
    } else if (source.provider === "browser-ingest" || source.type === "browser-ingest") {
      spawnFfmpeg(job, ["-fflags", "+flush_packets", "-flags", "low_delay", "-i", "pipe:0"]);
    } else {
      // URL source — validated (public HTTP(S) host) at startJob/switchSource time.
      spawnFfmpeg(job, ["-re", "-i", String(source.playableUrl || source.url)]);
    }
    job.state = WORKER_JOB_STATES.RUNNING;
  };

  const startJob = (input) => {
    const sessionId = String(input?.sessionId || "").trim();
    const userId = String(input?.userId || "").trim();
    if (!sessionId) throw new Error("sessionId is required.");
    if (!userId) throw new Error("userId is required.");
    const jobId = String(input?.jobId || sessionId);
    if (jobs.has(jobId)) throw new Error(`Worker job ${jobId} already exists.`);
    const quality = normalizeQuality(input?.quality);
    const bitrateKbps = clamp(input?.bitrateKbps, 1000, 12000, defaultBitrate(quality));
    const destinations = (Array.isArray(input?.destinations) ? input.destinations : []).map((d) =>
      normalizeWorkerDestination(d, { allowFileOutputs, workDir }),
    );
    if (destinations.length === 0) {
      throw new Error("At least one destination is required.");
    }

    const rawSource = input?.source || {};
    let source;
    let playlistItems = [];
    let publicSource;
    if (Array.isArray(rawSource.items)) {
      playlistItems = rawSource.items.map((item) => normalizePlaylistItem(item, { mediaDir }));
      if (playlistItems.length === 0) throw new Error("A playlist source needs at least one item.");
      source = { type: "playlist", items: playlistItems };
      publicSource = { type: "playlist", itemCount: playlistItems.length };
    } else if (rawSource.provider === "browser-ingest" || rawSource.type === "browser-ingest") {
      source = { provider: "browser-ingest" };
      publicSource = { provider: "browser-ingest" };
    } else if (rawSource.playableUrl || rawSource.url) {
      const url = new URL(String(rawSource.playableUrl || rawSource.url));
      if (!["http:", "https:"].includes(url.protocol)) {
        throw new Error("URL sources must use HTTP(S).");
      }
      assertPublicHostname(url.hostname);
      source = { provider: rawSource.provider || "direct-url", playableUrl: url.toString() };
      publicSource = { provider: source.provider, hostname: url.hostname };
    } else {
      throw new Error("Unsupported worker source: provide browser-ingest, a playableUrl, or a playlist.");
    }

    const recording =
      input?.recording?.enabled === false
        ? { enabled: false }
        : {
            enabled: true,
            filePath: join(workDir, `${jobId}.recording.mkv`),
          };

    const job = {
      jobId,
      sessionId,
      userId,
      source,
      playlistItems,
      playlistIndex: 0,
      publicSource,
      destinations,
      quality,
      bitrateKbps,
      recording,
      maxDurationSeconds:
        input?.maxDurationSeconds == null
          ? null
          : Math.max(60, Math.floor(Number(input.maxDurationSeconds) || 60)),
      state: WORKER_JOB_STATES.STARTING,
      fallback: "none",
      fallbackReason: null,
      ingestConnected: source.provider === "browser-ingest" ? false : null,
      proc: null,
      stopping: false,
      stderrTail: "",
      lastError: null,
      startedAt: new Date(now()).toISOString(),
      endedAt: null,
      maxDurationTimer: null,
      ingestGraceTimer: null,
      controlTokenHash: null,
    };

    if (job.maxDurationSeconds) {
      job.maxDurationTimer = setTimeout(() => {
        if (!TERMINAL_STATES.has(job.state)) {
          job.lastError = "Maximum job duration reached.";
          stopJob(jobId);
        }
      }, job.maxDurationSeconds * 1000);
      job.maxDurationTimer.unref?.();
    }

    jobs.set(jobId, job);
    try {
      startInput(job);
    } catch (error) {
      jobs.delete(jobId);
      throw error;
    }
    onEvent({ type: "job-started", jobId, sessionId, state: job.state });
    return publicJob(job);
  };

  const stopJob = (jobId) => {
    const job = jobs.get(jobId);
    if (!job) return null;
    if (TERMINAL_STATES.has(job.state)) return publicJob(job);
    job.stopping = true;
    job.state = WORKER_JOB_STATES.STOPPING;
    if (job.maxDurationTimer) clearTimeout(job.maxDurationTimer);
    if (job.ingestGraceTimer) clearTimeout(job.ingestGraceTimer);
    if (job.proc) {
      killProc(job);
    } else {
      job.state = WORKER_JOB_STATES.COMPLETED;
      job.endedAt = new Date(now()).toISOString();
    }
    return publicJob(job);
  };

  const getJob = (jobId) => {
    const job = jobs.get(jobId);
    return job ? publicJob(job) : null;
  };

  const listJobs = () => [...jobs.values()].map(publicJob);

  /** Feed one ingest chunk to the running FFmpeg stdin. False when no live input. */
  const writeIngest = (jobId, chunk) => {
    const job = jobs.get(jobId);
    if (!job || !job.proc || !job.proc.stdin?.writable) return false;
    if (job.fallback === "standby") return false;
    try {
      job.proc.stdin.write(chunk);
      return true;
    } catch {
      return false;
    }
  };

  const noteIngestConnected = (jobId) => {
    const job = jobs.get(jobId);
    if (!job) return null;
    job.ingestConnected = true;
    if (job.ingestGraceTimer) {
      clearTimeout(job.ingestGraceTimer);
      job.ingestGraceTimer = null;
    }
    if (job.fallback === "standby") {
      job.fallback = "none";
      job.fallbackReason = null;
      killProc(job);
      startInput(job);
      onEvent({ type: "ingest-restored", jobId });
    }
    return publicJob(job);
  };

  const noteIngestDisconnected = (jobId) => {
    const job = jobs.get(jobId);
    if (!job) return null;
    job.ingestConnected = false;
    if (job.source.provider !== "browser-ingest" && job.source.type !== "browser-ingest") {
      return publicJob(job);
    }
    if (job.fallback === "standby" || TERMINAL_STATES.has(job.state)) return publicJob(job);
    if (job.ingestGraceTimer) return publicJob(job);
    job.ingestGraceTimer = setTimeout(() => {
      job.ingestGraceTimer = null;
      switchToStandby(jobId, "camera-ingest-lost");
    }, ingestGraceMs);
    job.ingestGraceTimer.unref?.();
    return publicJob(job);
  };

  /** Swap the live feed for the standby slate (disconnect fallback). */
  const switchToStandby = (jobId, reason = "standby-requested") => {
    const job = jobs.get(jobId);
    if (!job || TERMINAL_STATES.has(job.state)) return null;
    if (job.fallback === "standby") return publicJob(job);
    job.fallback = "standby";
    job.fallbackReason = reason;
    killProc(job);
    startInput(job);
    onEvent({ type: "standby", jobId, reason });
    return publicJob(job);
  };

  const restorePrimary = (jobId) => {
    const job = jobs.get(jobId);
    if (!job || TERMINAL_STATES.has(job.state)) return null;
    if (job.fallback !== "standby") return publicJob(job);
    job.fallback = "none";
    job.fallbackReason = null;
    killProc(job);
    startInput(job);
    onEvent({ type: "standby-cleared", jobId });
    return publicJob(job);
  };

  /** Advance the playlist to the next item and restart the input there. */
  const playlistNext = (jobId) => {
    const job = jobs.get(jobId);
    if (!job || TERMINAL_STATES.has(job.state)) return null;
    if (!job.playlistItems.length) throw new Error("Job has no playlist.");
    job.playlistIndex = (job.playlistIndex + 1) % job.playlistItems.length;
    if (job.fallback === "standby") return publicJob(job);
    killProc(job);
    startInput(job);
    onEvent({ type: "playlist-next", jobId, playlistIndex: job.playlistIndex });
    return publicJob(job);
  };

  const switchSource = (jobId, rawSource) => {
    const job = jobs.get(jobId);
    if (!job || TERMINAL_STATES.has(job.state)) return null;
    if (Array.isArray(rawSource?.items)) {
      job.playlistItems = rawSource.items.map((item) => normalizePlaylistItem(item, { mediaDir }));
      if (!job.playlistItems.length) throw new Error("A playlist source needs at least one item.");
      job.source = { type: "playlist", items: job.playlistItems };
      job.playlistIndex = 0;
      job.publicSource = { type: "playlist", itemCount: job.playlistItems.length };
    } else if (rawSource?.playableUrl || rawSource?.url) {
      const url = new URL(String(rawSource.playableUrl || rawSource.url));
      if (!["http:", "https:"].includes(url.protocol)) {
        throw new Error("URL sources must use HTTP(S).");
      }
      assertPublicHostname(url.hostname);
      job.source = { provider: rawSource.provider || "direct-url", playableUrl: url.toString() };
      job.publicSource = { provider: job.source.provider, hostname: url.hostname };
    } else if (rawSource?.provider === "browser-ingest" || rawSource?.type === "browser-ingest") {
      job.source = { provider: "browser-ingest" };
      job.publicSource = { provider: "browser-ingest" };
      job.ingestConnected = false;
    } else {
      throw new Error("Unsupported worker source.");
    }
    if (job.fallback === "standby") return publicJob(job);
    killProc(job);
    startInput(job);
    onEvent({ type: "source-switched", jobId });
    return publicJob(job);
  };

  /** Apply one validated director control command to a job. */
  const controlJob = (jobId, command) => {
    if (!command || typeof command !== "object") throw new Error("A control command is required.");
    switch (command.type) {
      case "standby":
        return command.active === false ? restorePrimary(jobId) : switchToStandby(jobId, "director-standby");
      case "playlist-next":
        return playlistNext(jobId);
      case "switch-source":
        return switchSource(jobId, command.source);
      default:
        throw new Error(`Unsupported worker control command: ${String(command.type || "")}`);
    }
  };

  /** Mint a per-job control token; only the SHA-256 hash is kept. */
  const mintControlToken = (jobId) => {
    const job = jobs.get(jobId);
    if (!job) return null;
    const token = randomBytes(32).toString("hex");
    job.controlTokenHash = hashControlToken(token);
    return token;
  };

  return {
    startJob,
    stopJob,
    getJob,
    listJobs,
    writeIngest,
    noteIngestConnected,
    noteIngestDisconnected,
    switchToStandby,
    restorePrimary,
    playlistNext,
    switchSource,
    controlJob,
    mintControlToken,
    verifyControlToken: (jobId, token) => {
      const job = jobs.get(jobId);
      if (!job?.controlTokenHash) return false;
      return verifyControlToken(token, job.controlTokenHash);
    },
  };
};
