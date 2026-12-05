/**
 * journalism — domain logic for the independent-journalism production
 * package (Assembly Bible Phase 6, item 24).
 *
 * Pure, testable pieces kept free of HTTP concerns so the API router and
 * tests can both use them:
 *
 * - Recording integrity: streaming SHA-256 over a recorded file.
 * - Unedited archive preservation: a preserved original is immutable —
 *   the file is copied into the archive dir, made read-only, and recorded
 *   in a manifest; any later trim/overwrite attempt is refused with
 *   ARCHIVE_IMMUTABLE.
 * - Controlled redaction: visual redaction regions (ffmpeg drawbox) and
 *   metadata redaction on export; every redaction writes an audit entry
 *   naming who redacted what and when (audit log is item 18's pattern).
 * - Protected research notes: notes are access-controlled and stripped
 *   from every public export and broadcast payload.
 * - Evidence export: a plain-text evidence package (documents, markers,
 *   timeline, transcript, integrity manifest) that never contains notes.
 */

import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

export const ARCHIVE_IMMUTABLE = 'ARCHIVE_IMMUTABLE';
export const ARCHIVE_ALREADY_PRESERVED = 'ARCHIVE_ALREADY_PRESERVED';
export const ARCHIVE_NOT_FOUND = 'ARCHIVE_NOT_FOUND';

export class ArchiveImmutableError extends Error {
  constructor(action, recordingId) {
    super(
      `Recording ${recordingId} is preserved as an unedited archive and cannot be ${action} in place. Create a redacted export instead.`,
    );
    this.name = 'ArchiveImmutableError';
    this.code = ARCHIVE_IMMUTABLE;
    this.recordingId = recordingId;
    this.action = action;
  }
}

export class ArchiveAlreadyPreservedError extends Error {
  constructor(recordingId) {
    super(`Recording ${recordingId} is already preserved as an unedited archive.`);
    this.name = 'ArchiveAlreadyPreservedError';
    this.code = ARCHIVE_ALREADY_PRESERVED;
    this.recordingId = recordingId;
  }
}

export class ArchiveNotFoundError extends Error {
  constructor(recordingId) {
    super(`No preserved archive exists for recording ${recordingId}.`);
    this.name = 'ArchiveNotFoundError';
    this.code = ARCHIVE_NOT_FOUND;
    this.recordingId = recordingId;
  }
}

/** SHA-256 hex digest of a Buffer. */
export const sha256Buffer = (buffer) => createHash('sha256').update(buffer).digest('hex');

/** Streaming SHA-256 hex digest of a file; rejects when the file is missing. */
export const sha256File = (filePath) =>
  new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    let bytes = 0;
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => {
      bytes += chunk.length;
      hash.update(chunk);
    });
    stream.on('error', reject);
    stream.on('end', () => resolve({ hash: hash.digest('hex'), bytes }));
  });

/** Integrity report for a recorded file. */
export const hashRecording = async (filePath, { hashFile = sha256File } = {}) => {
  const { hash, bytes } = await hashFile(filePath);
  return { algorithm: 'sha256', hash, bytes, filePath, computedAt: new Date().toISOString() };
};

export const formatTimestamp = (seconds) => {
  const total = Math.max(0, Math.floor(Number(seconds) || 0));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return h > 0
    ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
    : `${m}:${String(s).padStart(2, '0')}`;
};

// ── Unedited archive preservation ────────────────────────────────────────

export const archiveDirFor = (archiveRoot, recordingId) =>
  path.join(archiveRoot, String(recordingId));

export const archiveManifestPath = (archiveRoot, recordingId) =>
  path.join(archiveDirFor(archiveRoot, recordingId), 'manifest.json');

export const archiveOriginalPath = (archiveRoot, recordingId, ext = '.mp4') =>
  path.join(archiveDirFor(archiveRoot, recordingId), `original${ext}`);

/** Read a preserved archive's manifest, or null when it was never preserved. */
export const readArchiveManifest = (archiveRoot, recordingId) => {
  const manifestPath = archiveManifestPath(archiveRoot, recordingId);
  if (!fs.existsSync(manifestPath)) return null;
  try {
    return JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  } catch {
    return null;
  }
};

