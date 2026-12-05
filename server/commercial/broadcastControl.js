/**
 * Broadcast control (Assembly Bible Phase 4, item 15).
 *
 * The one server-side path that starts and stops cloud worker jobs from a
 * stored project or schedule: cloud production (phone as remote director)
 * and automated broadcasting (no phone or computer connected) both go
 * through here. Local production does not — the phone creates the program
 * feed on the relay directly (server/relay.js).
 *
 * Plan-hour enforcement mirrors POST /api/cloud-v2/sessions/start: a paid
 * plan is required, and the durable usage record (server/commercial/
 * cloudUsage.js) is the source of truth. The client-side StreamScheduler
 * (services/streamScheduler.ts) only fires callbacks in an open browser
 * tab, which cannot run a broadcast on its own — this module is the
 * server-side half of automated broadcasting.
 */
import { randomUUID } from "node:crypto";
import { startCloudWorkerJob, stopCloudWorkerJob, isCloudWorkerConfigured } from "./cloudProvider.js";
import {
  cloudHoursForPlan,
  endDurableCloudSession,
  getDurableCloudUsage,
  startDurableCloudSession,
} from "./cloudUsage.js";
import { getUserByUid } from "../store.js";

const MAX_JOB_SECONDS = 12 * 60 * 60;

const overagesEnabledForUser = async (uid) => {
  const record = await getUserByUid(uid);
  return record?.profile?.settings?.cloudOveragesEnabled === true;
};

/**
 * Start a cloud worker job and record the durable session. Throws when
 * the worker is unconfigured, the plan has no cloud hours left, another
 * session is active, or the worker rejects the job.
 */
export const startCloudBroadcast = async ({
  uid,
  plan = "free",
  source,
  destinations,
  quality = "720p",
  bitrateKbps,
  maxDurationSeconds = null,
  recording = { enabled: true },
}) => {
  const includedHours = cloudHoursForPlan(plan);
  if (includedHours <= 0) {
    throw new Error("Cloud broadcasts require a paid plan.");
  }
  const usage = (await getDurableCloudUsage(uid)) || {};
  if (usage.activeCloudSession) {
    throw new Error("A cloud streaming session is already active.");
  }
  const hoursUsed = Math.max(0, Number(usage.cloudHoursUsed) || 0);
  const hoursRemaining = Math.max(0, includedHours - hoursUsed);
  const overagesEnabled = await overagesEnabledForUser(uid);
  if (hoursRemaining <= 0 && !overagesEnabled) {
    throw new Error("Included cloud hours are exhausted.");
  }
  if (!isCloudWorkerConfigured()) {
    throw new Error("Cloud worker capacity is not provisioned yet.");
  }
  if (!Array.isArray(destinations) || destinations.length === 0) {
    throw new Error("At least one destination is required.");
  }

  const normalizedQuality = String(quality).toLowerCase() === "1080p" ? "1080p" : "720p";
  const normalizedBitrate =
    Number(bitrateKbps) > 0 ? Math.min(12000, Math.max(1000, Math.floor(bitrateKbps))) : normalizedQuality === "1080p" ? 6000 : 4000;
  const cappedMaxDuration =
    maxDurationSeconds == null
      ? Math.max(60, Math.floor(hoursRemaining * 60 * 60))
      : Math.min(MAX_JOB_SECONDS, Math.max(60, Math.floor(Number(maxDurationSeconds) || 60)));

  const sessionId = `cloud_${randomUUID()}`;
  const worker = await startCloudWorkerJob({
    sessionId,
    userId: uid,
    source,
    destinations,
    quality: normalizedQuality,
    bitrateKbps: normalizedBitrate,
    maxDurationSeconds: cappedMaxDuration,
    recording,
  });

  const persistedWorker = {
    provider: worker.provider,
    workerId: worker.workerId,
    jobId: worker.jobId,
    state: worker.state,
    startedAt: worker.startedAt,
    ...(worker.executionId ? { executionId: worker.executionId } : {}),
    ...(worker.callbackTokenHash ? { callbackTokenHash: worker.callbackTokenHash } : {}),
  };
  const stored = await startDurableCloudSession({
    uid,
    sessionId,
    destinationCount: destinations.length,
    quality: normalizedQuality,
    bitrateKbps: normalizedBitrate,
    instanceProfile: worker.provider,
    storageGb: 0,
    estimatedCostPerHour: 0,
    source:
      source?.type === "playlist"
        ? { provider: "playlist", itemCount: source.items?.length || 0 }
        : source?.provider === "browser-ingest"
          ? { provider: "browser-ingest" }
          : { provider: source?.provider || "url" },
    worker: persistedWorker,
    overagesEnabled,
    maxDurationSeconds: cappedMaxDuration,
  });
  return {
    sessionId,
    jobId: worker.jobId,
    worker,
    activeSession: stored?.activeCloudSession || null,
    maxDurationSeconds: cappedMaxDuration,
  };
};

/** Stop a running cloud broadcast and record its usage. */
export const stopCloudBroadcast = async ({ uid, sessionId }) => {
  const usage = (await getDurableCloudUsage(uid)) || {};
  const active = usage.activeCloudSession;
  if (!active || active.sessionId !== sessionId) {
    return { ended: false, reason: "session_not_found" };
  }
  let workerStop = null;
  const jobId = active.worker?.jobId || active.worker?.workerId;
  if (jobId && isCloudWorkerConfigured()) {
    try {
      workerStop = await stopCloudWorkerJob({
        jobId,
        sessionId,
        executionId: active.worker?.executionId,
      });
    } catch (error) {
      workerStop = { stopped: false, error: error?.message || "Worker stop request failed." };
    }
  }
  const result = await endDurableCloudSession({ uid, sessionId });
  return { ...result, workerStop };
};

/** Start the worker job for one due automated schedule (playlist source). */
export const startAutomatedBroadcast = async ({ uid, schedule, plan = null }) => {
  if (!schedule) throw new Error("A schedule is required.");
  const resolvedPlan =
    plan || (await getUserByUid(uid))?.profile?.subscription?.plan || "free";
  return startCloudBroadcast({
    uid,
    plan: resolvedPlan,
    source: { type: "playlist", items: schedule.playlist },
    destinations: schedule.destinations,
    quality: schedule.quality || "720p",
    maxDurationSeconds: Math.max(60, Math.floor(Number(schedule.durationMinutes || 60) * 60)),
    recording: { enabled: true },
  });
};

/** Stop a running automated broadcast. */
export const stopAutomatedBroadcast = async ({ uid, sessionId }) =>
  stopCloudBroadcast({ uid, sessionId });
