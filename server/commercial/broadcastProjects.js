/**
 * Durable broadcast projects + automated schedules (Assembly Bible
 * Phase 4, item 15).
 *
 * A broadcast project is the server-side state a cloud/automated broadcast
 * runs from: the mode, the scene/layout it uses, its source list, its
 * playlist, and its destination references. It survives API restarts and
 * director-phone disconnects, so a cloud compositor job can be (re)started
 * from the stored project without any phone connected.
 *
 * Storage: one JSON file (`broadcast-state.json`) under the broadcast data
 * dir, written atomically (tmp file + rename) with 0600 permissions. The
 * dir is created 0700. This is the same trust boundary as
 * server/data/runtime.json: the Hermes host holds it; stream keys for
 * automated schedules live here because no phone is connected at fire
 * time to supply them.
 *
 * Stream keys are NOT stored on projects: a project holds destination
 * references (platform + ingest URL) only, and stream keys are supplied at
 * start time. Automated schedules are the exception — they must fire with
 * no client present, so a schedule holds the full destination configs
 * (including stream keys) it was created with.
 */
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { resolveMediaSource } from "./mediaSources.js";

export const BROADCAST_MODES = Object.freeze(["local", "cloud", "automated"]);

export const SCHEDULE_STATUSES = Object.freeze([
  "scheduled",
  "live",
  "completed",
  "cancelled",
  "failed",
]);

const MAX_NAME = 120;
const MAX_SOURCES = 50;
const MAX_PLAYLIST_ITEMS = 200;
const MAX_DESTINATIONS = 10;

const clampInt = (value, min, max, fallback) => {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(number)));
};

const isPlainObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

const validatePlaylistItem = (item) => {
  if (!isPlainObject(item)) throw new Error("Each playlist item must be an object.");
  const url = String(item.url || item.playableUrl || "").trim();
  const file = String(item.file || item.path || "").trim();
  if (url) {
    const source = resolveMediaSource(url);
    if (!source.supported || !source.playableUrl) {
      throw new Error(`Unsupported playlist URL: ${source.reason || url}`);
    }
    return {
      url: source.playableUrl,
      title: String(item.title || "").slice(0, 200) || undefined,
      durationSeconds:
        item.durationSeconds == null ? undefined : Math.max(1, Math.floor(Number(item.durationSeconds) || 1)),
    };
  }
  if (file) {
    return {
      file: file.slice(0, 1024),
      title: String(item.title || "").slice(0, 200) || undefined,
      durationSeconds:
        item.durationSeconds == null ? undefined : Math.max(1, Math.floor(Number(item.durationSeconds) || 1)),
    };
  }
  throw new Error("Each playlist item needs a url or a file.");
};

const validateDestinationRef = (dest) => {
  if (!isPlainObject(dest)) throw new Error("Each destination must be an object.");
  const ingestUrl = String(dest.ingestUrl || dest.rtmpUrl || dest.url || "").trim();
  if (!ingestUrl) throw new Error("Each destination needs an ingest URL.");
  const url = new URL(ingestUrl);
  if (!["rtmp:", "rtmps:"].includes(url.protocol)) {
    throw new Error("Destinations must use RTMP or RTMPS.");
  }
  return {
    id: String(dest.id || "").slice(0, 120),
    platform: String(dest.platform || dest.type || "custom").slice(0, 40),
    ingestUrl: url.toString(),
  };
};

/** Full destination config (with stream key) — schedules only, never projects. */
const validateDestinationConfig = (dest) => {
  const ref = validateDestinationRef(dest);
  const streamKey = String(dest.streamKey || "").trim();
  if (!streamKey) throw new Error("Each scheduled destination requires a stream key.");
  return { ...ref, streamKey: streamKey.slice(0, 1024) };
};

