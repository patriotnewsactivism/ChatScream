// @vitest-environment node
/**
 * Unit tests for the item 16 cost-optimization modules: shared encode
 * grouping / tee args / hardware selection (server/services/sharedEncode.js),
 * the relay usage meter (server/services/relayUsage.js), the abandoned-
 * worker reaper policy (server/services/workerReaper.js), and the
 * per-customer relay ledger merge (server/commercial/cloudUsage.js).
 * Pure logic only — no FFmpeg, no network, no database.
 */
import { describe, expect, it } from 'vitest';
import {
  groupDestinationsForSharedEncode,
  encodeProcessCount,
  buildSharedEncodeArgs,
  createTeeMonitor,
  parseHardwareEncoders,
  probeHardwareEncoders,
  selectVideoEncoder,
  escapeTeeUrl,
  DEFAULT_SHARED_ENCODE_BITRATE_KBPS,
} from '../services/sharedEncode.js';
import {
  createSessionMeter,
  estimateUsageCost,
  summarizeUsageRecords,
  hasBillableUsage,
} from '../services/relayUsage.js';
import {
  assessSession,
  reaperPolicyFromEnv,
  REAPER_DEFAULTS,
} from '../services/workerReaper.js';
import { mergeRelaySession } from '../commercial/cloudUsage.js';

const dest = (overrides = {}) => ({
  id: 'd1',
  platform: 'YouTube',
  name: 'YouTube',
  streamKey: 'key-1',
  serverUrl: 'rtmp://a.rtmp.youtube.com/live2',
  ...overrides,
});

describe('sharedEncode grouping', () => {
  it('groups YouTube, Twitch, Facebook and TikTok into one encode', () => {
    const groups = groupDestinationsForSharedEncode([
      dest({ id: 'yt' }),
      dest({ id: 'tw', platform: 'Twitch', name: 'Twitch', serverUrl: 'rtmp://live.twitch.tv/app' }),
      dest({ id: 'fb', platform: 'Facebook', name: 'Facebook', serverUrl: 'rtmp://live-api-s.facebook.com/rtmp' }),
      dest({ id: 'tt', platform: 'TikTok', name: 'TikTok', serverUrl: 'rtmp://push.tiktok.com/live' }),
    ]);
    expect(groups).toHaveLength(1);
    expect(groups[0].destinations.map((d) => d.id)).toEqual(['yt', 'tw', 'fb', 'tt']);
    expect(groups[0].videoBitrateKbps).toBe(8000);
    expect(encodeProcessCount([dest({ id: 'a' }), dest({ id: 'b', platform: 'Twitch' })])).toBe(1);
  });

  it('splits a destination with a different codec into its own group', () => {
    const groups = groupDestinationsForSharedEncode([
      dest({ id: 'yt' }),
      dest({ id: 'av1', format: { videoCodec: 'av1' } }),
    ]);
    expect(groups).toHaveLength(2);
    expect(groups.map((g) => g.key).sort()).toEqual(['av1/aac/flv', 'h264/aac/flv']);
  });

  it('encodes a group at the lowest bitrate cap in the group', () => {
    const groups = groupDestinationsForSharedEncode([
      dest({ id: 'yt' }),
      dest({ id: 'slow', platform: 'Custom RTMP', format: { maxVideoBitrateKbps: 800 } }),
    ]);
    expect(groups).toHaveLength(1);
    expect(groups[0].videoBitrateKbps).toBe(800);
  });

  it('ignores non-object entries and returns no groups for an empty list', () => {
    expect(groupDestinationsForSharedEncode([null, undefined, dest({ id: 'a' })])).toHaveLength(1);
    expect(groupDestinationsForSharedEncode([])).toEqual([]);
  });
});