export const isPreserved = (archiveRoot, recordingId) =>
  readArchiveManifest(archiveRoot, recordingId) !== null;

/**
 * Refuse any in-place mutation of a preserved original. Call this before
 * trim, overwrite, or delete of a recording file.
 */
export const assertArchiveMutable = (archiveRoot, recordingId, action) => {
  if (isPreserved(archiveRoot, recordingId)) {
    throw new ArchiveImmutableError(action, recordingId);
  }
};

/**
 * Preserve a recording's original, unedited file. Copies it into the
 * archive dir, makes the copy read-only (0444), and writes a manifest
 * with the SHA-256 integrity hash. A second preserve is refused — the
 * archive is append-only, never overwritten.
 */
export const preserveRecording = async (
  { recordingId, sourcePath, preservedBy, title },
  { archiveRoot, hashFile = sha256File } = {},
) => {
  if (!recordingId || !sourcePath) {
    throw new Error('recordingId and sourcePath are required to preserve a recording.');
  }
  if (!fs.existsSync(sourcePath)) {
    throw new Error(`Cannot preserve recording ${recordingId}: source file not found.`);
  }
  if (isPreserved(archiveRoot, recordingId)) {
    throw new ArchiveAlreadyPreservedError(recordingId);
  }

  const { hash, bytes } = await hashFile(sourcePath);
  const ext = path.extname(sourcePath) || '.mp4';
  const dir = archiveDirFor(archiveRoot, recordingId);
  fs.mkdirSync(dir, { recursive: true });
  const archivedPath = archiveOriginalPath(archiveRoot, recordingId, ext);
  fs.copyFileSync(sourcePath, archivedPath);
  // Read-only: the preserved original cannot be overwritten or trimmed
  // in place by a later process that only has normal file access.
  fs.chmodSync(archivedPath, 0o444);

  const manifest = {
    recordingId,
    title: title || '',
    algorithm: 'sha256',
    hash,
    bytes,
    sourcePath,
    archivedPath,
    preservedBy: preservedBy || 'unknown',
    preservedAt: new Date().toISOString(),
    immutable: true,
  };
  fs.writeFileSync(archiveManifestPath(archiveRoot, recordingId), JSON.stringify(manifest, null, 2));
  return manifest;
};

/**
 * Verify a preserved archive: recompute the SHA-256 over the stored
 * original and compare it with the manifest hash recorded at preserve
 * time. Throws ArchiveNotFoundError when nothing was preserved.
 */
export const verifyArchive = async (
  { recordingId },
  { archiveRoot, hashFile = sha256File } = {},
) => {
  const manifest = readArchiveManifest(archiveRoot, recordingId);
  if (!manifest) throw new ArchiveNotFoundError(recordingId);
  if (!fs.existsSync(manifest.archivedPath)) {
    return { ...manifest, ok: false, verifiedAt: new Date().toISOString(), reason: 'archived file missing' };
  }
  const { hash, bytes } = await hashFile(manifest.archivedPath);
  return {
    ...manifest,
    ok: hash === manifest.hash && bytes === manifest.bytes,
    actualHash: hash,
    actualBytes: bytes,
    verifiedAt: new Date().toISOString(),
  };
};

// ── Controlled redaction ─────────────────────────────────────────────────

export const MAX_REDACTION_REGIONS = 20;

/** A visual redaction region: fractional rect over the frame, optional time window. */
export const validateRedactionRegion = (region) => {
  const errors = [];
  if (!region || typeof region !== 'object') return ['region must be an object'];
  for (const key of ['x', 'y', 'w', 'h']) {
    const value = Number(region[key]);
    if (!Number.isFinite(value) || value < 0 || value > 1) {
      errors.push(`${key} must be a number between 0 and 1`);
    }
  }
  if (Number(region.w) <= 0 || Number(region.h) <= 0) {
    errors.push('w and h must be greater than 0');
  }
  if (region.startSeconds !== undefined && region.startSeconds !== null) {
    if (!Number.isFinite(Number(region.startSeconds)) || Number(region.startSeconds) < 0) {
      errors.push('startSeconds must be a non-negative number');
    }
  }
  if (region.endSeconds !== undefined && region.endSeconds !== null) {
    if (
      !Number.isFinite(Number(region.endSeconds)) ||
      Number(region.endSeconds) <= Number(region.startSeconds || 0)
    ) {
      errors.push('endSeconds must be greater than startSeconds');
    }
  }
  if (region.label !== undefined && String(region.label).length > 200) {
    errors.push('label must be at most 200 characters');
  }
  return errors;
};

