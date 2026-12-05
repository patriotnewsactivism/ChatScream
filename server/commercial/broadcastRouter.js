/**
 * Broadcast API (Assembly Bible Phase 4, item 15).
 *
 * Mounted at /api/broadcast-v1 (authenticated). The three broadcast modes:
 *
 * - local: the phone creates the program feed; the relay distributes it to
 *   the selected platforms. POST /projects/:id/start with mode local
 *   validates the project and returns the relay connect info — the client
 *   then creates the relay session itself (existing flow, see
 *   services/destinationRouter.ts and POST /api/broadcast/sessions on the
 *   relay). No server session is created here.
 * - cloud: cameras and media feed a worker-hosted compositor on Hermes;
 *   the phone becomes a remote directing interface (director room bound to
 *   the cloud session id; cloud commands are forwarded to the worker by
 *   server/commercial/directorCloudBridge.js).
 * - automated: a schedule's playlist runs on the worker with no phone or
 *   computer connected. POST /schedules creates it; the server-side
 *   scheduler (server/commercial/broadcastScheduler.js) fires it.
 *
 * Cloud start/stop share one path with the scheduler:
 * server/commercial/broadcastControl.js.
 */
import express from "express";
import { createBroadcastProjectStore } from "./broadcastProjects.js";
import { startCloudBroadcast, stopCloudBroadcast } from "./broadcastControl.js";
import { bindDirectorRoom, unbindDirectorRoom } from "./directorCloudBridge.js";
import {
  controlCloudWorkerJob,
  getCloudWorkerHealth,
  isCloudWorkerConfigured,
} from "./cloudProvider.js";
import { validateRtmpDestination } from "./mediaSources.js";
import { getDurableCloudUsage, cloudHoursForPlan } from "./cloudUsage.js";

const router = express.Router();

const store = createBroadcastProjectStore();

const clamp = (value, min, max, fallback = min) => {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, number));
};

const normalizeQuality = (value) =>
  String(value || "").toLowerCase() === "1080p" ? "1080p" : "720p";

const defaultBitrate = (quality) => (quality === "1080p" ? 6000 : 4000);

/** Destinations supplied at start time (stream keys are never stored on projects). */
const sanitizeStartDestinations = (value, maxDestinations) => {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item) => item && typeof item === "object" && item.enabled !== false)
    .slice(0, maxDestinations)
    .map((item) => {
      const ingestUrl = validateRtmpDestination(item.ingestUrl || item.rtmpUrl || item.url || "");
      const streamKey = String(item.streamKey || "").trim().slice(0, 1024);
      if (!streamKey) throw new Error("Each destination requires a stream key.");
      return {
        id: String(item.id || "").slice(0, 120),
        platform: String(item.platform || item.type || "custom").slice(0, 40),
        ingestUrl,
        streamKey,
        enabled: true,
      };
    });
};

const destinationLimitForPlan = (plan) =>
  ({ free: 2, pro: 3, expert: 5, enterprise: 8, business: 10 })[String(plan || "free")] ?? 2;

const readBody = (req) => (req.body && typeof req.body === "object" ? req.body : {});

router.get("/modes", async (req, res, next) => {
  try {
    const userId = req.auth.profile.uid;
    const plan = String(req.auth.profile.subscription?.plan || "free");
    const usage = (await getDurableCloudUsage(userId)) || {};
    const hoursTotal = cloudHoursForPlan(plan);
    const hoursRemaining = Math.max(0, hoursTotal - Math.max(0, Number(usage.cloudHoursUsed) || 0));
    const workerConfigured = isCloudWorkerConfigured();
    const cloudAvailable = workerConfigured && hoursTotal > 0 && hoursRemaining > 0;
    res.json({
      modes: [
        {
          id: "local",
          name: "Local production",
          description:
            "The phone creates the program feed; the relay distributes it to the selected platforms.",
          available: true,
          requires: ["phone-connected"],
        },
        {
          id: "cloud",
          name: "Cloud production",
          description:
            "Cameras and media feed a Hermes-hosted compositor; the phone becomes a remote directing interface.",
          available: cloudAvailable,
          requires: ["worker-configured", "paid-plan", "cloud-hours"],
          workerConfigured,
          hoursRemaining,
        },
        {
          id: "automated",
          name: "Automated broadcasting",
          description:
            "Scheduled videos and playlists run on the worker with no phone or computer connected.",
          available: cloudAvailable,
          requires: ["worker-configured", "paid-plan", "cloud-hours", "playlist", "schedule"],
          workerConfigured,
          hoursRemaining,
        },
      ],
    });
  } catch (error) {
    next(error);
  }
});

