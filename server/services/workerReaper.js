/**
 * workerReaper — automatically terminate abandoned relay workers
 * (ChatScream Assembly Bible, Phase 4 item 16: cloud cost optimization).
 *
 * A relay session is a set of live FFmpeg encodes burning CPU and
 * egress. The normal lifecycle destroys a session when the director
 * stops it or when the reconnect grace period expires after a drop.
 * These are the holes that lifecycle leaves, and what this policy
 * closes:
 *
 * 1. Created but never attached. POST /api/broadcast/sessions mints a
 *    session; if the director's socket never arrives, nothing ever
 *    destroyed it — the session record (and, once destinations were
 *    attached, its encodes) leaked until the relay restarted.
 * 2. Attached but silent. The socket is up, the destination encodes
 *    are running, and no media has arrived for a long time — the
 *    director walked away with the tab open. The reconnect-grace path
 *    never fires because the socket never dropped.
 * 3. Standby with no director. The slate keeps outputs alive after a
 *    drop; if the destroy timer was ever lost, the slate encodes run
 *    indefinitely.
 * 4. Runaway lifetime. A session that simply never ends.
 *
 * The policy is deliberately conservative: it only terminates sessions
 * that are provably doing nothing useful (no ingest for the whole idle
 * window, no socket for the whole unattached window, no director for
 * the whole standby window) or that have exceeded a generous lifetime
 * cap. A live broadcast — socket up, media flowing — is never a
 * candidate, however long it runs (up to the lifetime cap, 12 h by
 * default, which a director can raise).
 *
 * Pure logic, no I/O: the relay sweeps its sessions through
 * assessSession on an interval and destroys the ones it condemns.
 * Time is injectable for tests.
 */

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;

/** Defaults. Every one is env-overridable in server/relay.js. */
export const REAPER_DEFAULTS = Object.freeze({
  /** A session nobody ever attached to is reaped after this long. */
  unattachedTtlMs: 5 * MINUTE_MS,
  /** No ingest bytes at all for this long (socket up or not) → reaped.
   *  The clock starts at session creation, so a fresh session gets
   *  the full window to produce its first byte. */
  ingestIdleMs: 10 * MINUTE_MS,
  /** Standby slate running with no director for this long → reaped. */
  standbyMaxMs: 10 * MINUTE_MS,
  /** Hard cap on any session's lifetime. */
  maxSessionMs: 12 * HOUR_MS,
});

const numberFromEnv = (env, name, fallback) => {
  const parsed = Number(env?.[name]);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
};

/** Build a policy from environment variables (relay.js passes
 *  process.env). Unknown / invalid values fall back to defaults. */
export const reaperPolicyFromEnv = (env = {}) => ({
  unattachedTtlMs: numberFromEnv(env, 'RELAY_UNATTACHED_SESSION_TTL_MS', REAPER_DEFAULTS.unattachedTtlMs),
  ingestIdleMs: numberFromEnv(env, 'RELAY_INGEST_IDLE_MS', REAPER_DEFAULTS.ingestIdleMs),
  standbyMaxMs: numberFromEnv(env, 'RELAY_STANDBY_MAX_MS', REAPER_DEFAULTS.standbyMaxMs),
  maxSessionMs: numberFromEnv(env, 'RELAY_MAX_SESSION_MS', REAPER_DEFAULTS.maxSessionMs),
});

/**
 * Assess one session snapshot. The snapshot is what the relay knows:
 * - createdAt: ms epoch of session creation.
 * - hadConnection: whether any socket ever attached.
 * - hasSocket: whether a socket is attached right now.
 * - lastIngestAt: ms epoch of the last ingest byte, or null.
 * - standbyActive / standbySince: ms epoch the slate started, or null.
 * - liveProcCount: destination + standby feed processes alive now.
 *
 * Returns { action: 'keep' } or { action: 'terminate', reason,
 * detail }. Reasons are stable strings for the relay log and the
 * usage ledger; detail carries the measured ages.
 */
export const assessSession = (snapshot, now = Date.now(), policy = REAPER_DEFAULTS) => {
  const createdAtRaw = Number(snapshot?.createdAt);
  const createdAt = Number.isFinite(createdAtRaw) ? createdAtRaw : now;
  const ageMs = Math.max(0, now - createdAt);

  // 4. Hard lifetime cap — checked first, it outranks everything.
  if (ageMs >= policy.maxSessionMs) {
    return {
      action: 'terminate',
      reason: 'max_lifetime_exceeded',
      detail: { ageMs, maxSessionMs: policy.maxSessionMs },
    };
  }

  // 1. Created but never attached: nothing will ever feed it.
  if (!snapshot?.hadConnection && ageMs >= policy.unattachedTtlMs) {
    return {
      action: 'terminate',
      reason: 'never_attached',
      detail: { ageMs, unattachedTtlMs: policy.unattachedTtlMs },
    };
  }

  // 3. Standby slate with no director for the whole window. (The
  // normal destroy timer usually gets these first; this is the
  // backstop for a lost timer.)
  if (snapshot?.standbyActive && snapshot?.standbySince != null) {
    const standbyMs = Math.max(0, now - Number(snapshot.standbySince));
    if (standbyMs >= policy.standbyMaxMs) {
      return {
        action: 'terminate',
        reason: 'standby_abandoned',
        detail: { standbyMs, standbyMaxMs: policy.standbyMaxMs },
      };
    }
  }

  // 2. Attached (or attachable) but no ingest for the whole window
  // while encodes are running. No live processes means nothing is
  // burning, so there is nothing to reap on this rule — the session
  // is cheap until something attaches and starts it.
  if (Number(snapshot?.liveProcCount) > 0) {
    const lastActivityAt = snapshot?.lastIngestAt != null ? Number(snapshot.lastIngestAt) : createdAt;
    const idleMs = Math.max(0, now - lastActivityAt);
    if (idleMs >= policy.ingestIdleMs) {
      return {
        action: 'terminate',
        reason: 'ingest_idle',
        detail: { idleMs, ingestIdleMs: policy.ingestIdleMs, hasSocket: Boolean(snapshot?.hasSocket) },
      };
    }
  }

  return { action: 'keep' };
};
