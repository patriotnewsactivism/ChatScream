/**
 * sharedEncode — encode once, distribute to many destinations
 * (ChatScream Assembly Bible, Phase 4 item 16: cloud cost optimization).
 *
 * The live relay historically spawned one libx264 FFmpeg process per
 * destination, re-encoding the same feed N times. When several
 * destinations accept the same format (H.264 video + AAC audio in FLV
 * over RTMP — which YouTube, Twitch, Facebook and TikTok all do), one
 * encode can feed them all through FFmpeg's `tee` muxer: a single
 * encode process with one RTMP output per destination.
 *
 * Fault isolation is preserved, not assumed: every tee slave carries
 * `onfail=ignore`, so one dead destination never kills the shared
 * encode or the other outputs, and the relay parses the tee muxer's
 * stderr to learn per-destination which slave failed (see
 * createTeeMonitor). A destination whose format requirements differ
 * (different codec, or a lower bitrate cap) never joins the group — it
 * keeps its own encode process.
 *
 * Hardware acceleration is a separate, economic decision (see
 * selectVideoEncoder): a hardware encoder is used only when it is
 * actually present (verified by a real encode, not by listing
 * encoders) and when the workload justifies it.
 *
 * Pure logic, no I/O, except probeHardwareEncoders (one ffmpeg call,
 * injectable for tests). The relay (server/relay.js) owns process
 * management; this module only decides grouping, arguments and
 * encoder choice.
 */

/** Default output bitrate for a shared encode, kbps. Matches the
 *  per-destination path it replaces (server/relay.js buildArgs). */
export const DEFAULT_SHARED_ENCODE_BITRATE_KBPS = 4500;

/**
 * Format a platform requires on its RTMP ingest. Only the fields that
 * decide whether two destinations can share one encode are modelled:
 * video codec, audio codec, container, and the platform's maximum
 * accepted video bitrate. Everything else (resolution, frame rate) is
 * the director's single program feed, identical for every destination.
 */
export const PLATFORM_FORMATS = Object.freeze({
  youtube: Object.freeze({
    videoCodec: 'h264',
    audioCodec: 'aac',
    container: 'flv',
    maxVideoBitrateKbps: 51000,
  }),
  twitch: Object.freeze({
    videoCodec: 'h264',
    audioCodec: 'aac',
    container: 'flv',
    maxVideoBitrateKbps: 8000,
  }),
  facebook: Object.freeze({
    videoCodec: 'h264',
    audioCodec: 'aac',
    container: 'flv',
    maxVideoBitrateKbps: 8000,
  }),
  tiktok: Object.freeze({
    videoCodec: 'h264',
    audioCodec: 'aac',
    container: 'flv',
    maxVideoBitrateKbps: 8000,
  }),
  /** Unknown / custom RTMP ingest: assume the common FLV profile. */
  custom: Object.freeze({
    videoCodec: 'h264',
    audioCodec: 'aac',
    container: 'flv',
    maxVideoBitrateKbps: 20000,
  }),
});

/** Hardware H.264 encoders, in preference order. */
export const HARDWARE_ENCODERS = Object.freeze(['h264_nvenc', 'h264_qsv', 'h264_vaapi']);

/** A destination may declare a stricter format than its platform
 *  default (e.g. a custom ingest that only takes 800 kbps). */
const normalizeFormatOverride = (dest) => {
  const format = dest?.format && typeof dest.format === 'object' ? dest.format : {};
  const out = {};
  if (typeof format.videoCodec === 'string' && format.videoCodec.trim()) {
    out.videoCodec = format.videoCodec.trim().toLowerCase();
  }
  if (typeof format.audioCodec === 'string' && format.audioCodec.trim()) {
    out.audioCodec = format.audioCodec.trim().toLowerCase();
  }
  if (typeof format.container === 'string' && format.container.trim()) {
    out.container = format.container.trim().toLowerCase();
  }
  const cap = Number(format.maxVideoBitrateKbps);
  if (Number.isFinite(cap) && cap > 0) out.maxVideoBitrateKbps = Math.floor(cap);
  return out;
};