router.get("/worker-health", async (_req, res) => {
  res.json(await getCloudWorkerHealth());
});

// ── Projects (durable state) ─────────────────────────────────────────────

router.get("/projects", (req, res) => {
  res.json({ projects: store.listProjects(req.auth.profile.uid) });
});

router.post("/projects", (req, res) => {
  try {
    const project = store.createProject(req.auth.profile.uid, readBody(req));
    res.status(201).json({ project });
  } catch (error) {
    res.status(400).json({ message: error.message });
  }
});

router.get("/projects/:id", (req, res) => {
  const project = store.getProject(req.auth.profile.uid, req.params.id);
  if (!project) {
    res.status(404).json({ message: "Project not found." });
    return;
  }
  res.json({ project });
});

router.patch("/projects/:id", (req, res) => {
  try {
    const project = store.updateProject(req.auth.profile.uid, req.params.id, readBody(req));
    if (!project) {
      res.status(404).json({ message: "Project not found." });
      return;
    }
    res.json({ project });
  } catch (error) {
    res.status(400).json({ message: error.message });
  }
});

router.delete("/projects/:id", (req, res) => {
  const deleted = store.deleteProject(req.auth.profile.uid, req.params.id);
  if (!deleted) {
    res.status(404).json({ message: "Project not found." });
    return;
  }
  res.json({ success: true });
});

// ── Start a broadcast from a project ─────────────────────────────────────

router.post("/projects/:id/start", async (req, res, next) => {
  try {
    const userId = req.auth.profile.uid;
    const plan = String(req.auth.profile.subscription?.plan || "free");
    const project = store.getProject(userId, req.params.id);
    if (!project) {
      res.status(404).json({ message: "Project not found." });
      return;
    }
    const body = readBody(req);
    const mode = String(body.mode || project.mode || "cloud");
    if (!["local", "cloud", "automated"].includes(mode)) {
      res.status(400).json({ message: `Unknown broadcast mode: ${mode}` });
      return;
    }

    if (mode === "local") {
      const destinationLimit = destinationLimitForPlan(plan);
      let destinations;
      try {
        destinations = sanitizeStartDestinations(body.destinations || project.destinations, destinationLimit);
      } catch (error) {
        res.status(400).json({ message: error.message });
        return;
      }
      if (destinations.length === 0) {
        res.status(400).json({ message: "At least one destination is required for local production." });
        return;
      }
      // No server session is created for local mode: the phone creates the
      // program feed on the relay (POST /api/broadcast/sessions) and the
      // relay distributes it. Return the validated plan + connect info.
      res.json({
        mode: "local",
        projectId: project.id,
        relayBaseUrl: String(process.env.RELAY_BASE_URL || process.env.VITE_RELAY_BASE_URL || ""),
        sessionEndpoint: "/api/broadcast/sessions",
        destinations: destinations.map((d) => ({ id: d.id, platform: d.platform, ingestUrl: d.ingestUrl })),
        message: "Create a relay session from the phone; the relay distributes the program feed.",
      });
      return;
    }

    if (mode === "automated") {
      try {
        const schedule = store.createSchedule(userId, {
          projectId: project.id,
          title: body.title || project.name,
          startAt: body.startAt || new Date().toISOString(),
          durationMinutes: body.durationMinutes || 60,
          destinations: body.destinations,
          playlist: body.playlist || project.playlist,
          quality: body.quality || "720p",
        });
        res.status(201).json({ mode: "automated", schedule });
      } catch (error) {
        res.status(400).json({ message: error.message });
      }
      return;
    }

    // Cloud production.
    const destinationLimit = destinationLimitForPlan(plan);
    let destinations;
    try {
      destinations = sanitizeStartDestinations(body.destinations || [], destinationLimit);
    } catch (error) {
      res.status(400).json({ message: error.message });
      return;
    }
    if (destinations.length === 0) {
      res.status(400).json({
        message: "Cloud production needs destinations with stream keys supplied at start time.",
      });
      return;
    }
    const quality = normalizeQuality(body.quality || "720p");
    const bitrateKbps = clamp(body.bitrateKbps, 1000, 12000, defaultBitrate(quality));
    const source =
      Array.isArray(project.playlist) && project.playlist.length > 0
        ? { type: "playlist", items: project.playlist }
        : { provider: "browser-ingest", supported: true, playableUrl: null };
    const started = await startCloudBroadcast({
      uid: userId,
      plan,
      source,
      destinations,
      quality,
      bitrateKbps,
      maxDurationSeconds:
        body.maxDurationSeconds == null ? null : Math.max(60, Math.floor(Number(body.maxDurationSeconds) || 60)),
      recording: { enabled: body.recording !== false },
    });
    // The director room for this session is the session id itself: the
    // phone joins /ws/director/:sessionId and its cloud commands are
    // forwarded to the worker.
    bindDirectorRoom(started.sessionId, {
      sessionId: started.sessionId,
      jobId: started.jobId,
      userId,
    });
    res.status(201).json({
      mode: "cloud",
      projectId: project.id,
      sessionId: started.sessionId,
      jobId: started.jobId,
      worker: started.worker,
      ingestUrl: started.worker?.ingestUrl || null,
      ingestTicket: started.worker?.ingestTicket || null,
      directorRoomId: started.sessionId,
      activeSession: started.activeSession,
      maxDurationSeconds: started.maxDurationSeconds,
      message: "Cloud broadcast is starting. Direct it from the phone via the director room.",
    });
  } catch (error) {
    next(error);
  }
});