describe('buildSharedEncodeArgs', () => {
  it('builds one encode with a tee of onfail=ignore slaves', () => {
    const args = buildSharedEncodeArgs({
      outputs: [
        { url: 'rtmp://a.example.com/live/key1', destId: 'd1' },
        { url: 'rtmp://b.example.com/live/key2', destId: 'd2' },
      ],
      videoBitrateKbps: 4500,
      encoder: 'libx264',
    });
    expect(args).toContain('-f');
    expect(args).toContain('tee');
    expect(args).toContain('-c:v');
    expect(args).toContain('libx264');
    const tee = args[args.length - 1];
    expect(tee).toBe(
      '[f=flv:onfail=ignore]rtmp://a.example.com/live/key1|[f=flv:onfail=ignore]rtmp://b.example.com/live/key2',
    );
    expect(args).toContain('4500k');
    expect(args).toContain('9000k');
  });

  it('uses the hardware encoder args when selected', () => {
    const args = buildSharedEncodeArgs({
      outputs: [{ url: 'rtmp://a.example.com/live/key1', destId: 'd1' }],
      videoBitrateKbps: 6000,
      encoder: 'h264_nvenc',
    });
    expect(args).toContain('h264_nvenc');
    expect(args).toContain('p4');
    expect(args).not.toContain('veryfast');
  });

  it('throws with no outputs and defaults the bitrate', () => {
    expect(() => buildSharedEncodeArgs({ outputs: [] })).toThrow();
    const args = buildSharedEncodeArgs({
      outputs: [{ url: 'rtmp://a.example.com/live/key1', destId: 'd1' }],
    });
    expect(args).toContain(`${DEFAULT_SHARED_ENCODE_BITRATE_KBPS}k`);
  });

  it('refuses codecs the FLV muxer cannot carry instead of encoding the wrong format', () => {
    expect(() =>
      buildSharedEncodeArgs({
        outputs: [{ url: 'rtmp://a.example.com/live/k', destId: 'd1' }],
        videoCodec: 'av1',
      }),
    ).toThrow(/Unsupported shared-encode video codec/);
    expect(() =>
      buildSharedEncodeArgs({
        outputs: [{ url: 'rtmp://a.example.com/live/k', destId: 'd1' }],
        audioCodec: 'opus',
      }),
    ).toThrow(/Unsupported shared-encode audio codec/);
  });

  it('escapes tee delimiters in URLs', () => {
    expect(escapeTeeUrl('rtmp://a.example.com/live/key|1')).toBe('rtmp://a.example.com/live/key\\|1');
    const args = buildSharedEncodeArgs({
      outputs: [{ url: 'rtmp://a.example.com/live/key|1', destId: 'd1' }],
      videoBitrateKbps: 1000,
    });
    expect(args[args.length - 1]).toContain('key\\|1');
  });
});

describe('createTeeMonitor', () => {
  const urls = ['rtmp://a.example.com/live/key1', 'rtmp://b.example.com/live/key2'];

  it('reports a slave that fails to open, then connects the rest', () => {
    const monitor = createTeeMonitor(urls);
    const failed = monitor.feed("  [tee @ 0x123] Slave 'rtmp://b.example.com/live/key2': error opening: Connection refused");
    expect(failed).toEqual([
      { type: 'slave_failed', destUrl: urls[1], reason: 'Connection refused' },
    ]);
    const opened = monitor.feed("Output #0, tee, to '[f=flv]rtmp://a.example.com/live/key1|[f=flv]rtmp://b.example.com/live/key2':");
    expect(opened).toEqual([{ type: 'slave_connected', destUrl: urls[0] }]);
    expect(monitor.failedIndexes()).toEqual([1]);
    expect(monitor.connectedIndexes()).toEqual([0]);
  });

  it('reports a mid-stream slave failure by index', () => {
    const monitor = createTeeMonitor(urls);
    monitor.feed("Output #0, tee, to '[f=flv]rtmp://a.example.com/live/key1|[f=flv]rtmp://b.example.com/live/key2':");
    expect(monitor.connectedIndexes()).toEqual([0, 1]);
    const failed = monitor.feed('[tee @ 0x123] Slave muxer #0 failed: Connection reset by peer, continuing with 1/2 slaves.');
    expect(failed).toEqual([
      { type: 'slave_failed', destUrl: urls[0], reason: 'Connection reset by peer' },
    ]);
    // A repeated failure line for the same slave is not reported twice.
    expect(monitor.feed('[tee @ 0x123] Slave muxer #0 failed: Connection reset by peer, continuing with 1/2 slaves.')).toEqual([]);
  });

  it('ignores unrelated stderr lines', () => {
    const monitor = createTeeMonitor(urls);
    expect(monitor.feed('[libx264 @ 0x1] using cpu capabilities: AVX2')).toEqual([]);
    expect(monitor.feed('frame=  123 fps=30')).toEqual([]);
  });
});

