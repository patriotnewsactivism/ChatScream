/**
 * WebRTC ICE configuration + connection-quality derivation for guest cameras
 * (ChatScream Assembly Bible Phase 2, item 9).
 *
 * ICE servers come from the server (`GET /api/rtc/ice-servers`), which is
 * the only place TURN credentials live — the client never hardcodes them.
 * When the server is unreachable (or unconfigured) the client falls back
 * to the STUN servers below plus any `VITE_TURN_*` env vars, so a guest
 * join never hard-fails on config alone; it just degrades to STUN-only.
 *
 * Connection quality is derived from `RTCPeerConnection.getStats()`:
 * round-trip time, jitter and packet loss collapse into a 0–100 score and
 * a human-readable level the studio shows per guest. The derivation is
 * pure (see `deriveConnectionQuality`) so it is unit-testable with mocked
 * stats — no live peer needed.
 */

import { buildApiUrl } from './apiClient';
import { clientEnv } from './env';

export const FALLBACK_STUN_SERVERS: RTCIceServer[] = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
];

/** Env-configured TURN (operator-supplied; see .env.example). */
export const getEnvIceServers = (env: {
  VITE_TURN_URLS?: string;
  VITE_TURN_USERNAME?: string;
  VITE_TURN_CREDENTIAL?: string;
} = clientEnv): RTCIceServer[] => {
  const servers = [...FALLBACK_STUN_SERVERS];
  const urls = (env.VITE_TURN_URLS ?? '')
    .split(',')
    .map((u) => u.trim())
    .filter(Boolean);
  if (urls.length === 0) return servers;
  const turn: RTCIceServer = { urls };
  if (env.VITE_TURN_USERNAME?.trim()) turn.username = env.VITE_TURN_USERNAME.trim();
  if (env.VITE_TURN_CREDENTIAL?.trim()) turn.credential = env.VITE_TURN_CREDENTIAL.trim();
  servers.push(turn);
  return servers;
};

let cachedIceServers: RTCIceServer[] | null = null;

/**
 * The ICE servers to offer/answer with. Prefers the server-issued list
 * (time-limited TURN credentials when the operator configured a TURN
 * server); falls back to env/STUN when the request fails. Cached for the
 * session — TURN credentials are minted for 24h, re-fetching per guest
 * would only churn.
 */
export const getIceServers = async (inviteToken?: string): Promise<RTCIceServer[]> => {
  if (cachedIceServers) return cachedIceServers;
  try {
    const query = inviteToken ? `?invite=${encodeURIComponent(inviteToken)}` : '';
    const res = await fetch(buildApiUrl(`/api/rtc/ice-servers${query}`));
    if (res.ok) {
      const data = (await res.json()) as { iceServers?: RTCIceServer[] };
      if (Array.isArray(data.iceServers) && data.iceServers.length > 0) {
        cachedIceServers = data.iceServers;
        return cachedIceServers;
      }
    }
  } catch {
    // Offline / dev server down — fall through to env/STUN.
  }
  cachedIceServers = getEnvIceServers();
  return cachedIceServers;
};

/** Test hook: forget the cached server list. */
export const __resetIceServerCache = () => {
  cachedIceServers = null;
};

// ── connection quality ───────────────────────────────────────────────────

export type ConnectionQualityLevel = 'excellent' | 'good' | 'fair' | 'poor' | 'offline';

export interface ConnectionQuality {
  /** 0–100. 0 means no usable stats / disconnected. */
  score: number;
  level: ConnectionQualityLevel;
  /** Round-trip time in ms, when the stats reported one. */
  rttMs?: number;
  /** Jitter in ms, when the stats reported one. */
  jitterMs?: number;
  /** Share of packets lost, 0–1, when the stats reported packet counts. */
  lossRatio?: number;
  /** Inbound video bitrate in kbps, when the stats reported byte counts. */
  bitrateKbps?: number;
  /** True when the transport is down (ice state failed/disconnected/closed). */
  offline: boolean;
}

export interface PeerStatsSnapshot {
  /** ICE connection state, when known. */
  iceState?: string;
  rttMs?: number;
  jitterMs?: number;
  packetsLost?: number;
  packetsReceived?: number;
  /** Bytes received since the last snapshot (delta), when tracked. */
  bytesReceivedDelta?: number;
  /** Seconds since the last snapshot (delta window). */
  deltaSeconds?: number;
}

const levelForScore = (score: number, offline: boolean): ConnectionQualityLevel => {
  // Offline is a transport state, not a score: a connected peer with
  // terrible metrics scores 0 and is 'poor', never 'offline'.
  if (offline) return 'offline';
  if (score >= 80) return 'excellent';
  if (score >= 60) return 'good';
  if (score >= 35) return 'fair';
  return 'poor';
};

