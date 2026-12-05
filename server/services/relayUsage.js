/**
 * relayUsage — accurate per-customer metering for the broadcast relay
 * (ChatScream Assembly Bible, Phase 4 item 16: cloud cost optimization).
 *
 * What is metered, per relay session, from measured counters only —
 * never from a plan or a guess:
 * - ingest bytes: bytes received on the ingest WebSocket.
 * - egress bytes per destination: bytes written into each destination
 *   feed process's stdin. In shared-encode mode one write feeds N
 *   destinations, so the caller counts the same chunk once per
 *   destination in the group — every RTMP output carries the full
 *   stream, so egress really is N x ingest.
 * - encode seconds per destination: wall-clock time a destination's
 *   feed process was alive. A shared encode's seconds are charged to
 *   every destination in its group (they all consumed that encode).
 * - standby seconds: time the server-generated slate kept outputs
 *   alive while the director was gone.
 * - recording bytes: bytes written to the cloud archive process.
 * - dropped chunks: chunks the relay refused under backpressure.
 *
 * Cost is an ESTIMATE, computed from operator-configured unit rates
 * (env overrides below). It is not a bill: the relay has no access to
 * the cloud provider's invoice. The rates default to the same numbers
 * the client-side cost model already uses (egress $0.09/GB) so the
 * two sides agree.
 *
 * Pure logic, no I/O. The relay owns persistence: it appends the
 * finished record to a JSONL ledger and reports it to the account API
 * (POST /api/cloud-v2/relay-usage), which folds it into the durable
 * per-customer usage ledger in server/commercial/cloudUsage.js.
 */

const GB = 1024 * 1024 * 1024;

const rateFromEnv = (name, fallback) => {
  const parsed = Number(process.env[name]);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
};

/** Unit rates in USD. Env-overridable; read once at import. */
export const DEFAULT_COST_RATES = Object.freeze({
  /** $ per GB of RTMP egress (matches the client cost model). */
  egressPerGbUsd: rateFromEnv('COST_EGRESS_PER_GB_USD', 0.09),
  /** $ per minute of destination encode time. */
  encodePerMinuteUsd: rateFromEnv('COST_ENCODE_PER_MINUTE_USD', 0.003),
  /** $ per minute of standby-slate encode time. */
  standbyPerMinuteUsd: rateFromEnv('COST_STANDBY_PER_MINUTE_USD', 0.0015),
  /** $ per GB-month of cloud recording storage. */
  storagePerGbMonthUsd: rateFromEnv('COST_STORAGE_PER_GB_MONTH_USD', 0.023),
});

/**
 * One session's meter. The relay creates one per session and calls
 * the note/add methods from the ingest / fan-out / process
 * lifecycle; snapshot() closes the books at destroy time.
 */
export const createSessionMeter = ({ sessionId, userId, startedAt = Date.now() } = {}) => {
  const encodeStartedAt = new Map();
  const encodeSecondsByDestination = new Map();
  const egressBytesByDestination = new Map();
  let standbyStartedAt = null;
  let standbySeconds = 0;
  let ingestBytes = 0;
  let recordingBytes = 0;
  let droppedChunks = 0;

  const closeEncode = (destId, at) => {
    const started = encodeStartedAt.get(destId);
    if (started == null) return;
    encodeStartedAt.delete(destId);
    const seconds = Math.max(0, (at - started) / 1000);
    encodeSecondsByDestination.set(
      destId,
      (encodeSecondsByDestination.get(destId) || 0) + seconds,
    );
  };

  const accruedEncodeSeconds = (at) => {
    const totals = new Map(encodeSecondsByDestination);
    for (const [destId, started] of encodeStartedAt) {
      totals.set(destId, (totals.get(destId) || 0) + Math.max(0, (at - started) / 1000));
    }
    return totals;
  };

  return {
    sessionId: String(sessionId || ''),
    userId: String(userId || ''),

    addIngest(bytes) {
      ingestBytes += Math.max(0, Number(bytes) || 0);
    },
    addEgress(destId, bytes) {
      const id = String(destId || '');
      if (!id) return;
      egressBytesByDestination.set(
        id,
        (egressBytesByDestination.get(id) || 0) + Math.max(0, Number(bytes) || 0),
      );
    },
    addRecordingBytes(bytes) {
      recordingBytes += Math.max(0, Number(bytes) || 0);
    },
    addDroppedChunks(count = 1) {
      droppedChunks += Math.max(0, Number(count) || 0);
    },
    noteEncodeStart(destId, at = Date.now()) {
      const id = String(destId || '');
      if (!id || encodeStartedAt.has(id)) return;
      encodeStartedAt.set(id, at);
    },
    noteEncodeEnd(destId, at = Date.now()) {
      closeEncode(String(destId || ''), at);
    },
    noteStandbyStart(at = Date.now()) {
      if (standbyStartedAt == null) standbyStartedAt = at;
    },
    noteStandbyEnd(at = Date.now()) {
      if (standbyStartedAt == null) return;
      standbySeconds += Math.max(0, (at - standbyStartedAt) / 1000);
      standbyStartedAt = null;
    },

    /**
     * Close the books at `at`. With { close: false } the same numbers
     * are computed without closing open encodes / standby — that is
     * what the live status endpoint uses, so reading usage mid-session
     * never disturbs the meter.
     */
    snapshot(at = Date.now(), { close = true } = {}) {
      const accrued = accruedEncodeSeconds(at);
      if (close) {
        for (const destId of [...encodeStartedAt.keys()]) closeEncode(destId, at);
      }
      let standby = standbySeconds;
      if (standbyStartedAt != null) {
        standby += Math.max(0, (at - standbyStartedAt) / 1000);
        if (close) standbyStartedAt = null;
      }
      const egress = {};
      let egressBytes = 0;
      for (const [destId, bytes] of egressBytesByDestination) {
        egress[destId] = bytes;
        egressBytes += bytes;
      }
      const encodeSeconds = {};
      let totalEncodeSeconds = 0;
      for (const [destId, seconds] of accrued) {
        encodeSeconds[destId] = Math.round(seconds * 100) / 100;
        totalEncodeSeconds += seconds;
      }
      return {
        sessionId: String(sessionId || ''),
        userId: String(userId || ''),
        startedAt: new Date(startedAt).toISOString(),
        endedAt: new Date(at).toISOString(),
        durationSeconds: Math.max(0, Math.round((at - startedAt) / 1000)),
        ingestBytes,
        egressBytes,
        egressBytesByDestination: egress,
        encodeSeconds: Math.round(totalEncodeSeconds * 100) / 100,
        encodeSecondsByDestination: encodeSeconds,
        standbySeconds: Math.round(standby * 100) / 100,
        recordingBytes,
        droppedChunks,
        destinationCount: egressBytesByDestination.size,
      };
    },

    /** Current usage without closing anything. */
    peek(at = Date.now()) {
      return this.snapshot(at, { close: false });
    },
  };
};