describe('hardware encoder selection', () => {
  it('parses ffmpeg -encoders output', () => {
    const output = [
      'Encoders:',
      ' V..... libx264             libx264 H.264 / AVC / MPEG-4 AVC / MPEG-4 part 10',
      ' V....D h264_nvenc         NVIDIA NVENC H.264 encoder (codec h264)',
      ' V..... h264_qsv           H.264 / AVC / MPEG-4 AVC / MPEG-4 part 10 (Intel Quick Sync Video acceleration)',
      ' A..... aac                AAC (Advanced Audio Coding)',
    ].join('\n');
    expect(parseHardwareEncoders(output)).toEqual(['h264_nvenc', 'h264_qsv']);
    expect(parseHardwareEncoders('')).toEqual([]);
  });

  it('stays on libx264 when no hardware encoder works', () => {
    const choice = selectVideoEncoder({ availableHardwareEncoders: [], encodeCount: 4, videoBitrateKbps: 8000 });
    expect(choice.encoder).toBe('libx264');
    expect(choice.hardware).toBe(false);
  });

  it('uses hardware for multiple concurrent encodes in auto mode', () => {
    const choice = selectVideoEncoder({
      availableHardwareEncoders: ['h264_nvenc'],
      encodeCount: 2,
      videoBitrateKbps: 2500,
    });
    expect(choice.encoder).toBe('h264_nvenc');
    expect(choice.hardware).toBe(true);
  });

  it('uses hardware for a single high-bitrate encode in auto mode', () => {
    const choice = selectVideoEncoder({
      availableHardwareEncoders: ['h264_vaapi'],
      encodeCount: 1,
      videoBitrateKbps: 8000,
    });
    expect(choice.encoder).toBe('h264_vaapi');
  });

  it('keeps a single low-bitrate encode on software in auto mode', () => {
    const choice = selectVideoEncoder({
      availableHardwareEncoders: ['h264_nvenc'],
      encodeCount: 1,
      videoBitrateKbps: 2500,
    });
    expect(choice.encoder).toBe('libx264');
    expect(choice.hardware).toBe(false);
  });

  it('honours an explicit hardware / software preference', () => {
    expect(
      selectVideoEncoder({ availableHardwareEncoders: ['h264_nvenc'], encodeCount: 1, videoBitrateKbps: 1000, preference: 'hardware' }).encoder,
    ).toBe('h264_nvenc');
    expect(
      selectVideoEncoder({ availableHardwareEncoders: ['h264_nvenc'], encodeCount: 4, videoBitrateKbps: 8000, preference: 'software' }).encoder,
    ).toBe('libx264');
    expect(
      selectVideoEncoder({ availableHardwareEncoders: ['h264_nvenc'], encodeCount: 4, preference: 'off' }).encoder,
    ).toBe('libx264');
  });

  it('probe verifies encoders with a real encode, not just a listing', async () => {
    const encodersOutput = [
      ' V....D h264_nvenc         NVIDIA NVENC H.264 encoder',
      ' V..... h264_qsv           Intel Quick Sync Video acceleration',
    ].join('\n');
    const stubExecFile = (cmd, args, _options, callback) => {
      if (args.includes('-encoders')) {
        callback(null, encodersOutput);
        return;
      }
      // h264_nvenc works; h264_qsv is listed but fails the test encode.
      const encoder = args[args.indexOf('-c:v') + 1];
      if (encoder === 'h264_nvenc') callback(null, '');
      else callback(new Error('encoder not available'));
    };
    await expect(probeHardwareEncoders({ execFile: stubExecFile })).resolves.toEqual(['h264_nvenc']);
  });

  it('probe returns no encoders when ffmpeg is missing', async () => {
    const stubExecFile = (_cmd, _args, _options, callback) => {
      callback(new Error('spawn ffmpeg ENOENT'));
    };
    await expect(probeHardwareEncoders({ execFile: stubExecFile })).resolves.toEqual([]);
  });
});