// ── Cloud session control / stop ─────────────────────────────────────────

router.post("/sessions/:sessionId/control", async (req, res, next) => {
  try {
    const userId = req.auth.profile.uid;
    const usage = (await getDurableCloudUsage(userId)) || {};
    const active = usage.activeCloudSession;
    if (!active || active.sessionId !== req.params.sessionId) {
      res.status(404).json({ message: "No matching active cloud session." });
      return;
    }
    const command = readBody(req).command || readBody(req);
    if (!command || !["standby", "playlist-next", "switch-source"].includes(String(command.type))) {
      res.status(400).json({ message: "Unsupported control command." });
      return;
    }
    if (command.type === "standby" && typeof command.active !== "boolean") {
      res.status(400).json({ message: "standby requires an active boolean." });
      return;
    }
    if (command.type === "switch-source" && !command.source) {
      res.status(400).json({ message: "switch-source requires a source." });
      return;
    }
    const jobId = active.worker?.jobId || active.worker?.workerId;
    const result = await controlCloudWorkerJob({ jobId, command });
    res.json({ success: true, ...result });
  } catch (error) {
    next(error);
  }
});

router.post("/sessions/:sessionId/stop", async (req, res, next) => {
  try {
    const result = await stopCloudBroadcast({ uid: req.auth.profile.uid, sessionId: req.params.sessionId });
    if (!result.ended) {
      res.status(400).json({ success: false, message: "No matching active cloud session." });
      return;
    }
    unbindDirectorRoom(req.params.sessionId);
    res.json({ success: true, ...result, message: "Cloud broadcast ended." });
  } catch (error) {
    next(error);
  }
});

// ── Automated schedules ──────────────────────────────────────────────────

router.get("/schedules", (req, res) => {
  const status = typeof req.query?.status === "string" ? req.query.status : undefined;
  res.json({ schedules: store.listSchedules(req.auth.profile.uid, status) });
});

router.post("/schedules", (req, res) => {
  try {
    const schedule = store.createSchedule(req.auth.profile.uid, readBody(req));
    res.status(201).json({ schedule });
  } catch (error) {
    res.status(400).json({ message: error.message });
  }
});

router.delete("/schedules/:id", (req, res) => {
  const schedule = store.cancelSchedule(req.auth.profile.uid, req.params.id);
  if (!schedule) {
    res.status(404).json({ message: "Schedule not found." });
    return;
  }
  res.json({ schedule });
});

export default router;
export { store as broadcastStore };
