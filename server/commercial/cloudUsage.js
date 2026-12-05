import { getUserByUid, listUsers, putUser } from "../store.js";
import { PLAN_TIERS } from "../../shared/planCatalog.js";

// Item 21: derived from shared/planCatalog.js (single source of truth)
// so a pricing change never leaves a second copy to drift. Kept
// exported: broadcastControl, broadcastRouter and router.js import them.
const limitsByPlan = (key) =>
  Object.freeze(
    Object.fromEntries(PLAN_TIERS.map((tier) => [tier.id, tier.limits[key]])),
  );

export const PLAN_CLOUD_HOURS = limitsByPlan("cloudHours");

export const PLAN_DESTINATION_LIMITS = limitsByPlan("destinations");

export const OVERAGE_RATES_CENTS_PER_HOUR = Object.freeze({
  upTo5: 199,
  upTo8: 299,
  upTo10: 349,
});

const nowIso = () => new Date().toISOString();
const roundHours = (value) => Math.round((Number(value) || 0) * 10000) / 10000;

export const cloudHoursForPlan = (plan) => PLAN_CLOUD_HOURS[String(plan || "free")] ?? 0;
export const destinationsForPlan = (plan) =>
  PLAN_DESTINATION_LIMITS[String(plan || "free")] ?? PLAN_DESTINATION_LIMITS.free;

export const overageRateCentsPerHour = (destinationCount) => {
  const count = Math.max(1, Number(destinationCount) || 1);
  if (count <= 5) return OVERAGE_RATES_CENTS_PER_HOUR.upTo5;
  if (count <= 8) return OVERAGE_RATES_CENTS_PER_HOUR.upTo8;
  return OVERAGE_RATES_CENTS_PER_HOUR.upTo10;
};