/**
 * Price one finished usage record. Returns line items + total; every
 * field is an estimate from the configured rates, and the record says
 * so (`estimated: true`). Zero usage prices at zero.
 */
export const estimateUsageCost = (record, rates = DEFAULT_COST_RATES) => {
  const r = { ...DEFAULT_COST_RATES, ...(rates || {}) };
  const egressGb = Math.max(0, Number(record?.egressBytes) || 0) / GB;
  const encodeMinutes = Math.max(0, Number(record?.encodeSeconds) || 0) / 60;
  const standbyMinutes = Math.max(0, Number(record?.standbySeconds) || 0) / 60;
  const storageGbMonths = Math.max(0, Number(record?.recordingBytes) || 0) / GB;
  const round = (value) => Math.round(value * 1000000) / 1000000;
  const egressUsd = round(egressGb * r.egressPerGbUsd);
  const encodeUsd = round(encodeMinutes * r.encodePerMinuteUsd);
  const standbyUsd = round(standbyMinutes * r.standbyPerMinuteUsd);
  const storageUsd = round(storageGbMonths * r.storagePerGbMonthUsd);
  return {
    estimated: true,
    currency: 'USD',
    rates: {
      egressPerGbUsd: r.egressPerGbUsd,
      encodePerMinuteUsd: r.encodePerMinuteUsd,
      standbyPerMinuteUsd: r.standbyPerMinuteUsd,
      storagePerGbMonthUsd: r.storagePerGbMonthUsd,
    },
    lineItems: {
      egressUsd,
      encodeUsd,
      standbyUsd,
      storageUsd,
    },
    totalUsd: round(egressUsd + encodeUsd + standbyUsd + storageUsd),
  };
};

/** Roll a list of finished usage records up to per-customer totals. */
export const summarizeUsageRecords = (records) => {
  const list = Array.isArray(records) ? records : [];
  const totals = {
    sessions: 0,
    ingestBytes: 0,
    egressBytes: 0,
    encodeSeconds: 0,
    standbySeconds: 0,
    recordingBytes: 0,
    droppedChunks: 0,
    estimatedCostUsd: 0,
  };
  for (const record of list) {
    if (!record || typeof record !== 'object') continue;
    totals.sessions += 1;
    totals.ingestBytes += Math.max(0, Number(record.ingestBytes) || 0);
    totals.egressBytes += Math.max(0, Number(record.egressBytes) || 0);
    totals.encodeSeconds += Math.max(0, Number(record.encodeSeconds) || 0);
    totals.standbySeconds += Math.max(0, Number(record.standbySeconds) || 0);
    totals.recordingBytes += Math.max(0, Number(record.recordingBytes) || 0);
    totals.droppedChunks += Math.max(0, Number(record.droppedChunks) || 0);
    totals.estimatedCostUsd +=
      Math.max(0, Number(record?.estimatedCost?.totalUsd) || 0) ||
      estimateUsageCost(record).totalUsd;
  }
  totals.estimatedCostUsd = Math.round(totals.estimatedCostUsd * 1000000) / 1000000;
  totals.encodeSeconds = Math.round(totals.encodeSeconds * 100) / 100;
  totals.standbySeconds = Math.round(totals.standbySeconds * 100) / 100;
  return totals;
};

/** Whether a finished record is worth persisting: anything that
 *  consumed cloud resources. A session created but never used costs
 *  nothing and leaves no ledger line. */
export const hasBillableUsage = (record) =>
  Boolean(record) &&
  (Number(record.ingestBytes) > 0 ||
    Number(record.egressBytes) > 0 ||
    Number(record.encodeSeconds) > 0 ||
    Number(record.standbySeconds) > 0 ||
    Number(record.recordingBytes) > 0);