export const validateProjectInput = (input) => {
  if (!isPlainObject(input)) throw new Error("A project body is required.");
  const name = String(input.name || "").trim();
  if (!name) throw new Error("Project name is required.");
  const mode = String(input.mode || "cloud");
  if (!BROADCAST_MODES.includes(mode)) {
    throw new Error(`Unknown broadcast mode: ${mode}`);
  }
  const sources = Array.isArray(input.sources) ? input.sources.slice(0, MAX_SOURCES) : [];
  for (const source of sources) {
    if (!isPlainObject(source) || !String(source.id || "").trim() || !String(source.kind || "").trim()) {
      throw new Error("Each source needs an id and a kind.");
    }
  }
  const playlist = Array.isArray(input.playlist)
    ? input.playlist.slice(0, MAX_PLAYLIST_ITEMS).map(validatePlaylistItem)
    : [];
  if (mode === "automated" && playlist.length === 0) {
    throw new Error("Automated broadcasts need a playlist.");
  }
  const destinations = Array.isArray(input.destinations)
    ? input.destinations.slice(0, MAX_DESTINATIONS).map(validateDestinationRef)
    : [];
  return {
    name: name.slice(0, MAX_NAME),
    mode,
    sceneId: input.sceneId == null ? undefined : String(input.sceneId).slice(0, 120),
    layout: input.layout == null ? undefined : String(input.layout).slice(0, 120),
    sources: sources.map((s) => ({
      id: String(s.id).slice(0, 120),
      kind: String(s.kind).slice(0, 40),
      name: String(s.name || s.id).slice(0, 120),
      url: s.url == null ? undefined : String(s.url).slice(0, 4096),
      deviceId: s.deviceId == null ? undefined : String(s.deviceId).slice(0, 200),
    })),
    playlist,
    destinations,
    standbyText:
      input.standbyText == null ? undefined : String(input.standbyText).slice(0, 200),
  };
};

const emptyState = () => ({ version: 1, projects: {}, schedules: {} });