/**
 * Collapse one getStats snapshot into a quality score.
 *
 * Scoring (each term 0–1, weighted): RTT ≤ 150ms is full marks, 600ms+
 * is zero; jitter ≤ 30ms full, 150ms+ zero; loss ≤ 1% full, 10%+ zero.
 * Missing metrics are skipped (the score averages only what was seen)
 * so a peer that reports partial stats is not punished for the gaps.
 */
export const deriveConnectionQuality = (snapshot: PeerStatsSnapshot): ConnectionQuality => {
  const offline =
    snapshot.iceState === 'failed' ||
    snapshot.iceState === 'disconnected' ||
    snapshot.iceState === 'closed';
  if (offline) return { score: 0, level: 'offline', offline: true };

  const terms: number[] = [];
  let rttMs: number | undefined;
  let jitterMs: number | undefined;
  let lossRatio: number | undefined;
  let bitrateKbps: number | undefined;

  if (typeof snapshot.rttMs === 'number' && Number.isFinite(snapshot.rttMs)) {
    rttMs = Math.max(0, snapshot.rttMs);
    terms.push(Math.max(0, Math.min(1, 1 - (rttMs - 150) / 450)));
  }
  if (typeof snapshot.jitterMs === 'number' && Number.isFinite(snapshot.jitterMs)) {
    jitterMs = Math.max(0, snapshot.jitterMs);
    terms.push(Math.max(0, Math.min(1, 1 - (jitterMs - 30) / 120)));
  }
  if (
    typeof snapshot.packetsLost === 'number' &&
    typeof snapshot.packetsReceived === 'number' &&
    snapshot.packetsReceived + snapshot.packetsLost > 0
  ) {
    lossRatio = snapshot.packetsLost / (snapshot.packetsReceived + snapshot.packetsLost);
    terms.push(Math.max(0, Math.min(1, 1 - (lossRatio - 0.01) / 0.09)));
  }
  if (
    typeof snapshot.bytesReceivedDelta === 'number' &&
    typeof snapshot.deltaSeconds === 'number' &&
    snapshot.deltaSeconds > 0
  ) {
    bitrateKbps = Math.max(0, (snapshot.bytesReceivedDelta * 8) / snapshot.deltaSeconds / 1000);
  }

  const score =
    terms.length === 0
      ? 50 // Connected but no usable stats yet — neither good nor bad.
      : Math.round((terms.reduce((a, b) => a + b, 0) / terms.length) * 100);
  return { score, level: levelForScore(score, false), rttMs, jitterMs, lossRatio, bitrateKbps, offline: false };
};

/**
 * Pull the fields `deriveConnectionQuality` needs out of a live
 * RTCStatsReport. Accepts the real report or any iterable of
 * `{ type, ... }` entries (tests pass plain arrays).
 */
export const summarizePeerStats = (
  report: Iterable<Record<string, unknown>>,
  previousBytesReceived?: number,
  deltaSeconds?: number,
): PeerStatsSnapshot => {
  const snapshot: PeerStatsSnapshot = {};
  let bytesReceived: number | undefined;
  for (const entry of report) {
    if (entry.type === 'candidate-pair' && (entry as { state?: string }).state === 'succeeded') {
      const rtt = (entry as { currentRoundTripTime?: number }).currentRoundTripTime;
      if (typeof rtt === 'number') snapshot.rttMs = rtt * 1000;
    }
    if (entry.type === 'inbound-rtp') {
      const jitter = (entry as { jitter?: number }).jitter;
      if (typeof jitter === 'number') snapshot.jitterMs = jitter * 1000;
      const lost = (entry as { packetsLost?: number }).packetsLost;
      const received = (entry as { packetsReceived?: number }).packetsReceived;
      if (typeof lost === 'number') snapshot.packetsLost = (snapshot.packetsLost ?? 0) + lost;
      if (typeof received === 'number') snapshot.packetsReceived = (snapshot.packetsReceived ?? 0) + received;
      const bytes = (entry as { bytesReceived?: number }).bytesReceived;
      if (typeof bytes === 'number') bytesReceived = (bytesReceived ?? 0) + bytes;
    }
  }
  if (
    typeof bytesReceived === 'number' &&
    typeof previousBytesReceived === 'number' &&
    typeof deltaSeconds === 'number'
  ) {
    snapshot.bytesReceivedDelta = Math.max(0, bytesReceived - previousBytesReceived);
    snapshot.deltaSeconds = deltaSeconds;
  }
  return snapshot;
};
