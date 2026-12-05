/**
 * Output profiles for the program compositor (ChatScream Assembly Bible
 * Phase 1, item 2).
 *
 * The legacy compositor only offered 720p/1080p at a fixed 30 FPS. Profiles
 * now cover 360p/480p/720p/1080p with a selectable frame rate per profile.
 * The frame-rate lists are the rates `canvas.captureStream(fps)` can be
 * asked for; the renderer paces its own draw loop to the selected rate and
 * never recreates the output stream when the profile changes.
 */

export type OutputProfileId = '360p' | '480p' | '720p' | '1080p' | 'portrait1080';

/** Back-compat alias: the component historically exported this name. */
export type CanvasResolution = OutputProfileId;

export interface OutputProfile {
  id: OutputProfileId;
  width: number;
  height: number;
  /** Frame rates the profile may run at, ascending. */
  frameRates: number[];
  /** Default frame rate for the profile. */
  defaultFrameRate: number;
  /** Suggested target video bitrate for this profile (bps). */
  targetBitrateBps: number;
}

export const OUTPUT_PROFILES: Record<OutputProfileId, OutputProfile> = {
  '360p': {
    id: '360p',
    width: 640,
    height: 360,
    frameRates: [15, 24, 30],
    defaultFrameRate: 30,
    targetBitrateBps: 600_000,
  },
  '480p': {
    id: '480p',
    width: 854,
    height: 480,
    frameRates: [15, 24, 30],
    defaultFrameRate: 30,
    targetBitrateBps: 1_200_000,
  },
  '720p': {
    id: '720p',
    width: 1280,
    height: 720,
    frameRates: [15, 24, 30, 60],
    defaultFrameRate: 30,
    targetBitrateBps: 2_500_000,
  },
  '1080p': {
    id: '1080p',
    width: 1920,
    height: 1080,
    frameRates: [24, 30, 60],
    defaultFrameRate: 30,
    targetBitrateBps: 5_000_000,
  },
  /**
   * 9:16 vertical profile for the independent portrait feed (Phase 3,
   * item 14: dual-format broadcasting). Same 1080-line class as 1080p,
   * transposed.
   */
  portrait1080: {
    id: 'portrait1080',
    width: 1080,
    height: 1920,
    frameRates: [24, 30, 60],
    defaultFrameRate: 30,
    targetBitrateBps: 5_000_000,
  },
};

export const DEFAULT_PROFILE_ID: OutputProfileId = '720p';

export function isValidProfileId(id: string): id is OutputProfileId {
  return id in OUTPUT_PROFILES;
}

/** Resolve a profile id, falling back to 720p for unknown ids. */
export function getProfile(id: string | undefined | null): OutputProfile {
  if (id && isValidProfileId(id)) return OUTPUT_PROFILES[id];
  return OUTPUT_PROFILES[DEFAULT_PROFILE_ID];
}

export function isFrameRateSupported(profileId: OutputProfileId, fps: number): boolean {
  return OUTPUT_PROFILES[profileId].frameRates.includes(fps);
}

/**
 * Resolve a requested frame rate for a profile, clamping to the nearest
 * supported rate (never below the lowest, never above the highest).
 */
export function resolveFrameRate(profileId: OutputProfileId, requestedFps?: number): number {
  const profile = OUTPUT_PROFILES[profileId];
  if (!requestedFps || !Number.isFinite(requestedFps) || requestedFps <= 0) {
    return profile.defaultFrameRate;
  }
  const rates = profile.frameRates;
  if (requestedFps <= rates[0]) return rates[0];
  if (requestedFps >= rates[rates.length - 1]) return rates[rates.length - 1];
  // Nearest supported rate.
  let best = rates[0];
  for (const rate of rates) {
    if (Math.abs(rate - requestedFps) < Math.abs(best - requestedFps)) best = rate;
  }
  return best;
}

export interface ResolvedProfile extends OutputProfile {
  frameRate: number;
}

/** Resolve a profile id + requested fps into a concrete render target. */
export function resolveProfile(
  id: string | undefined | null,
  requestedFps?: number,
): ResolvedProfile {
  const profile = getProfile(id);
  return { ...profile, frameRate: resolveFrameRate(profile.id, requestedFps) };
}