const platformKey = (dest) => {
  const name = String(dest?.platform || dest?.name || '').toLowerCase();
  if (name.includes('youtube') || name.includes('youtu')) return 'youtube';
  if (name.includes('twitch')) return 'twitch';
  if (name.includes('facebook') || name.includes('fb')) return 'facebook';
  if (name.includes('tiktok')) return 'tiktok';
  return 'custom';
};

/** The format a destination requires: platform default, narrowed by
 *  any explicit per-destination override. */
export const formatForDestination = (dest) => {
  const base = PLATFORM_FORMATS[platformKey(dest)];
  return { ...base, ...normalizeFormatOverride(dest) };
};

/** Two destinations share an encode only when codec pair + container
 *  match. Bitrate caps do NOT split a group: the group encodes at the
 *  lowest cap in the group, which every member accepts. */
export const formatKeyForDestination = (dest) => {
  const format = formatForDestination(dest);
  return `${format.videoCodec}/${format.audioCodec}/${format.container}`;
};

/**
 * Group destinations into shared-encode groups. Returns one group per
 * distinct format key, each with the destinations that can share one
 * encode and the bitrate the group must encode at (the lowest cap in
 * the group, so no member is fed more than it accepts). Input order is
 * preserved inside each group; groups are returned in first-seen order.
 */
export const groupDestinationsForSharedEncode = (destinations) => {
  const list = Array.isArray(destinations) ? destinations : [];
  const groups = new Map();
  for (const dest of list) {
    if (!dest || typeof dest !== 'object') continue;
    const key = formatKeyForDestination(dest);
    let group = groups.get(key);
    if (!group) {
      const format = formatForDestination(dest);
      group = {
        key,
        videoCodec: format.videoCodec,
        audioCodec: format.audioCodec,
        container: format.container,
        videoBitrateKbps: format.maxVideoBitrateKbps,
        destinations: [],
      };
      groups.set(key, group);
    }
    group.destinations.push(dest);
    group.videoBitrateKbps = Math.min(
      group.videoBitrateKbps,
      formatForDestination(dest).maxVideoBitrateKbps,
    );
  }
  return [...groups.values()];
};

/** How many encode processes a destination list needs: one per group. */
export const encodeProcessCount = (destinations) =>
  groupDestinationsForSharedEncode(destinations).length;

/**
 * Parse `ffmpeg -encoders` output into the hardware H.264 encoders it
 * lists. Listing is NOT proof the encoder works (a driver-less box
 * lists h264_nvenc) — probeHardwareEncoders verifies with a real
 * encode. This parser exists so the probe result can be unit-tested
 * without spawning FFmpeg.
 */