const getPeriodKey = (record) => {
  const periodEnd = String(record?.profile?.subscription?.currentPeriodEnd || "").trim();
  if (periodEnd) return `stripe:${periodEnd}`;
  const now = new Date();
  return `calendar:${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
};

const freshUsage = (periodKey) => ({
  periodKey,
  cloudHoursUsed: 0,
  includedHoursUsed: 0,
  overageHours: 0,
  overageAmountCents: 0,
  activeCloudSession: null,
  sessions: [],
  resetAt: nowIso(),
  // Relay usage (Assembly Bible Phase 4, item 16): metered per-session
  // bandwidth / encode / storage from server/relay.js, reported at
  // session destroy. Same billing period as the cloud-hours ledger.
  relaySessions: [],
  relayIngestBytes: 0,
  relayEgressBytes: 0,
  relayEncodeSeconds: 0,
  relayStandbySeconds: 0,
  relayRecordingBytes: 0,
  relaySessionsCount: 0,
  relayEstimatedCostUsd: 0,
});

const nonNegativeNumber = (value) => {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : 0;
};

const normalizeUsage = (record) => {
  const cloud = record?.profile?.usage?.cloud || {};
  const periodKey = getPeriodKey(record);
  if (cloud.periodKey && cloud.periodKey !== periodKey) {
    return freshUsage(periodKey);
  }

  return {
    periodKey,
    cloudHoursUsed: roundHours(cloud.cloudHoursUsed),
    includedHoursUsed: roundHours(cloud.includedHoursUsed),
    overageHours: roundHours(cloud.overageHours),
    overageAmountCents: Math.max(0, Math.round(Number(cloud.overageAmountCents) || 0)),
    activeCloudSession: cloud.activeCloudSession || null,
    sessions: Array.isArray(cloud.sessions) ? cloud.sessions.slice(-500) : [],
    resetAt: cloud.resetAt || nowIso(),
    relaySessions: Array.isArray(cloud.relaySessions) ? cloud.relaySessions.slice(-200) : [],
    relayIngestBytes: nonNegativeNumber(cloud.relayIngestBytes),
    relayEgressBytes: nonNegativeNumber(cloud.relayEgressBytes),
    relayEncodeSeconds: nonNegativeNumber(cloud.relayEncodeSeconds),
    relayStandbySeconds: nonNegativeNumber(cloud.relayStandbySeconds),
    relayRecordingBytes: nonNegativeNumber(cloud.relayRecordingBytes),
    relaySessionsCount: Math.max(0, Math.round(Number(cloud.relaySessionsCount) || 0)),
    relayEstimatedCostUsd: nonNegativeNumber(cloud.relayEstimatedCostUsd),
  };
};

const saveUsage = async (record, usage) => {
  const profile = {
    ...record.profile,
    usage: {
      ...(record.profile?.usage || {}),
      cloud: usage,
    },
  };
  await putUser({ ...record, profile });
  return usage;
};

export const getDurableCloudUsage = async (uid) => {
  const record = await getUserByUid(uid);
  if (!record) return null;
  const usage = normalizeUsage(record);
  const storedPeriodKey = record.profile?.usage?.cloud?.periodKey;
  if (storedPeriodKey !== usage.periodKey) await saveUsage(record, usage);
  return usage;
};

export const startDurableCloudSession = async ({
  uid,
  sessionId,
  destinationCount,
  quality,
  bitrateKbps,
  instanceProfile,
  storageGb,
  estimatedCostPerHour,
  source,
  worker,
  overagesEnabled = false,
  maxDurationSeconds = null,
}) => {
  const record = await getUserByUid(uid);
  if (!record) return null;
  const usage = normalizeUsage(record);
  if (usage.activeCloudSession) return { usage, alreadyActive: true };

  const activeCloudSession = {
    sessionId,
    startTime: nowIso(),
    destinationCount: Math.max(1, Number(destinationCount) || 1),
    quality,
    bitrateKbps: Number(bitrateKbps) || 0,
    instanceProfile,
    storageGb: Number(storageGb) || 0,
    estimatedCostPerHour: Number(estimatedCostPerHour) || 0,
    source: source || null,
    worker: worker || null,
    overagesEnabled: overagesEnabled === true,
    maxDurationSeconds:
      maxDurationSeconds == null ? null : Math.max(1, Math.floor(Number(maxDurationSeconds) || 1)),
  };

  const next = {
    ...usage,
    activeCloudSession,
    lastStreamDate: nowIso(),
  };
  await saveUsage(record, next);
  return { usage: next, activeCloudSession, alreadyActive: false };
};

export const endDurableCloudSession = async ({ uid, sessionId, endedAt = Date.now() }) => {
  const record = await getUserByUid(uid);
  if (!record) return { ended: false, reason: "user_not_found" };
  const usage = normalizeUsage(record);
  const active = usage.activeCloudSession;
  if (!active || active.sessionId !== sessionId) {
    return { ended: false, reason: "session_not_found", usage };
  }

  const startMs = new Date(active.startTime || endedAt).getTime();
  const minutesUsed = Math.max(1, Math.ceil((endedAt - startMs) / 60000));
  const sessionHours = minutesUsed / 60;
  const plan = String(record.profile?.subscription?.plan || "free");
  const includedLimit = cloudHoursForPlan(plan);
  const priorHours = Math.max(0, Number(usage.cloudHoursUsed) || 0);
  const includedRemaining = Math.max(0, includedLimit - priorHours);
  const includedSessionHours = Math.min(sessionHours, includedRemaining);
  const rawOverageHours = Math.max(0, sessionHours - includedSessionHours);
  const overagesEnabled = active.overagesEnabled === true;
  const overageSessionHours = overagesEnabled ? rawOverageHours : 0;
  const unbilledGraceHours = overagesEnabled ? 0 : rawOverageHours;
  const rate = overageRateCentsPerHour(active.destinationCount);
  const overageAmountCents = overagesEnabled
    ? Math.max(0, Math.ceil(overageSessionHours * rate))
    : 0;

  const session = {
    ...active,
    endTime: new Date(endedAt).toISOString(),
    minutesUsed,
    hoursUsed: roundHours(sessionHours),
    includedHours: roundHours(includedSessionHours),
    overageHours: roundHours(overageSessionHours),
    unbilledGraceHours: roundHours(unbilledGraceHours),
    overageRateCentsPerHour: rate,
    overageAmountCents,
    meteringStatus:
      overageAmountCents > 0 ? "pending" : unbilledGraceHours > 0 ? "capped_unbilled" : "included",
  };

  const next = {
    ...usage,
    cloudHoursUsed: roundHours(priorHours + sessionHours),
    includedHoursUsed: roundHours(
      Math.min(includedLimit, Number(usage.includedHoursUsed || 0) + includedSessionHours),
    ),
    overageHours: roundHours(Number(usage.overageHours || 0) + overageSessionHours),
    overageAmountCents: Math.max(
      0,
      Math.round(Number(usage.overageAmountCents || 0) + overageAmountCents),
    ),
    activeCloudSession: null,
    lastStreamDate: nowIso(),
    sessions: [...usage.sessions, session].slice(-500),
  };
  await saveUsage(record, next);

  return {
    ended: true,
    minutesUsed,
    sessionHours: roundHours(sessionHours),
    includedHours: roundHours(includedSessionHours),
    overageHours: roundHours(overageSessionHours),
    unbilledGraceHours: roundHours(unbilledGraceHours),
    overageAmountCents,
    overageRateCentsPerHour: rate,
    usage: next,
    session,
  };
};

// ── Relay usage (Assembly Bible Phase 4, item 16) ─────────────────────
// The broadcast relay meters real bytes/seconds per session and reports
// the finished record here at destroy time. This folds it into the same
// per-customer, per-period ledger as the cloud-hours sessions, so
// bandwidth, storage and processing expenses are visible per customer
// in one place. mergeRelaySession is pure (unit-testable); the store
// wrapper below is the only I/O.

const sanitizeRelaySession = (session) => {
  const estimatedCost = session?.estimatedCost;
  const estimatedCostUsd =
    nonNegativeNumber(estimatedCost?.totalUsd) || nonNegativeNumber(session?.estimatedCostUsd);
  return {
    sessionId: String(session?.sessionId || '').slice(0, 160),
    startedAt: String(session?.startedAt || ''),
    endedAt: String(session?.endedAt || ''),
    durationSeconds: Math.max(0, Math.round(Number(session?.durationSeconds) || 0)),
    ingestBytes: nonNegativeNumber(session?.ingestBytes),
    egressBytes: nonNegativeNumber(session?.egressBytes),
    encodeSeconds: nonNegativeNumber(session?.encodeSeconds),
    standbySeconds: nonNegativeNumber(session?.standbySeconds),
    recordingBytes: nonNegativeNumber(session?.recordingBytes),
    droppedChunks: Math.max(0, Math.round(Number(session?.droppedChunks) || 0)),
    destinationCount: Math.max(0, Math.round(Number(session?.destinationCount) || 0)),
    sharedEncode: session?.sharedEncode === true,
    encoder: typeof session?.encoder === 'string' ? session.encoder.slice(0, 40) : null,
    estimatedCostUsd: Math.round(estimatedCostUsd * 1000000) / 1000000,
    reapedReason:
      typeof session?.reapedReason === 'string' ? session.reapedReason.slice(0, 40) : null,
    recordedAt: nowIso(),
  };
};

export const mergeRelaySession = (usage, session) => {
  const next = {
    ...(usage || {}),
    relaySessions: Array.isArray(usage?.relaySessions) ? [...usage.relaySessions] : [],
    relayIngestBytes: nonNegativeNumber(usage?.relayIngestBytes),
    relayEgressBytes: nonNegativeNumber(usage?.relayEgressBytes),
    relayEncodeSeconds: nonNegativeNumber(usage?.relayEncodeSeconds),
    relayStandbySeconds: nonNegativeNumber(usage?.relayStandbySeconds),
    relayRecordingBytes: nonNegativeNumber(usage?.relayRecordingBytes),
    relaySessionsCount: Math.max(0, Math.round(Number(usage?.relaySessionsCount) || 0)),
    relayEstimatedCostUsd: nonNegativeNumber(usage?.relayEstimatedCostUsd),
  };
  const entry = sanitizeRelaySession(session);
  if (!entry.sessionId) return { usage: next, recorded: false };
  // Idempotent: a retried report for the same session must not
  // double-count. The relay sends each session once, but the network
  // may deliver the report twice.
  if (next.relaySessions.some((item) => item?.sessionId === entry.sessionId)) {
    return { usage: next, recorded: false, duplicate: true };
  }
  next.relaySessions = [...next.relaySessions, entry].slice(-200);
  next.relayIngestBytes += entry.ingestBytes;
  next.relayEgressBytes += entry.egressBytes;
  next.relayEncodeSeconds = Math.round((next.relayEncodeSeconds + entry.encodeSeconds) * 100) / 100;
  next.relayStandbySeconds = Math.round((next.relayStandbySeconds + entry.standbySeconds) * 100) / 100;
  next.relayRecordingBytes += entry.recordingBytes;
  next.relaySessionsCount += 1;
  next.relayEstimatedCostUsd =
    Math.round((next.relayEstimatedCostUsd + entry.estimatedCostUsd) * 1000000) / 1000000;
  return { usage: next, recorded: true, session: entry };
};

export const recordRelaySession = async ({ uid, session }) => {
  const record = await getUserByUid(uid);
  if (!record) return { recorded: false, reason: 'user_not_found' };
  const usage = normalizeUsage(record);
  const merged = mergeRelaySession(usage, session);
  if (!merged.recorded) return { recorded: false, duplicate: merged.duplicate === true, usage };
  await saveUsage(record, merged.usage);
  return { recorded: true, usage: merged.usage, session: merged.session };
};

// Find the owner of a durable active cloud session by its session id. Used
// by the Cloud Run worker status callback
// (server/commercial/cloudJobCallback.js) to authenticate and apply a
// worker status without a user session.
export const findUserByActiveCloudSession = async (sessionId) => {
  if (!sessionId) return null;
  const users = await listUsers();
  for (const user of users || []) {
    const usage = normalizeUsage(user);
    const active = usage?.activeCloudSession;
    if (active && active.sessionId === sessionId) {
      return { uid: user.uid, record: user, usage };
    }
  }
  return null;
};

// Update the worker record on a durable active cloud session (state and
// end time). Used by the worker callback to reflect a running/finished
// job between reconciliations.
export const updateActiveCloudSessionWorker = async ({ uid, sessionId, state, endedAt }) => {
  const record = await getUserByUid(uid);
  if (!record) return null;
  const usage = normalizeUsage(record);
  const active = usage.activeCloudSession;
  if (!active || active.sessionId !== sessionId) return null;
  const next = {
    ...usage,
    activeCloudSession: {
      ...active,
      worker: {
        ...(active.worker || {}),
        state,
        ...(endedAt ? { endedAt } : {}),
      },
    },
  };
  await saveUsage(record, next);
  return next;
};

export const resetDurableCloudUsage = async (uid) => {
  const record = await getUserByUid(uid);
  if (!record) return null;
  const next = freshUsage(getPeriodKey(record));
  await saveUsage(record, next);
  return next;
};
