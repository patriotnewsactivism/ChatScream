/**
 * Cloud broadcast worker provider.
 *
 * Three backends behind one interface. On Hermes (the deployed target for
 * Assembly Bible item 15) the provider is the local Hermes worker
 * (server/commercial/hermesWorkerServer.js): FFmpeg jobs on the same host
 * as the API, reached over loopback with a server-to-server token — no
 * cloud resources are provisioned. Select it with WORKER_PROVIDER=hermes
 * (HERMES_WORKER_URL defaults to http://127.0.0.1:8788).
 *
 * Cloud Run Jobs is kept as a provider: a Cloud Run Job execution is the
 * per-broadcast sandbox (see server/commercial/cloudRunWorker.js and
 * infrastructure/gcp/url-worker/). The legacy AWS external orchestrator
 * (server/commercial/cloudWorker.js) is kept as a fallback while
 * CLOUD_WORKER_API_URL/CLOUD_WORKER_API_TOKEN are configured. When no
 * provider is configured every cloud start fails closed (503) and no
 * usage is charged.
 *
 * The provider also owns the per-job callback token: a random token is
 * generated per Cloud Run execution and handed to the worker via its
 * environment. Only the SHA-256 hash is ever persisted (see
 * server/commercial/cloudJobCallback.js); the raw token is never stored,
 * logged, or returned to the client.
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import {
  getJob as getCloudRunJob,
  health as cloudRunHealth,
  isCloudRunWorkerConfigured,
  startJob as startCloudRunJob,
  stopJob as stopCloudRunJob,
} from "./cloudRunWorker.js";
import {
  controlCloudWorkerJob as controlExternalJob,
  createWorkerClient,
  getCloudWorkerHealth as getExternalHealth,
  getCloudWorkerJob as getExternalJob,
  isCloudWorkerConfigured as isExternalConfigured,
  startCloudWorkerJob as startExternalJob,
  stopCloudWorkerJob as stopExternalJob,
} from "./cloudWorker.js";

export const CLOUD_PROVIDER_CLOUD_RUN = "cloud-run";
export const CLOUD_PROVIDER_EXTERNAL = "external";
export const CLOUD_PROVIDER_HERMES = "hermes";

/** Hermes worker URL: explicit env, else the loopback default when selected. */
export const hermesWorkerUrl = () => {
  const configured = String(process.env.HERMES_WORKER_URL || "").trim().replace(/\/+$/, "");
  if (configured) return configured;
  if (String(process.env.WORKER_PROVIDER || "").toLowerCase() === CLOUD_PROVIDER_HERMES) {
    return "http://127.0.0.1:8788";
  }
  return "";
};

export const hermesWorkerClient = () =>
  createWorkerClient({
    baseUrl: hermesWorkerUrl(),
    apiToken: String(process.env.HERMES_WORKER_API_TOKEN || "").trim(),
  });

export const isHermesWorkerConfigured = () => hermesWorkerClient().isConfigured();

export const resolveCloudProvider = () => {
  if (String(process.env.WORKER_PROVIDER || "").toLowerCase() === CLOUD_PROVIDER_HERMES) {
    return isHermesWorkerConfigured() ? CLOUD_PROVIDER_HERMES : null;
  }
  if (isCloudRunWorkerConfigured()) return CLOUD_PROVIDER_CLOUD_RUN;
  if (isExternalConfigured()) return CLOUD_PROVIDER_EXTERNAL;
  if (isHermesWorkerConfigured()) return CLOUD_PROVIDER_HERMES;
  return null;
};

export const isCloudWorkerConfigured = () => resolveCloudProvider() !== null;

export const hashCallbackToken = (token) =>
  createHash("sha256").update(String(token || "")).digest("hex");

export const verifyCallbackToken = (presented, storedHash) => {
  try {
    const a = Buffer.from(hashCallbackToken(presented), "utf8");
    const b = Buffer.from(String(storedHash || ""), "utf8");
    if (a.length !== b.length) return false;
    return timingSafeEqual(a, b);
  } catch {
    return false;
  }
};

export const getCloudWorkerHealth = async () => {
  const provider = resolveCloudProvider();
  if (provider === CLOUD_PROVIDER_HERMES) {
    const result = await hermesWorkerClient().getHealth();
    return { ...result, provider };
  }
  if (provider === CLOUD_PROVIDER_CLOUD_RUN) {
    const result = await cloudRunHealth();
    return { ...result, provider };
  }
  if (provider === CLOUD_PROVIDER_EXTERNAL) {
    const result = await getExternalHealth();
    return { ...result, provider };
  }
  return { configured: false, healthy: false, provider: null };
};

