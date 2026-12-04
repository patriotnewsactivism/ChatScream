import { describe, expect, it } from 'vitest';
import {
  deriveConnectionQuality,
  getEnvIceServers,
  summarizePeerStats,
} from '../rtcConfig';

describe('deriveConnectionQuality', () => {
  it('scores a clean connection as excellent', () => {
    const q = deriveConnectionQuality({ rttMs: 45, jitterMs: 4, packetsLost: 0, packetsReceived: 1000 });
    expect(q.level).toBe('excellent');
    expect(q.score).toBeGreaterThanOrEqual(90);
    expect(q.rttMs).toBe(45);
    expect(q.lossRatio).toBe(0);
    expect(q.offline).toBe(false);
  });

  it('scores a congested connection as poor', () => {
    const q = deriveConnectionQuality({ rttMs: 800, jitterMs: 200, packetsLost: 200, packetsReceived: 800 });
    expect(q.level).toBe('poor');
    expect(q.score).toBeLessThan(35);
  });

  it('reports failed/disconnected transports as offline with score 0', () => {
    for (const iceState of ['failed', 'disconnected', 'closed']) {
      const q = deriveConnectionQuality({ iceState, rttMs: 40 });
      expect(q.level).toBe('offline');
      expect(q.score).toBe(0);
      expect(q.offline).toBe(true);
    }
  });

  it('gives a neutral score when connected but no stats arrived yet', () => {
    const q = deriveConnectionQuality({});
    expect(q.score).toBe(50);
    expect(q.level).toBe('fair');
    expect(q.offline).toBe(false);
  });

  it('derives bitrate from the byte delta between polls', () => {
    const q = deriveConnectionQuality({ bytesReceivedDelta: 250_000, deltaSeconds: 2 });
    expect(q.bitrateKbps).toBe(1000);
  });
});

describe('summarizePeerStats', () => {
  it('pulls RTT, jitter and loss out of a stats report', () => {
    const report = [
      { type: 'candidate-pair', state: 'succeeded', currentRoundTripTime: 0.12 },
      {
        type: 'inbound-rtp',
        jitter: 0.008,
        packetsLost: 3,
        packetsReceived: 997,
        bytesReceived: 500_000,
      },
    ];
    const snapshot = summarizePeerStats(report, 250_000, 2);
    expect(snapshot.rttMs).toBeCloseTo(120);
    expect(snapshot.jitterMs).toBeCloseTo(8);
    expect(snapshot.packetsLost).toBe(3);
    expect(snapshot.packetsReceived).toBe(997);
    expect(snapshot.bytesReceivedDelta).toBe(250_000);
    expect(snapshot.deltaSeconds).toBe(2);
  });

  it('ignores non-succeeded candidate pairs and empty reports', () => {
    expect(summarizePeerStats([{ type: 'candidate-pair', state: 'in-progress', currentRoundTripTime: 0.5 }])).toEqual({});
    expect(summarizePeerStats([])).toEqual({});
  });
});

describe('getEnvIceServers', () => {
  it('returns STUN-only when no TURN is configured', () => {
    const servers = getEnvIceServers({});
    expect(servers).toHaveLength(2);
    expect(servers.every((s) => String(s.urls).startsWith('stun:'))).toBe(true);
  });

  it('appends TURN servers from env, splitting comma-separated URLs', () => {
    const servers = getEnvIceServers({
      VITE_TURN_URLS: 'turn:turn.example.test:3478, turns:turn.example.test:5349',
      VITE_TURN_USERNAME: 'user',
      VITE_TURN_CREDENTIAL: 'secret',
    });
    expect(servers).toHaveLength(3);
    const turn = servers[2];
    expect(turn.urls).toEqual(['turn:turn.example.test:3478', 'turns:turn.example.test:5349']);
    expect(turn.username).toBe('user');
    expect(turn.credential).toBe('secret');
  });
});