describe('relayUsage meter', () => {
  it('meters ingest, per-destination egress, encode and standby time', () => {
    const meter = createSessionMeter({ sessionId: 'relay_1', userId: 'user-1', startedAt: 1000 });
    meter.addIngest(1000);
    meter.addIngest(500);
    meter.noteEncodeStart('d1', 1000);
    meter.noteEncodeStart('d2', 1000);
    meter.addEgress('d1', 1000);
    meter.addEgress('d2', 1000);
    meter.addEgress('d2', 500);
    meter.noteStandbyStart(2000);
    meter.noteStandbyEnd(5000);
    meter.addRecordingBytes(4096);
    meter.addDroppedChunks(2);
    const record = meter.snapshot(11000);
    expect(record.sessionId).toBe('relay_1');
    expect(record.ingestBytes).toBe(1500);
    expect(record.egressBytes).toBe(2500);
    expect(record.egressBytesByDestination).toEqual({ d1: 1000, d2: 1500 });
    expect(record.encodeSeconds).toBe(20);
    expect(record.encodeSecondsByDestination).toEqual({ d1: 10, d2: 10 });
    expect(record.standbySeconds).toBe(3);
    expect(record.recordingBytes).toBe(4096);
    expect(record.droppedChunks).toBe(2);
    expect(record.destinationCount).toBe(2);
    expect(record.durationSeconds).toBe(10);
  });

  it('peek reads usage without closing open encodes', () => {
    const meter = createSessionMeter({ sessionId: 'relay_2', userId: 'user-1', startedAt: 0 });
    meter.noteEncodeStart('d1', 0);
    const first = meter.peek(5000);
    expect(first.encodeSeconds).toBe(5);
    const second = meter.peek(8000);
    expect(second.encodeSeconds).toBe(8);
    const closed = meter.snapshot(10000);
    expect(closed.encodeSeconds).toBe(10);
  });

  it('prices a record from the configured rates', () => {
    const cost = estimateUsageCost(
      { egressBytes: 1024 * 1024 * 1024, encodeSeconds: 3600, standbySeconds: 600, recordingBytes: 0 },
      { egressPerGbUsd: 0.09, encodePerMinuteUsd: 0.003, standbyPerMinuteUsd: 0.0015, storagePerGbMonthUsd: 0.023 },
    );
    expect(cost.estimated).toBe(true);
    expect(cost.lineItems.egressUsd).toBeCloseTo(0.09, 6);
    expect(cost.lineItems.encodeUsd).toBeCloseTo(0.18, 6);
    expect(cost.lineItems.standbyUsd).toBeCloseTo(0.015, 6);
    expect(cost.totalUsd).toBeCloseTo(0.285, 6);
    expect(estimateUsageCost({}).totalUsd).toBe(0);
  });

  it('rolls records up to per-customer totals', () => {
    const totals = summarizeUsageRecords([
      { ingestBytes: 100, egressBytes: 200, encodeSeconds: 60, standbySeconds: 0, recordingBytes: 0, droppedChunks: 1 },
      { ingestBytes: 50, egressBytes: 100, encodeSeconds: 30, standbySeconds: 10, recordingBytes: 500, droppedChunks: 0 },
    ]);
    expect(totals.sessions).toBe(2);
    expect(totals.ingestBytes).toBe(150);
    expect(totals.egressBytes).toBe(300);
    expect(totals.encodeSeconds).toBe(90);
    expect(totals.recordingBytes).toBe(500);
    expect(totals.droppedChunks).toBe(1);
    expect(totals.estimatedCostUsd).toBeGreaterThan(0);
    expect(summarizeUsageRecords([]).sessions).toBe(0);
  });

  it('only sessions that consumed something are billable', () => {
    expect(hasBillableUsage({ ingestBytes: 0, egressBytes: 0, encodeSeconds: 0, standbySeconds: 0, recordingBytes: 0 })).toBe(false);
    expect(hasBillableUsage({ ingestBytes: 1, egressBytes: 0, encodeSeconds: 0, standbySeconds: 0, recordingBytes: 0 })).toBe(true);
  });
});