/**
 * Start a cloud broadcast worker for a session. Returns a normalized
 * worker record. For Cloud Run the record carries the execution id and the
 * SHA-256 hash of the per-job callback token (never the raw token).
 */
export const startCloudWorkerJob = async (input) => {
  const provider = resolveCloudProvider();
  if (provider === CLOUD_PROVIDER_HERMES) {
    const started = await hermesWorkerClient().startJob(input);
    return { ...started, provider: CLOUD_PROVIDER_HERMES };
  }
  if (provider === CLOUD_PROVIDER_CLOUD_RUN) {
    const callbackToken = randomBytes(32).toString("hex");
    const callbackTokenHash = hashCallbackToken(callbackToken);
    const started = await startCloudRunJob({
      jobId: input.sessionId,
      payload: {
        sessionId: input.sessionId,
        userId: input.userId,
        source: input.source,
        destinations: input.destinations,
        output: {
          quality: input.quality,
          bitrateKbps: input.bitrateKbps,
          rateControl: "cbr",
        },
        limits: {
          maxDurationSeconds: input.maxDurationSeconds,
          blockPrivateNetworks: true,
          revalidateDnsBeforeFetch: true,
        },
        recording: input.recording,
      },
      callbackToken,
    });
    return {
      provider: CLOUD_PROVIDER_CLOUD_RUN,
      workerId: started.executionId,
      jobId: input.sessionId,
      executionId: started.executionId,
      executionName: started.executionName,
      state: "starting",
      startedAt: new Date().toISOString(),
      callbackTokenHash,
    };
  }
  if (provider === CLOUD_PROVIDER_EXTERNAL) {
    const started = await startExternalJob(input);
    return { ...started, provider: CLOUD_PROVIDER_EXTERNAL };
  }
  throw new Error("Cloud worker capacity is not provisioned yet. No usage has been charged.");
};

/**
 * Fetch the current state of a cloud worker. Accepts the session jobId and,
 * for Cloud Run, the execution id (the stable handle for the Run API).
 * Returns a normalized { provider, workerId, jobId, executionId, state,
 * startedAt, endedAt } record, or null when the worker cannot be found.
 */
export const getCloudWorkerJob = async ({ jobId, executionId }) => {
  const provider = resolveCloudProvider();
  if (provider === CLOUD_PROVIDER_HERMES) {
    const job = await hermesWorkerClient().getJob(jobId);
    return job ? { ...job, provider: CLOUD_PROVIDER_HERMES } : null;
  }
  if (provider === CLOUD_PROVIDER_CLOUD_RUN) {
    if (!executionId) return null;
    const job = await getCloudRunJob(executionId);
    if (!job) return null;
    return {
      provider: CLOUD_PROVIDER_CLOUD_RUN,
      workerId: job.executionId,
      jobId: jobId || job.executionId,
      executionId: job.executionId,
      state: job.status,
      startedAt: job.startedAt || null,
      endedAt: job.endedAt || null,
    };
  }
  if (provider === CLOUD_PROVIDER_EXTERNAL) {
    const job = await getExternalJob(jobId);
    return job ? { ...job, provider: CLOUD_PROVIDER_EXTERNAL } : null;
  }
  return null;
};

export const stopCloudWorkerJob = async ({ jobId, sessionId, executionId }) => {
  const provider = resolveCloudProvider();
  if (provider === CLOUD_PROVIDER_HERMES) {
    return hermesWorkerClient().stopJob({ jobId, sessionId });
  }
  if (provider === CLOUD_PROVIDER_CLOUD_RUN) {
    if (!executionId) return { stopped: false, reason: "no executionId" };
    await stopCloudRunJob(executionId);
    return { stopped: true, executionId };
  }
  if (provider === CLOUD_PROVIDER_EXTERNAL) {
    return stopExternalJob({ jobId, sessionId });
  }
  return { stopped: false, reason: "unconfigured" };
};

/**
 * Send one validated director control command (standby, playlist-next,
 * switch-source) to a running worker job. Hermes and external workers
 * expose POST /v1/jobs/:id/control; Cloud Run executions have no control
 * endpoint, so control is unsupported there.
 */
export const controlCloudWorkerJob = async ({ jobId, command }) => {
  const provider = resolveCloudProvider();
  if (provider === CLOUD_PROVIDER_HERMES) {
    return hermesWorkerClient().controlJob({ jobId, command });
  }
  if (provider === CLOUD_PROVIDER_EXTERNAL) {
    return controlExternalJob({ jobId, command });
  }
  throw new Error(`Worker control is not supported for provider ${provider || "none"}.`);
};