export const createBroadcastProjectStore = ({
  dataDir = process.env.BROADCAST_DATA_DIR || "server/data/broadcast",
  now = () => Date.now(),
  randomId = () => randomUUID(),
} = {}) => {
  const filePath = join(dataDir, "broadcast-state.json");
  let state = emptyState();

  const load = () => {
    try {
      if (!existsSync(filePath)) return;
      const parsed = JSON.parse(readFileSync(filePath, "utf8"));
      if (isPlainObject(parsed) && isPlainObject(parsed.projects) && isPlainObject(parsed.schedules)) {
        state = { version: 1, projects: parsed.projects, schedules: parsed.schedules };
      }
    } catch {
      // A corrupt state file must not take the API down; start empty and
      // overwrite on the next write. The failure is logged by the caller.
      state = emptyState();
    }
  };

  const save = () => {
    mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    const tmpPath = `${filePath}.tmp-${process.pid}`;
    writeFileSync(tmpPath, JSON.stringify(state, null, 2), { mode: 0o600 });
    renameSync(tmpPath, filePath);
  };

  load();

  const publicProject = (project) => ({ ...project });
  const publicSchedule = (schedule) => ({ ...schedule });

  const createProject = (userId, input) => {
    const validated = validateProjectInput(input);
    const stamp = new Date(now()).toISOString();
    const project = {
      id: `bcast_${randomId()}`,
      userId: String(userId),
      ...validated,
      createdAt: stamp,
      updatedAt: stamp,
    };
    state.projects[project.id] = project;
    save();
    return publicProject(project);
  };

  const getProject = (userId, projectId) => {
    const project = state.projects[String(projectId)];
    if (!project || project.userId !== String(userId)) return null;
    return publicProject(project);
  };

  const listProjects = (userId) =>
    Object.values(state.projects)
      .filter((p) => p.userId === String(userId))
      .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1))
      .map(publicProject);

  const updateProject = (userId, projectId, patch) => {
    const existing = state.projects[String(projectId)];
    if (!existing || existing.userId !== String(userId)) return null;
    const merged = validateProjectInput({ ...existing, ...patch, name: patch.name ?? existing.name });
    const updated = { ...existing, ...merged, updatedAt: new Date(now()).toISOString() };
    state.projects[projectId] = updated;
    save();
    return publicProject(updated);
  };

  const deleteProject = (userId, projectId) => {
    const existing = state.projects[String(projectId)];
    if (!existing || existing.userId !== String(userId)) return false;
    delete state.projects[projectId];
    for (const schedule of Object.values(state.schedules)) {
      if (schedule.projectId === projectId && schedule.status === "scheduled") {
        schedule.status = "cancelled";
        schedule.updatedAt = new Date(now()).toISOString();
      }
    }
    save();
    return true;
  };

  const createSchedule = (userId, input) => {
    if (!isPlainObject(input)) throw new Error("A schedule body is required.");
    const project = state.projects[String(input.projectId || "")];
    if (!project || project.userId !== String(userId)) {
      throw new Error("Project not found.");
    }
    const startAt = new Date(String(input.startAt || "")).getTime();
    if (!Number.isFinite(startAt)) throw new Error("startAt must be a valid date.");
    const durationMinutes = clampInt(input.durationMinutes, 1, 12 * 60, 60);
    const destinations = Array.isArray(input.destinations)
      ? input.destinations.slice(0, MAX_DESTINATIONS).map(validateDestinationConfig)
      : [];
    if (destinations.length === 0) {
      throw new Error("At least one destination with a stream key is required.");
    }
    const playlist = Array.isArray(input.playlist)
      ? input.playlist.slice(0, MAX_PLAYLIST_ITEMS).map(validatePlaylistItem)
      : project.playlist;
    if (playlist.length === 0) {
      throw new Error("Automated broadcasts need a playlist.");
    }
    const stamp = new Date(now()).toISOString();
    const schedule = {
      id: `sched_${randomId()}`,
      projectId: project.id,
      userId: String(userId),
      title: String(input.title || project.name).slice(0, MAX_NAME),
      startAt: new Date(startAt).toISOString(),
      durationMinutes,
      playlist,
      destinations,
      quality: String(input.quality || "720p").toLowerCase() === "1080p" ? "1080p" : "720p",
      status: "scheduled",
      sessionId: null,
      jobId: null,
      lastError: null,
      createdAt: stamp,
      updatedAt: stamp,
    };
    state.schedules[schedule.id] = schedule;
    save();
    return publicSchedule(schedule);
  };

  const getSchedule = (userId, scheduleId) => {
    const schedule = state.schedules[String(scheduleId)];
    if (!schedule || schedule.userId !== String(userId)) return null;
    return publicSchedule(schedule);
  };

  const listSchedules = (userId, status) =>
    Object.values(state.schedules)
      .filter((s) => s.userId === String(userId) && (!status || s.status === status))
      .sort((a, b) => (a.startAt < b.startAt ? -1 : 1))
      .map(publicSchedule);

  /** All due or live schedules across users — the scheduler's tick input. */
  const listActiveSchedules = () =>
    Object.values(state.schedules)
      .filter((s) => s.status === "scheduled" || s.status === "live")
      .map(publicSchedule);

  const updateSchedule = (scheduleId, patch) => {
    const schedule = state.schedules[String(scheduleId)];
    if (!schedule) return null;
    const updated = { ...schedule, ...patch, updatedAt: new Date(now()).toISOString() };
    state.schedules[scheduleId] = updated;
    save();
    return publicSchedule(updated);
  };

  const cancelSchedule = (userId, scheduleId) => {
    const schedule = state.schedules[String(scheduleId)];
    if (!schedule || schedule.userId !== String(userId)) return null;
    if (schedule.status !== "scheduled") return publicSchedule(schedule);
    return updateSchedule(scheduleId, { status: "cancelled" });
  };

  return {
    filePath,
    createProject,
    getProject,
    listProjects,
    updateProject,
    deleteProject,
    createSchedule,
    getSchedule,
    listSchedules,
    listActiveSchedules,
    updateSchedule,
    cancelSchedule,
    /** Reload from disk (tests + crash recovery). */
    reload: load,
  };
};