describe('workerReaper policy', () => {
  const base = {
    createdAt: 0,
    hadConnection: true,
    hasSocket: true,
    lastIngestAt: 0,
    standbyActive: false,
    standbySince: null,
    liveProcCount: 1,
  };

  it('keeps a live broadcast with flowing media', () => {
    expect(assessSession({ ...base, lastIngestAt: 590000 }, 600000, REAPER_DEFAULTS).action).toBe('keep');
  });

  it('terminates a session nobody ever attached to', () => {
    const verdict = assessSession(
      { ...base, hadConnection: false, hasSocket: false, lastIngestAt: null, liveProcCount: 0 },
      REAPER_DEFAULTS.unattachedTtlMs,
      REAPER_DEFAULTS,
    );
    expect(verdict.action).toBe('terminate');
    expect(verdict.reason).toBe('never_attached');
    expect(
      assessSession(
        { ...base, hadConnection: false, hasSocket: false, lastIngestAt: null, liveProcCount: 0 },
        REAPER_DEFAULTS.unattachedTtlMs - 1,
        REAPER_DEFAULTS,
      ).action,
    ).toBe('keep');
  });

  it('terminates an attached session with no ingest for the idle window', () => {
    const verdict = assessSession(
      { ...base, lastIngestAt: 0 },
      REAPER_DEFAULTS.ingestIdleMs,
      REAPER_DEFAULTS,
    );
    expect(verdict.action).toBe('terminate');
    expect(verdict.reason).toBe('ingest_idle');
  });

  it('does not reap an idle session with no live processes (nothing burning)', () => {
    expect(
      assessSession({ ...base, lastIngestAt: 0, liveProcCount: 0 }, REAPER_DEFAULTS.ingestIdleMs, REAPER_DEFAULTS).action,
    ).toBe('keep');
  });

  it('terminates a standby slate abandoned past the window', () => {
    const verdict = assessSession(
      { ...base, standbyActive: true, standbySince: 0, lastIngestAt: 0, liveProcCount: 1 },
      REAPER_DEFAULTS.standbyMaxMs,
      REAPER_DEFAULTS,
    );
    expect(verdict.action).toBe('terminate');
    expect(verdict.reason).toBe('standby_abandoned');
  });

  it('terminates a session past the lifetime cap even while live', () => {
    const verdict = assessSession(
      { ...base, lastIngestAt: REAPER_DEFAULTS.maxSessionMs - 1000 },
      REAPER_DEFAULTS.maxSessionMs,
      REAPER_DEFAULTS,
    );
    expect(verdict.action).toBe('terminate');
    expect(verdict.reason).toBe('max_lifetime_exceeded');
  });

  it('reads policy from env with defaults for invalid values', () => {
    const policy = reaperPolicyFromEnv({
      RELAY_UNATTACHED_SESSION_TTL_MS: '60000',
      RELAY_INGEST_IDLE_MS: 'not-a-number',
      RELAY_MAX_SESSION_MS: '-5',
    });
    expect(policy.unattachedTtlMs).toBe(60000);
    expect(policy.ingestIdleMs).toBe(REAPER_DEFAULTS.ingestIdleMs);
    expect(policy.maxSessionMs).toBe(REAPER_DEFAULTS.maxSessionMs);
  });
});

describe('mergeRelaySession (per-customer ledger)', () => {
  const usage = {
    periodKey: 'calendar:2026-12',
    relaySessions: [],
    relayIngestBytes: 0,
    relayEgressBytes: 0,
    relayEncodeSeconds: 0,
    relayStandbySeconds: 0,
    relayRecordingBytes: 0,
    relaySessionsCount: 0,
    relayEstimatedCostUsd: 0,
  };
  const session = {
    sessionId: 'relay_abc',
    startedAt: new Date(1000).toISOString(),
    endedAt: new Date(61000).toISOString(),
    durationSeconds: 60,
    ingestBytes: 1000,
    egressBytes: 3000,
    encodeSeconds: 120,
    standbySeconds: 0,
    recordingBytes: 5000,
    droppedChunks: 0,
    destinationCount: 3,
    sharedEncode: true,
    encoder: 'libx264',
    estimatedCost: { totalUsd: 0.05 },
  };

  it('aggregates one session into the ledger', () => {
    const { usage: next, recorded } = mergeRelaySession(usage, session);
    expect(recorded).toBe(true);
    expect(next.relaySessions).toHaveLength(1);
    expect(next.relaySessionsCount).toBe(1);
    expect(next.relayIngestBytes).toBe(1000);
    expect(next.relayEgressBytes).toBe(3000);
    expect(next.relayEncodeSeconds).toBe(120);
    expect(next.relayRecordingBytes).toBe(5000);
    expect(next.relayEstimatedCostUsd).toBeCloseTo(0.05, 6);
    expect(next.relaySessions[0].sessionId).toBe('relay_abc');
  });

  it('is idempotent on a retried report', () => {
    const first = mergeRelaySession(usage, session);
    const second = mergeRelaySession(first.usage, session);
    expect(second.recorded).toBe(false);
    expect(second.duplicate).toBe(true);
    expect(second.usage.relaySessionsCount).toBe(1);
    expect(second.usage.relayEgressBytes).toBe(3000);
  });

  it('sanitizes negative and non-finite values', () => {
    const { usage: next, recorded } = mergeRelaySession(usage, {
      ...session,
      sessionId: 'relay_neg',
      ingestBytes: -5,
      egressBytes: Number.NaN,
      encodeSeconds: Infinity,
    });
    expect(recorded).toBe(true);
    const entry = next.relaySessions.find((item) => item.sessionId === 'relay_neg');
    expect(entry.ingestBytes).toBe(0);
    expect(entry.egressBytes).toBe(0);
    expect(entry.encodeSeconds).toBe(0);
  });

  it('refuses a record with no session id', () => {
    const { recorded } = mergeRelaySession(usage, { ...session, sessionId: '' });
    expect(recorded).toBe(false);
  });
});