/**
 * Build the ffmpeg arguments for a redacted export. Visual regions become
 * drawbox filters (black boxes over the frame, optionally time-boxed with
 * enable='between(t,start,end)'); metadata redaction strips all container
 * metadata (-map_metadata -1) so titles, locations and encoder tags do not
 * leak into the exported file.
 */
export const buildRedactionFfmpegArgs = ({ inputPath, outputPath, regions = [], stripMetadata = true }) => {
  const args = ['-y', '-i', inputPath];
  const filters = [];
  for (const region of regions) {
    const x = `iw*${Number(region.x)}`;
    const y = `ih*${Number(region.y)}`;
    const w = `iw*${Number(region.w)}`;
    const h = `ih*${Number(region.h)}`;
    let box = `drawbox=x=${x}:y=${y}:w=${w}:h=${h}:color=black:t=fill`;
    if (region.startSeconds !== undefined && region.endSeconds !== undefined) {
      box += `:enable='between(t,${Number(region.startSeconds)},${Number(region.endSeconds)})'`;
    }
    filters.push(box);
  }
  if (filters.length > 0) args.push('-vf', filters.join(','));
  if (stripMetadata) args.push('-map_metadata', '-1');
  args.push('-c:a', 'copy', outputPath);
  return args;
};

/** Metadata fields stripped from an exported recording (names, places, tags). */
export const REDACTED_METADATA_FIELDS = Object.freeze([
  'title',
  'description',
  'location',
  'tags',
  'category',
  'author',
  'comment',
  'encoder',
]);

/** Remove identifying metadata fields from a recording metadata record. */
export const redactExportMetadata = (metadata = {}) => {
  const redacted = { ...metadata };
  for (const field of REDACTED_METADATA_FIELDS) delete redacted[field];
  return { ...redacted, redacted: true };
};

// ── Protected research notes ─────────────────────────────────────────────

/**
 * Keys that must never leave the journalism workspace: research notes,
 * source identities and internal working notes. They are excluded from
 * public exports and from anything sent to a broadcast destination.
 */
export const PROTECTED_EXPORT_KEYS = Object.freeze([
  'notes',
  'protectedNotes',
  'researchNotes',
  'internalNotes',
  'sourceContacts',
  'sourceIdentity',
  'sourceName',
]);

/** Deep-strip protected keys from any payload (objects and arrays). */
export const stripProtectedFields = (value, depth = 0) => {
  if (depth > 10) return '[redacted]';
  if (Array.isArray(value)) return value.map((item) => stripProtectedFields(item, depth + 1));
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([key]) => !PROTECTED_EXPORT_KEYS.includes(key))
        .map(([key, item]) => [key, stripProtectedFields(item, depth + 1)]),
    );
  }
  return value;
};

/** Public-export sanitizer: notes and source material are dropped. */
export const sanitizeForPublicExport = (payload) => stripProtectedFields(payload);

/** Broadcast-destination sanitizer: same guarantee before anything airs. */
export const sanitizeForBroadcast = (payload) => stripProtectedFields(payload);

// ── Validation ───────────────────────────────────────────────────────────

const textField = (value, max, field) => {
  const text = String(value || '').trim();
  if (!text) return `${field} is required`;
  if (text.length > max) return `${field} must be at most ${max} characters`;
  return null;
};

export const validateHighlight = (highlight) => {
  const errors = [];
  if (!highlight || typeof highlight !== 'object') return ['highlight must be an object'];
  const textError = textField(highlight.text, 5000, 'text');
  if (textError) errors.push(textError);
  const start = Number(highlight.startOffset);
  const end = Number(highlight.endOffset);
  if (!Number.isInteger(start) || start < 0) errors.push('startOffset must be a non-negative integer');
  if (!Number.isInteger(end) || end <= start) errors.push('endOffset must be greater than startOffset');
  if (highlight.linkedTimestamp !== undefined && highlight.linkedTimestamp !== null) {
    if (!Number.isFinite(Number(highlight.linkedTimestamp)) || Number(highlight.linkedTimestamp) < 0) {
      errors.push('linkedTimestamp must be a non-negative number');
    }
  }
  return errors;
};

