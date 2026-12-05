/**
 * recordingPolicy — single source of truth for cloud-recording storage
 * quotas and retention (Assembly Bible Phase 3, item 13).
 *
 * Both the Vercel API shim (api/recordings.js) and the server-side DVR
 * tooling import this module, so the numbers enforced at registration
 * time and the numbers used by retention pruning can never drift apart.
 *
 * Env overrides:
 *   CLOUD_RECORDING_QUOTAS_GB       JSON, e.g. {"pro":50}
 *   CLOUD_RECORDING_RETENTION_DAYS  JSON, e.g. {"free":14}
 */

const DEFAULT_QUOTAS_GB = {
  free: 1,
  pro: 25,
  expert: 100,
  enterprise: 250,
  business: 500,
};

const DEFAULT_RETENTION_DAYS = {
  free: 30,
  pro: 90,
  expert: 180,
  enterprise: 365,
  business: 365,
};

const parseEnvMap = (name) => {
  try {
    const parsed = JSON.parse(process.env[name] || '{}');
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out = {};
    for (const [key, value] of Object.entries(parsed)) {
      const num = Number(value);
      if (Number.isFinite(num) && num >= 0) out[String(key)] = num;
    }
    return out;
  } catch {
    return {};
  }
};

export const QUOTA_GB_BY_PLAN = {
  ...DEFAULT_QUOTAS_GB,
  ...parseEnvMap('CLOUD_RECORDING_QUOTAS_GB'),
};

export const RETENTION_DAYS_BY_PLAN = {
  ...DEFAULT_RETENTION_DAYS,
  ...parseEnvMap('CLOUD_RECORDING_RETENTION_DAYS'),
};

/** Storage quota in bytes for a plan. Unknown plans get 0 (no cloud recording). */
export const quotaBytesForPlan = (plan) => {
  const gb = Number(QUOTA_GB_BY_PLAN[String(plan || 'free')] ?? 0);
  return Math.max(0, gb) * 1024 * 1024 * 1024;
};

/** How many days a recording is kept before automatic retention deletes it. */
export const retentionDaysForPlan = (plan) => {
  const days = Number(RETENTION_DAYS_BY_PLAN[String(plan || 'free')] ?? DEFAULT_RETENTION_DAYS.free);
  return Math.max(1, Math.floor(days));
};

/** ISO timestamp at which a recording created at `createdAt` expires. */
export const recordingExpiresAt = (createdAt, plan) => {
  const created = new Date(createdAt);
  if (Number.isNaN(created.getTime())) return null;
  return new Date(
    created.getTime() + retentionDaysForPlan(plan) * 24 * 60 * 60 * 1000,
  ).toISOString();
};

export const isRecordingExpired = (recording, plan, now = new Date()) => {
  const expiresAt = recordingExpiresAt(recording?.createdAt, plan);
  if (!expiresAt) return false;
  return new Date(expiresAt).getTime() <= new Date(now).getTime();
};

/**
 * Split a recording list into kept vs expired under the plan's retention
 * policy. Pure: the caller decides what to do with `removed` (delete the
 * record, and hand the storage keys to a storage cleanup pass).
 */
export const pruneExpiredRecordings = (recordings, plan, now = new Date()) => {
  const list = Array.isArray(recordings) ? recordings : [];
  const kept = [];
  const removed = [];
  for (const item of list) {
    if (item && typeof item === 'object' && isRecordingExpired(item, plan, now)) {
      removed.push(item);
    } else if (item && typeof item === 'object') {
      kept.push(item);
    }
  }
  return { kept, removed };
};

/** Quota/usage summary for a plan, shared by the recordings API. */
export const storageSummary = (recordings, plan) => {
  const list = Array.isArray(recordings) ? recordings : [];
  const quotaBytes = quotaBytesForPlan(plan);
  const usedBytes = list.reduce((sum, item) => sum + Math.max(0, Number(item?.sizeBytes) || 0), 0);
  return {
    plan: String(plan || 'free'),
    quotaBytes,
    usedBytes,
    remainingBytes: Math.max(0, quotaBytes - usedBytes),
    cloudRecordingAllowed: quotaBytes > usedBytes,
    retentionDays: retentionDaysForPlan(plan),
  };
};
