/**
 * External worker orchestrator client.
 *
 * Speaks the worker job API: GET /health, POST /v1/jobs,
 * GET /v1/jobs/:id, POST /v1/jobs/:id/stop, POST /v1/jobs/:id/control.
 * The same API shape is implemented by the Hermes-local worker
 * (server/commercial/hermesWorkerServer.js), so `createWorkerClient` is
 * also how the Hermes provider talks to its local worker — same contract,
 * loopback URL, no cloud resources.
 */
const envBaseUrl = () =>
  String(process.env.CLOUD_WORKER_API_URL || '').trim().replace(/\/+$/, '');
const envApiToken = () => String(process.env.CLOUD_WORKER_API_TOKEN || '').trim();

export const createWorkerClient = ({ baseUrl: configuredUrl, apiToken: configuredToken } = {}) => {
  const baseUrl = () => String(configuredUrl ?? envBaseUrl()).trim().replace(/\/+$/, '');
  const apiToken = () => String(configuredToken ?? envApiToken()).trim();
  const isConfigured = () => Boolean(baseUrl() && apiToken());

  const request = async (path, options = {}) => {
    if (!isConfigured()) {
      const error = new Error('Cloud worker orchestration is not configured.');
      error.code = 'CLOUD_WORKER_NOT_CONFIGURED';
      throw error;
    }

    const response = await fetch(`${baseUrl()}${path}`, {
      ...options,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiToken()}`,
        ...(options.headers || {}),
      },
      signal: AbortSignal.timeout(15000),
    });

    const text = await response.text();
    let payload = {};
    if (text) {
      try {
        payload = JSON.parse(text);
      } catch {
        payload = { raw: text.slice(0, 1000) };
      }
    }

    if (!response.ok) {
      const error = new Error(
        payload?.message || payload?.error || `Cloud worker request failed (${response.status}).`,
      );
      error.status = response.status;
      throw error;
    }

    return payload;
  };

  const getHealth = async () => {
    if (!isConfigured()) {
      return { configured: false, healthy: false };
    }
    try {
      const payload = await request('/health', { method: 'GET' });
      return {
        configured: true,
        healthy: payload?.ok !== false,
        provider: String(payload?.provider || 'external'),
        capacity: payload?.capacity || null,
      };
    } catch (error) {
      return {
        configured: true,
        healthy: false,
        error: error?.message || 'Cloud worker health check failed.',
      };
    }
  };

  const startJob = async ({
    sessionId,
    userId,
    source,
    destinations,
    quality,
    bitrateKbps,
    recording,
    maxDurationSeconds,
  }) => {
    const payload = await request('/v1/jobs', {
      method: 'POST',
      body: JSON.stringify({
        sessionId,
        userId,
        source,
        destinations,
        output: {
          quality,
          bitrateKbps,
          rateControl: 'cbr',
        },
        limits: {
          maxDurationSeconds:
            maxDurationSeconds == null
              ? null
              : Math.max(60, Math.floor(Number(maxDurationSeconds) || 60)),
          blockPrivateNetworks: true,
          revalidateDnsBeforeFetch: true,
        },
        recording: recording || { enabled: true },
      }),
    });

    return {
      provider: String(payload.provider || 'external'),
      workerId: String(payload.workerId || payload.jobId || ''),
      jobId: String(payload.jobId || payload.workerId || sessionId),
      state: String(payload.state || 'starting'),
      ingestUrl: typeof payload.ingestUrl === 'string' ? payload.ingestUrl : null,
      ingestTicket: typeof payload.ingestTicket === 'string' ? payload.ingestTicket : null,
      startedAt: payload.startedAt || new Date().toISOString(),
    };
  };

  const stopJob = async ({ jobId, sessionId }) => {
    const id = encodeURIComponent(String(jobId || sessionId || '').trim());
    if (!id) throw new Error('Cloud worker job id is required.');
    return request(`/v1/jobs/${id}/stop`, {
      method: 'POST',
      body: JSON.stringify({ sessionId }),
    });
  };

  const getJob = async (jobId) => {
    const id = encodeURIComponent(String(jobId || '').trim());
    if (!id) throw new Error('Cloud worker job id is required.');
    const payload = await request(`/v1/jobs/${id}`, { method: 'GET' });
    return {
      provider: String(payload.provider || 'external'),
      workerId: String(payload.workerId || payload.jobId || ''),
      jobId: String(payload.jobId || payload.workerId || id),
      state: String(payload.state || 'unknown'),
      startedAt: payload.startedAt || null,
      endedAt: payload.endedAt || null,
    };
  };

  const controlJob = async ({ jobId, command }) => {
    const id = encodeURIComponent(String(jobId || '').trim());
    if (!id) throw new Error('Cloud worker job id is required.');
    const payload = await request(`/v1/jobs/${id}/control`, {
      method: 'POST',
      body: JSON.stringify({ command }),
    });
    return {
      provider: String(payload.provider || 'external'),
      jobId: String(payload.jobId || payload.workerId || id),
      state: String(payload.state || 'unknown'),
      fallback: typeof payload.fallback === 'string' ? payload.fallback : null,
    };
  };

  return { isConfigured, getHealth, startJob, stopJob, getJob, controlJob };
};

const defaultClient = createWorkerClient();

export const isCloudWorkerConfigured = () => defaultClient.isConfigured();
export const getCloudWorkerHealth = () => defaultClient.getHealth();
export const startCloudWorkerJob = (input) => defaultClient.startJob(input);
export const stopCloudWorkerJob = (input) => defaultClient.stopJob(input);
export const getCloudWorkerJob = (jobId) => defaultClient.getJob(jobId);
export const controlCloudWorkerJob = (input) => defaultClient.controlJob(input);
