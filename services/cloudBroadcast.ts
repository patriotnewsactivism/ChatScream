/**
 * Broadcast API client (Assembly Bible Phase 4, item 15).
 *
 * Wrappers for /api/broadcast-v1: the three broadcast modes, durable
 * broadcast projects, cloud session start/stop/control, and automated
 * schedules. All calls go through services/apiClient.ts; nothing here
 * touches the worker directly — the API is the only client of the worker.
 */
import { ApiRequestError, apiRequest } from './apiClient';
import { getCurrentSessionToken } from './backend';
import type { BroadcastMode, BroadcastProjectInput } from './broadcastModes';

export interface BroadcastModeStatus {
  id: BroadcastMode;
  name: string;
  description: string;
  requires: string[];
  available: boolean;
  workerConfigured?: boolean;
  hoursRemaining?: number;
  unavailableReason?: string;
}

export interface BroadcastProject extends BroadcastProjectInput {
  id: string;
  userId: string;
  createdAt: string;
  updatedAt: string;
  standbyText?: string;
}

export interface BroadcastSchedule {
  id: string;
  projectId: string;
  userId: string;
  title: string;
  startAt: string;
  durationMinutes: number;
  playlist: Array<{ url?: string; file?: string; title?: string; durationSeconds?: number }>;
  destinations: Array<{ id: string; platform: string; ingestUrl: string }>;
  quality: '720p' | '1080p';
  status: 'scheduled' | 'live' | 'completed' | 'cancelled' | 'failed';
  sessionId?: string | null;
  jobId?: string | null;
  lastError?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface WorkerHealth {
  configured: boolean;
  healthy: boolean;
  provider?: string | null;
  capacity?: { running: number; total: number } | null;
  error?: string;
}

export interface CloudBroadcastStart {
  mode: 'cloud';
  projectId: string;
  sessionId: string;
  jobId: string;
  worker?: { provider?: string; state?: string; ingestUrl?: string | null; ingestTicket?: string | null };
  ingestUrl?: string | null;
  ingestTicket?: string | null;
  directorRoomId: string;
  activeSession?: unknown;
  maxDurationSeconds: number;
  message: string;
}

export interface LocalBroadcastStart {
  mode: 'local';
  projectId: string;
  relayBaseUrl: string;
  sessionEndpoint: string;
  destinations: Array<{ id: string; platform: string; ingestUrl: string }>;
  message: string;
}

const token = () => getCurrentSessionToken();
const hasToken = () => Boolean(token());

const asRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' ? (value as Record<string, unknown>) : {};

export const getBroadcastModes = async (): Promise<BroadcastModeStatus[]> => {
  if (!hasToken()) return [];
  try {
    const response = await apiRequest<{ modes?: BroadcastModeStatus[] }>('/api/broadcast-v1/modes', {
      method: 'GET',
      token: token(),
    });
    return Array.isArray(response.modes) ? response.modes : [];
  } catch (err) {
    if (err instanceof ApiRequestError && (err.status === 404 || err.status === 405)) return [];
    console.error('Error loading broadcast modes:', err);
    return [];
  }
};

export const getWorkerHealth = async (): Promise<WorkerHealth> => {
  if (!hasToken()) return { configured: false, healthy: false };
  try {
    return await apiRequest<WorkerHealth>('/api/broadcast-v1/worker-health', {
      method: 'GET',
      token: token(),
    });
  } catch (err) {
    console.error('Error checking worker health:', err);
    return { configured: false, healthy: false, error: 'Worker health check failed.' };
  }
};

export const listBroadcastProjects = async (): Promise<BroadcastProject[]> => {
  if (!hasToken()) return [];
  try {
    const response = await apiRequest<{ projects?: BroadcastProject[] }>('/api/broadcast-v1/projects', {
      method: 'GET',
      token: token(),
    });
    return Array.isArray(response.projects) ? response.projects : [];
  } catch (err) {
    console.error('Error listing broadcast projects:', err);
    return [];
  }
};

export const createBroadcastProject = async (
  project: BroadcastProjectInput,
): Promise<{ project?: BroadcastProject; message?: string }> => {
  const response = await apiRequest<{ project?: BroadcastProject; message?: string }>(
    '/api/broadcast-v1/projects',
    { method: 'POST', token: token(), body: project },
  );
  return response;
};

export const updateBroadcastProject = async (
  projectId: string,
  patch: Partial<BroadcastProjectInput>,
): Promise<{ project?: BroadcastProject; message?: string }> => {
  return apiRequest(`/api/broadcast-v1/projects/${encodeURIComponent(projectId)}`, {
    method: 'PATCH',
    token: token(),
    body: patch,
  });
};

export const deleteBroadcastProject = async (projectId: string): Promise<boolean> => {
  try {
    const response = await apiRequest<{ success?: boolean }>(
      `/api/broadcast-v1/projects/${encodeURIComponent(projectId)}`,
      { method: 'DELETE', token: token() },
    );
    return response.success !== false;
  } catch (err) {
    console.error('Error deleting broadcast project:', err);
    return false;
  }
};

export const startBroadcastFromProject = async (
  projectId: string,
  body: Record<string, unknown>,
): Promise<CloudBroadcastStart | LocalBroadcastStart | { mode: 'automated'; schedule: BroadcastSchedule }> => {
  const response = await apiRequest<unknown>(
    `/api/broadcast-v1/projects/${encodeURIComponent(projectId)}/start`,
    { method: 'POST', token: token(), body },
  );
  return response as CloudBroadcastStart | LocalBroadcastStart | { mode: 'automated'; schedule: BroadcastSchedule };
};

export const controlCloudSession = async (
  sessionId: string,
  command: Record<string, unknown>,
): Promise<{ success: boolean; state?: string; fallback?: string | null }> => {
  const response = await apiRequest<Record<string, unknown>>(
    `/api/broadcast-v1/sessions/${encodeURIComponent(sessionId)}/control`,
    { method: 'POST', token: token(), body: { command } },
  );
  const data = asRecord(response);
  return {
    success: data.success !== false,
    state: typeof data.state === 'string' ? data.state : undefined,
    fallback: typeof data.fallback === 'string' ? data.fallback : null,
  };
};

export const stopCloudSession = async (sessionId: string): Promise<boolean> => {
  try {
    const response = await apiRequest<{ success?: boolean }>(
      `/api/broadcast-v1/sessions/${encodeURIComponent(sessionId)}/stop`,
      { method: 'POST', token: token(), body: {} },
    );
    return response.success !== false;
  } catch (err) {
    console.error('Error stopping cloud session:', err);
    return false;
  }
};

export const listBroadcastSchedules = async (
  status?: BroadcastSchedule['status'],
): Promise<BroadcastSchedule[]> => {
  if (!hasToken()) return [];
  try {
    const url = status
      ? `/api/broadcast-v1/schedules?status=${encodeURIComponent(status)}`
      : '/api/broadcast-v1/schedules';
    const response = await apiRequest<{ schedules?: BroadcastSchedule[] }>(url, {
      method: 'GET',
      token: token(),
    });
    return Array.isArray(response.schedules) ? response.schedules : [];
  } catch (err) {
    console.error('Error listing broadcast schedules:', err);
    return [];
  }
};

export const createBroadcastSchedule = async (input: {
  projectId: string;
  title?: string;
  startAt: string;
  durationMinutes: number;
  destinations: Array<{ id?: string; platform?: string; ingestUrl: string; streamKey: string }>;
  playlist?: Array<{ url?: string; file?: string; title?: string; durationSeconds?: number }>;
  quality?: '720p' | '1080p';
}): Promise<{ schedule?: BroadcastSchedule; message?: string }> => {
  return apiRequest('/api/broadcast-v1/schedules', {
    method: 'POST',
    token: token(),
    body: input,
  });
};

export const cancelBroadcastSchedule = async (scheduleId: string): Promise<boolean> => {
  try {
    const response = await apiRequest<{ schedule?: BroadcastSchedule }>(
      `/api/broadcast-v1/schedules/${encodeURIComponent(scheduleId)}`,
      { method: 'DELETE', token: token() },
    );
    return Boolean(response.schedule);
  } catch (err) {
    console.error('Error cancelling broadcast schedule:', err);
    return false;
  }
};