export const validateMarker = (marker) => {
  const errors = [];
  if (!marker || typeof marker !== 'object') return ['marker must be an object'];
  const labelError = textField(marker.label, 500, 'label');
  if (labelError) errors.push(labelError);
  if (!Number.isFinite(Number(marker.timestamp)) || Number(marker.timestamp) < 0) {
    errors.push('timestamp must be a non-negative number');
  }
  return errors;
};

export const validateTimelineEvent = (event) => {
  const errors = [];
  if (!event || typeof event !== 'object') return ['event must be an object'];
  const titleError = textField(event.title, 500, 'title');
  if (titleError) errors.push(titleError);
  if (event.description && String(event.description).length > 5000) {
    errors.push('description must be at most 5000 characters');
  }
  if (!Number.isFinite(Number(event.atSeconds)) || Number(event.atSeconds) < 0) {
    errors.push('atSeconds must be a non-negative number');
  }
  return errors;
};

export const validateNote = (note) => {
  const errors = [];
  if (!note || typeof note !== 'object') return ['note must be an object'];
  const bodyError = textField(note.body, 20000, 'body');
  if (bodyError) errors.push(bodyError);
  return errors;
};

// ── Evidence export ──────────────────────────────────────────────────────

/**
 * Build the plain-text evidence package for a case. Includes documents
 * (with highlights), timestamped markers, the investigative timeline and
 * the broadcast transcript — and never research notes.
 */
export const buildEvidenceExport = ({ caseRecord, documents = [], markers = [], timeline = [], transcriptChunks = [], archives = [] }) => {
  const lines = [];
  const title = caseRecord?.title || 'Untitled case';
  lines.push(`EVIDENCE PACKAGE — ${title}`);
  lines.push(`Case: ${caseRecord?.id || 'unknown'} | Exported: ${new Date().toISOString()}`);
  lines.push('─'.repeat(60));
  lines.push('');

  lines.push('SOURCE DOCUMENTS');
  if (documents.length === 0) lines.push('(none)');
  for (const doc of documents) {
    lines.push(`- ${doc.title} (${doc.mimeType || 'unknown type'}, ${doc.bytes || 0} bytes)`);
    for (const highlight of doc.highlights || []) {
      const link = highlight.linkedTimestamp !== undefined && highlight.linkedTimestamp !== null
        ? ` [${formatTimestamp(highlight.linkedTimestamp)}]`
        : '';
      lines.push(`    > "${highlight.text}"${link}`);
    }
  }
  lines.push('');

  lines.push('TIMESTAMPED EVIDENCE MARKERS');
  if (markers.length === 0) lines.push('(none)');
  for (const marker of [...markers].sort((a, b) => a.timestamp - b.timestamp)) {
    lines.push(`[${formatTimestamp(marker.timestamp)}] ${marker.label}`);
  }
  lines.push('');

  lines.push('INVESTIGATIVE TIMELINE');
  if (timeline.length === 0) lines.push('(none)');
  for (const event of [...timeline].sort((a, b) => a.atSeconds - b.atSeconds)) {
    lines.push(`[${formatTimestamp(event.atSeconds)}] ${event.title}${event.description ? ` — ${event.description}` : ''}`);
  }
  lines.push('');

  lines.push('BROADCAST TRANSCRIPT');
  if (transcriptChunks.length === 0) lines.push('(none)');
  for (const chunk of transcriptChunks) {
    lines.push(`[${formatTimestamp(chunk.timestamp)}] ${chunk.text}`);
  }
  lines.push('');

  lines.push('RECORDING INTEGRITY');
  if (archives.length === 0) lines.push('(no preserved archives)');
  for (const archive of archives) {
    lines.push(`- ${archive.recordingId}: sha256 ${archive.hash} (${archive.bytes} bytes, preserved ${archive.preservedAt})`);
  }
  lines.push('');
  lines.push('─'.repeat(60));
  lines.push('Research notes are excluded from evidence exports by design.');
  return lines.join('\n');
};
