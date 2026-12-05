/**
 * Broadcast modes (Assembly Bible Phase 4, item 15).
 *
 * Three ways a ChatScream broadcast runs, and what each one needs:
 *
 * - local: the phone creates the program feed; the relay distributes it to
 *   the selected platforms. Works with the phone connected only.
 * - cloud: cameras and media feed a Hermes-hosted compositor (worker job);
 *   the phone becomes a remote directing interface. Needs a configured
 *   worker, a paid plan, and remaining cloud hours.
 * - automated: scheduled videos and playlists run on the worker entirely
 *   in the cloud, without the user's phone or computer connected. Needs
 *   everything cloud needs, plus a playlist and a schedule.
 *
 * The disconnect fallback is a server-side property, not a client one:
 * cloud-hosted media keeps playing if the director's phone disconnects;
 * if the disconnected phone was also the only camera, the worker falls
 * back to a standby screen (or another available source).
 *
 * Pure logic — no network, no DOM — so it is unit-tested directly.
 */

export type BroadcastMode = 'local' | 'cloud' | 'automated';

export interface BroadcastModeDescriptor {
  id: BroadcastMode;
  name: string;
  description: string;
  requires: string[];
  /** True when the mode can start right now, given the capabilities below. */
  available: boolean;
  /** Why it is unavailable, when it is not. */
  unavailableReason?: string;
}

export interface BroadcastCapabilities {
  workerConfigured: boolean;
  planHasCloudHours: boolean;
  hoursRemaining: number;
  phoneConnected: boolean;
}

export const BROADCAST_MODE_IDS: BroadcastMode[] = ['local', 'cloud', 'automated'];

export const BROADCAST_MODE_INFO: Record<BroadcastMode, { name: string; description: string; requires: string[] }> = {
  local: {
    name: 'Local production',
    description: 'The phone creates the program feed; the relay distributes it to the selected platforms.',
    requires: ['phone-connected'],
  },
  cloud: {
    name: 'Cloud production',
    description: 'Cameras and media feed a Hermes-hosted compositor; the phone becomes a remote directing interface.',
    requires: ['worker-configured', 'paid-plan', 'cloud-hours'],
  },
  automated: {
    name: 'Automated broadcasting',
    description: 'Scheduled videos and playlists run on the worker with no phone or computer connected.',
    requires: ['worker-configured', 'paid-plan', 'cloud-hours', 'playlist', 'schedule'],
  },
};

/** Describe every mode for the current capabilities (mirrors GET /api/broadcast-v1/modes). */
export function describeBroadcastModes(
  capabilities: BroadcastCapabilities,
): BroadcastModeDescriptor[] {
  return BROADCAST_MODE_IDS.map((id) => {
    const info = BROADCAST_MODE_INFO[id];
    if (id === 'local') {
      return {
        id,
        ...info,
        available: capabilities.phoneConnected,
        unavailableReason: capabilities.phoneConnected ? undefined : 'Connect the phone to start local production.',
      };
    }
    if (!capabilities.workerConfigured) {
      return { id, ...info, available: false, unavailableReason: 'The broadcast worker is not configured.' };
    }
    if (!capabilities.planHasCloudHours) {
      return { id, ...info, available: false, unavailableReason: 'Cloud broadcasts need a paid plan.' };
    }
    if (capabilities.hoursRemaining <= 0) {
      return { id, ...info, available: false, unavailableReason: 'Included cloud hours are exhausted.' };
    }
    return { id, ...info, available: true };
  });
}

export interface BroadcastProjectInput {
  id?: string;
  name: string;
  mode: BroadcastMode;
  sceneId?: string;
  layout?: string;
  sources?: Array<{ id: string; kind: string; name?: string; url?: string; deviceId?: string }>;
  playlist?: Array<{ url?: string; file?: string; title?: string; durationSeconds?: number }>;
  destinations?: Array<{ id?: string; platform?: string; ingestUrl?: string; rtmpUrl?: string; url?: string }>;
}

export interface BroadcastProjectValidation {
  valid: boolean;
  errors: string[];
}

/** Client-side validation of a broadcast project before it is saved. */
export function validateBroadcastProject(project: BroadcastProjectInput): BroadcastProjectValidation {
  const errors: string[] = [];
  if (!project.name?.trim()) errors.push('Project name is required.');
  if (!BROADCAST_MODE_IDS.includes(project.mode)) errors.push(`Unknown broadcast mode: ${String(project.mode)}`);
  if (project.mode === 'automated' && !(project.playlist?.length ?? 0)) {
    errors.push('Automated broadcasts need a playlist.');
  }
  if (project.mode === 'automated' && !(project.destinations?.length ?? 0)) {
    errors.push('Automated broadcasts need at least one destination.');
  }
  for (const item of project.playlist ?? []) {
    if (!item.url && !item.file) errors.push('Each playlist item needs a url or a file.');
  }
  for (const dest of project.destinations ?? []) {
    const ingestUrl = dest.ingestUrl || dest.rtmpUrl || dest.url || '';
    if (!ingestUrl) errors.push('Each destination needs an ingest URL.');
    else if (!ingestUrl.startsWith('rtmp://') && !ingestUrl.startsWith('rtmps://')) {
      errors.push(`Destination ${dest.platform || dest.id || ''} must use RTMP or RTMPS.`);
    }
  }
  return { valid: errors.length === 0, errors };
}

export interface CloudStartDestination {
  id?: string;
  platform?: string;
  ingestUrl?: string;
  rtmpUrl?: string;
  url?: string;
  streamKey: string;
  enabled?: boolean;
}

export interface CloudStartPayload {
  mode: 'cloud';
  destinations: CloudStartDestination[];
  quality?: '720p' | '1080p';
  bitrateKbps?: number;
  recording?: boolean;
  maxDurationSeconds?: number;
}

/**
 * Build the POST /api/broadcast-v1/projects/:id/start payload for a cloud
 * broadcast from a stored project. Stream keys are supplied at start time
 * and never stored on the project.
 */
export function projectToCloudStartPayload(
  project: BroadcastProjectInput,
  destinations: CloudStartDestination[],
  options: { quality?: '720p' | '1080p'; bitrateKbps?: number; recording?: boolean; maxDurationSeconds?: number } = {},
): CloudStartPayload {
  const validation = validateBroadcastProject(project);
  if (!validation.valid) {
    throw new Error(`Invalid broadcast project: ${validation.errors.join(' ')}`);
  }
  if (destinations.length === 0) {
    throw new Error('At least one destination with a stream key is required.');
  }
  for (const dest of destinations) {
    if (!dest.streamKey?.trim()) {
      throw new Error(`Destination ${dest.platform || dest.id || ''} needs a stream key.`);
    }
  }
  return {
    mode: 'cloud',
    destinations,
    quality: options.quality,
    bitrateKbps: options.bitrateKbps,
    recording: options.recording,
    maxDurationSeconds: options.maxDurationSeconds,
  };
}