export const parseHardwareEncoders = (encodersOutput) => {
  const text = String(encodersOutput || '');
  return HARDWARE_ENCODERS.filter((encoder) => {
    const pattern = new RegExp(`^\\s*V[^\\n]*?\\b${encoder.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'm');
    return pattern.test(text);
  });
};

/**
 * Verify which hardware H.264 encoders actually work by running a
 * 0.1 s test encode into the null muxer for each listed encoder.
 * Never throws: an ffmpeg failure, a timeout, or a missing binary all
 * mean "no working hardware encoder". `execFile` is injectable for
 * tests; it must behave like node:child_process execFile (callback
 * style) or return a promise.
 */
export const probeHardwareEncoders = async ({ execFile, timeoutMs = 8000 } = {}) => {
  const { execFile: nodeExecFile } = await import('node:child_process');
  const run = execFile || nodeExecFile;
  let listed;
  try {
    listed = await new Promise((resolve, reject) => {
      run('ffmpeg', ['-hide_banner', '-encoders'], { timeout: timeoutMs }, (error, stdout) => {
        if (error) reject(error);
        else resolve(String(stdout || ''));
      });
    });
  } catch {
    return [];
  }
  const candidates = parseHardwareEncoders(listed);
  const working = [];
  for (const encoder of candidates) {
    try {
      await new Promise((resolve, reject) => {
        run(
          'ffmpeg',
          [
            '-hide_banner', '-loglevel', 'error',
            '-f', 'lavfi', '-i', 'nullsrc=s=64x64:r=10',
            '-t', '0.1',
            '-c:v', encoder,
            '-f', 'null', '-',
          ],
          { timeout: timeoutMs },
          (error) => (error ? reject(error) : resolve()),
        );
      });
      working.push(encoder);
    } catch {
      // Listed but unusable on this box (no GPU/driver). Skip it.
    }
  }
  return working;
};

/**
 * Encoder choice, as an economic decision (item 16): hardware
 * acceleration is worth it when there is more than one concurrent
 * encode to move off the CPU, or a single high-bitrate encode, and a
 * working hardware encoder exists. A single low-bitrate software
 * encode is cheaper in complexity than a hardware one.
 *
 * `preference` is the operator's RELAY_HW_ENCODER setting:
 * - 'hardware': use hardware whenever one works, else libx264.
 * - 'software': always libx264.
 * - 'auto' (default): hardware only when economically justified.
 * - 'off': always libx264 (same as 'software').
 *
 * Returns { encoder, hardware, reason } — reason is a human-readable
 * line for the relay log, so an operator can see why the choice was
 * made.
 */
export const selectVideoEncoder = ({
  availableHardwareEncoders = [],
  encodeCount = 1,
  videoBitrateKbps = DEFAULT_SHARED_ENCODE_BITRATE_KBPS,
  preference = 'auto',
} = {}) => {
  const hardware = (Array.isArray(availableHardwareEncoders) ? availableHardwareEncoders : [])
    .filter((name) => HARDWARE_ENCODERS.includes(name));
  const pref = String(preference || 'auto').toLowerCase();
  if (pref === 'software' || pref === 'off') {
    return { encoder: 'libx264', hardware: false, reason: 'operator forced software encoding' };
  }
  if (hardware.length === 0) {
    return { encoder: 'libx264', hardware: false, reason: 'no working hardware encoder on this host' };
  }
  const encoder = hardware[0];
  if (pref === 'hardware') {
    return { encoder, hardware: true, reason: `operator forced hardware encoding (${encoder})` };
  }
  if (encodeCount >= 2) {
    return {
      encoder,
      hardware: true,
      reason: `${encodeCount} concurrent encodes — offloading to ${encoder} saves CPU`,
    };
  }
  if (videoBitrateKbps >= 6000) {
    return {
      encoder,
      hardware: true,
      reason: `high-bitrate encode (${videoBitrateKbps} kbps) — offloading to ${encoder}`,
    };
  }
  return {
    encoder: 'libx264',
    hardware: false,
    reason: 'single low-bitrate encode — software is cheaper than a hardware session',
  };
};

/**
 * Codec + preset arguments for an encoder. libx264's `veryfast` preset
 * is not valid for the hardware encoders, so each gets the preset (if
 * any) its own API accepts. All of them share the low-latency tuning
 * the relay needs.
 */
export const encoderArgs = (encoder) => {
  switch (encoder) {
    case 'h264_nvenc':
      return ['-c:v', 'h264_nvenc', '-preset', 'p4', '-tune', 'll'];
    case 'h264_qsv':
      return ['-c:v', 'h264_qsv', '-preset', 'veryfast'];
    case 'h264_vaapi':
      return ['-c:v', 'h264_vaapi'];
    case 'libx264':
    default:
      return ['-c:v', 'libx264', '-preset', 'veryfast', '-tune', 'zerolatency'];
  }
};

/** Escape a tee slave URL: `|`, `[` and `]` delimit slave specs. */
export const escapeTeeUrl = (url) => String(url || '').replace(/([|[\]])/g, '\\$1');

/**
 * Build one FFmpeg invocation that encodes the ingest once and tees
 * it to every output URL. Each slave carries `onfail=ignore`, so a
 * destination that refuses the connection (or dies mid-stream) is
 * dropped from the tee while the encode and every other destination
 * keep running — that is the fault isolation the spec requires.
 *
 * `outputs` is [{ url, destId }]; destId is only carried for the
 * caller's bookkeeping (stderr mapping), it is not passed to FFmpeg.
 * Bitrate is the group's bitrate (lowest cap in the group).
 *
 * The group's codec pair is honoured, not assumed: an RTMP/FLV
 * output can only carry H.264 video + AAC audio, so any other codec
 * throws instead of silently encoding the wrong format — the caller
 * reports that destination as failed. (AV1 exists in this FFmpeg
 * build, but the FLV muxer cannot carry it.)
 */
export const buildSharedEncodeArgs = ({
  outputs,
  videoBitrateKbps,
  encoder = 'libx264',
  videoCodec = 'h264',
  audioCodec = 'aac',
} = {}) => {
  const list = Array.isArray(outputs) ? outputs : [];
  if (list.length === 0) throw new Error('Shared encode needs at least one output.');
  if (videoCodec !== 'h264') {
    throw new Error(`Unsupported shared-encode video codec: ${videoCodec} (RTMP/FLV needs H.264)`);
  }
  if (audioCodec !== 'aac') {
    throw new Error(`Unsupported shared-encode audio codec: ${audioCodec} (RTMP/FLV needs AAC)`);
  }
  const bitrateKbps = Math.max(100, Math.floor(Number(videoBitrateKbps) || DEFAULT_SHARED_ENCODE_BITRATE_KBPS));
  const slaves = list
    .map((output) => `[f=flv:onfail=ignore]${escapeTeeUrl(output.url)}`)
    .join('|');
  return [
    // See relay.js buildArgs: no +nobuffer — on FFmpeg 8.x it breaks
    // VP8/VP9 decoding from a pipe.
    '-fflags', '+flush_packets',
    '-flags', 'low_delay',
    '-i', 'pipe:0',
    ...encoderArgs(encoder),
    '-g', '60',
    '-b:v', `${bitrateKbps}k`,
    '-maxrate', `${bitrateKbps}k`,
    '-bufsize', `${bitrateKbps * 2}k`,
    '-c:a', 'aac',
    '-b:a', '128k',
    '-ar', '44100',
    '-f', 'tee',
    '-map', '0:v',
    '-map', '0:a?',
    slaves,
  ];
};

/**
 * Stateful parser for a shared encode's stderr. FFmpeg's tee muxer
 * reports per-slave trouble in two shapes (verified against FFmpeg
 * 8.1):
 * - `Slave '<url>': error opening: <reason>` — the slave never opened.
 * - `Slave muxer #<n> failed: <reason>, continuing with <a>/<b> slaves.`
 *   — the slave failed at open or mid-stream; the index is 0-based in
 *   slave order.
 * A successful open of the tee is reported once as
 * `Output #<n>, tee, to '<slave>|<slave>|...'` — every slave that has
 * not failed by then is connected.
 *
 * Feed it one stderr line at a time; it returns the events that line
 * produced: { type: 'slave_failed', destUrl, reason } or
 * { type: 'slave_connected', destUrl }. The caller maps destUrl back
 * to a destination id (it built the slave list).
 */
export const createTeeMonitor = (slaveUrls) => {
  const urls = Array.isArray(slaveUrls) ? slaveUrls.map((url) => String(url)) : [];
  const failed = new Set();
  const connected = new Set();
  let outputOpened = false;

  const fail = (index, reason) => {
    if (index < 0 || index >= urls.length || failed.has(index)) return null;
    failed.add(index);
    return { type: 'slave_failed', destUrl: urls[index], reason: String(reason || 'unknown error') };
  };

  const feed = (line) => {
    const text = String(line || '').trim();
    if (!text) return [];
    let match = text.match(/Slave '([^']+)': error opening: (.+)$/);
    if (match) {
      const event = fail(urls.indexOf(match[1]), match[2]);
      return event ? [event] : [];
    }
    match = text.match(/Slave muxer #(\d+) failed: ([^,]+), continuing with \d+\/\d+ slaves\./);
    if (match) {
      const event = fail(Number(match[1]), match[2]);
      return event ? [event] : [];
    }
    if (/^Output #\d+, tee, to '/.test(text)) {
      outputOpened = true;
      const events = [];
      urls.forEach((url, index) => {
        if (!failed.has(index) && !connected.has(index)) {
          connected.add(index);
          events.push({ type: 'slave_connected', destUrl: url });
        }
      });
      return events;
    }
    return [];
  };

  return {
    feed,
    failedIndexes: () => [...failed].sort((a, b) => a - b),
    connectedIndexes: () => [...connected].sort((a, b) => a - b),
    isOutputOpened: () => outputOpened,
  };
};
