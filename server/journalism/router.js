/**
 * journalism router — REST API for the independent-journalism production
 * package (Assembly Bible Phase 6, item 24).
 *
 * Mounted at /api/journalism behind requireAuth (see server/app.js).
 * Every record is owned by the authenticated user; other users' cases
 * 404 rather than 403 so existence is never leaked.
 *
 * Persistence is the local-first runtime store (server/store.js), the
 * same pattern as media/schedules/scenes — Postgres holds identity only.
 * Source documents live under server/data/journalism-docs (never under
 * the public /uploads static mount), and preserved originals live under
 * server/data/journalism-archive as read-only files with a hash manifest.
 *
 * Research notes are access-controlled: they are readable only by the
 * owner and are stripped from every export and broadcast payload
 * (see server/services/journalism.js stripProtectedFields).
 *
 * The router is a factory so tests can inject an in-memory store, temp
 * dirs, a fake ffmpeg runner and a fake audit sink.
 */

import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import multer from 'multer';
import { randomUUID } from 'node:crypto';
import * as realStore from '../store.js';
import { audit as realAudit } from '../services/auditLog.js';
import {
  buildTranscriptVtt,
  buildTranscriptSrt,
  buildTranscriptText,
  normalizeTranscriptChunks,
  buildClipArgs,
  runFfmpeg as realRunFfmpeg,
} from '../services/recordingDvr.js';
import {
  ARCHIVE_IMMUTABLE,
  ARCHIVE_ALREADY_PRESERVED,
  ARCHIVE_NOT_FOUND,
  ArchiveImmutableError,
  assertArchiveMutable,
  buildEvidenceExport,
  buildRedactionFfmpegArgs,
  hashRecording,
  preserveRecording,
  readArchiveManifest,
  redactExportMetadata,
  sanitizeForPublicExport,
  sha256File,
  validateHighlight,
  validateMarker,
  validateNote,
  validateRedactionRegion,
  validateTimelineEvent,
  verifyArchive,
  MAX_REDACTION_REGIONS,
} from '../services/journalism.js';

const TEXT_MIME_TYPES = new Set([
  'text/plain',
  'text/markdown',
  'text/csv',
  'text/html',
  'application/json',
]);
const DOCUMENT_MIME_TYPES = new Set([...TEXT_MIME_TYPES, 'application/pdf']);
const MAX_DOCUMENT_BYTES = 10 * 1024 * 1024;
const MAX_TEXT_CONTENT_CHARS = 2_000_000;

const safeFileName = (name) =>
  path
    .basename(String(name || 'document'))
    .replace(/[^a-zA-Z0-9._-]/g, '_')
    .slice(0, 100) || 'document';

export const createJournalismRouter = (deps = {}) => {
  const {
    storeApi = realStore,
    auditFn = realAudit,
    docsDir = path.join(process.cwd(), 'server', 'data', 'journalism-docs'),
    archiveRoot = path.join(process.cwd(), 'server', 'data', 'journalism-archive'),
    exportsDir = path.join(process.cwd(), 'server', 'data', 'journalism-exports'),
    uploadsDir = path.join(process.cwd(), 'uploads'),
    hashFile = sha256File,
    runFfmpegFn = realRunFfmpeg,
    now = () => new Date().toISOString(),
  } = deps;

  const router = express.Router();
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: MAX_DOCUMENT_BYTES },
  });

  const uidOf = (req) => req.auth?.session?.uid || req.auth?.record?.uid || '';
  const text = (value, max = 5000) => String(value || '').trim().slice(0, max);
  const badRequest = (res, message) => res.status(400).json({ message });
  const notFound = (res, message = 'Not found.') => res.status(404).json({ message });

  const loadCase = (req, res) => {
    const record = storeApi.getJournalismCase(req.params.id);
    if (!record || record.userId !== uidOf(req)) {
      notFound(res, 'Case not found.');
      return null;
    }
    return record;
  };

  const loadDocument = (req, res, caseRecord) => {
    const doc = storeApi.getJournalismDocument(req.params.docId);
    if (!doc || doc.caseId !== caseRecord.id || doc.userId !== uidOf(req)) {
      notFound(res, 'Document not found.');
      return null;
    }
    return doc;
  };

  /** Resolve a recording source path: bare names land in the uploads dir;
   *  absolute paths must stay inside the server data/uploads tree. */
  const resolveSourcePath = (raw) => {
    const value = String(raw || '').trim();
    if (!value) return null;
    const allowedRoots = [
      path.resolve(uploadsDir),
      path.resolve(docsDir),
      path.resolve(process.cwd(), 'server', 'data'),
    ];
    const resolved = path.isAbsolute(value)
      ? path.resolve(value)
      : path.resolve(uploadsDir, path.basename(value));
    if (!allowedRoots.some((root) => resolved === root || resolved.startsWith(root + path.sep))) {
      return null;
    }
    return resolved;
  };

  // ── Cases ──────────────────────────────────────────────────────────────

  router.post('/cases', (req, res) => {
    const title = text(req.body?.title, 300);
    if (!title) return badRequest(res, 'title is required.');
    const record = {
      id: randomUUID(),
      userId: uidOf(req),
      title,
      description: text(req.body?.description, 5000),
      createdAt: now(),
      updatedAt: now(),
    };
    storeApi.putJournalismCase(record);
    res.status(201).json({ case: record });
  });

  router.get('/cases', (req, res) => {
    res.json({ cases: storeApi.listJournalismCases(uidOf(req)) });
  });

  router.get('/cases/:id', (req, res) => {
    const record = loadCase(req, res);
    if (!record) return;
    res.json({
      case: record,
      counts: {
        documents: storeApi.listJournalismDocuments(record.id).length,
        markers: storeApi.listJournalismMarkers(record.id).length,
        timeline: storeApi.listJournalismTimeline(record.id).length,
        transcriptChunks: storeApi.listJournalismTranscriptChunks(record.id).length,
        notes: storeApi.listJournalismNotes(record.id).length,
      },
    });
  });

  router.delete('/cases/:id', (req, res) => {
    const record = loadCase(req, res);
    if (!record) return;
    storeApi.deleteJournalismCase(record.id);
    res.json({ success: true });
  });

  // ── Source documents + highlighting ────────────────────────────────────

  router.post('/cases/:id/documents', upload.single('file'), (req, res) => {
    const caseRecord = loadCase(req, res);
    if (!caseRecord) return;
    if (!req.file) return badRequest(res, 'No file uploaded.');
    if (!DOCUMENT_MIME_TYPES.has(req.file.mimetype)) {
      return badRequest(res, 'Only text documents and PDFs are accepted as source documents.');
    }

    const docId = randomUUID();
    const caseDir = path.join(docsDir, caseRecord.id);
    fs.mkdirSync(caseDir, { recursive: true });
    const storedName = `${docId}-${safeFileName(req.file.originalname)}`;
    const storedPath = path.join(caseDir, storedName);
    fs.writeFileSync(storedPath, req.file.buffer);

    const isText = TEXT_MIME_TYPES.has(req.file.mimetype);
    const record = {
      id: docId,
      caseId: caseRecord.id,
      userId: uidOf(req),
      title: text(req.body?.title, 300) || req.file.originalname,
      originalName: req.file.originalname,
      mimeType: req.file.mimetype,
      bytes: req.file.size,
      storedPath,
      // Text is extracted for text documents only. PDFs are stored and
      // viewable, but there is no PDF text extractor in this codebase —
      // highlighting is text-document only (see the viewer's note).
      textAvailable: isText,
      textContent: isText
        ? req.file.buffer.toString('utf8').slice(0, MAX_TEXT_CONTENT_CHARS)
        : null,
      highlights: [],
      createdAt: now(),
    };
    storeApi.putJournalismDocument(record);
    res.status(201).json({ document: record });
  });

  router.get('/cases/:id/documents', (req, res) => {
    const caseRecord = loadCase(req, res);
    if (!caseRecord) return;
    res.json({ documents: storeApi.listJournalismDocuments(caseRecord.id) });
  });

  router.get('/cases/:id/documents/:docId/content', (req, res) => {
    const caseRecord = loadCase(req, res);
    if (!caseRecord) return;
    const doc = loadDocument(req, res, caseRecord);
    if (!doc) return;
    if (!fs.existsSync(doc.storedPath)) return notFound(res, 'Stored document file is missing.');
    res.setHeader('Content-Type', doc.mimeType);
    res.setHeader('Content-Disposition', `inline; filename="${safeFileName(doc.originalName)}"`);
    fs.createReadStream(doc.storedPath).pipe(res);
  });

  router.post('/cases/:id/documents/:docId/highlights', (req, res) => {
    const caseRecord = loadCase(req, res);
    if (!caseRecord) return;
    const doc = loadDocument(req, res, caseRecord);
    if (!doc) return;
    if (!doc.textAvailable) {
      return badRequest(res, 'Highlighting is available for text documents only, not PDFs.');
    }
    const errors = validateHighlight(req.body || {});
    if (errors.length > 0) return badRequest(res, errors.join(' '));
    const highlight = {
      id: randomUUID(),
      text: String(req.body.text).trim(),
      startOffset: Number(req.body.startOffset),
      endOffset: Number(req.body.endOffset),
      linkedTimestamp:
        req.body.linkedTimestamp === undefined || req.body.linkedTimestamp === null
          ? null
          : Number(req.body.linkedTimestamp),
      linkedMarkerId: req.body.linkedMarkerId ? String(req.body.linkedMarkerId) : null,
      createdBy: uidOf(req),
      createdAt: now(),
    };
    const updated = { ...doc, highlights: [...(doc.highlights || []), highlight] };
    storeApi.putJournalismDocument(updated);
    res.status(201).json({ highlight });
  });

  router.delete('/cases/:id/documents/:docId/highlights/:highlightId', (req, res) => {
    const caseRecord = loadCase(req, res);
    if (!caseRecord) return;
    const doc = loadDocument(req, res, caseRecord);
    if (!doc) return;
    const highlights = (doc.highlights || []).filter((h) => h.id !== req.params.highlightId);
    if (highlights.length === (doc.highlights || []).length) {
      return notFound(res, 'Highlight not found.');
    }
    storeApi.putJournalismDocument({ ...doc, highlights });
    res.json({ success: true });
  });

  // ── Timestamped evidence markers ───────────────────────────────────────

  router.post('/cases/:id/markers', (req, res) => {
    const caseRecord = loadCase(req, res);
    if (!caseRecord) return;
    const errors = validateMarker(req.body || {});
    if (errors.length > 0) return badRequest(res, errors.join(' '));
    const marker = {
      id: randomUUID(),
      caseId: caseRecord.id,
      userId: uidOf(req),
      label: String(req.body.label).trim(),
      timestamp: Number(req.body.timestamp),
      documentId: req.body.documentId ? String(req.body.documentId) : null,
      highlightId: req.body.highlightId ? String(req.body.highlightId) : null,
      createdAt: now(),
    };
    storeApi.putJournalismMarker(marker);
    res.status(201).json({ marker });
  });

  router.get('/cases/:id/markers', (req, res) => {
    const caseRecord = loadCase(req, res);
    if (!caseRecord) return;
    const markers = storeApi
      .listJournalismMarkers(caseRecord.id)
      .sort((a, b) => a.timestamp - b.timestamp);
    res.json({ markers });
  });

  router.delete('/cases/:id/markers/:markerId', (req, res) => {
    const caseRecord = loadCase(req, res);
    if (!caseRecord) return;
    const markers = storeApi.listJournalismMarkers(caseRecord.id);
    if (!markers.some((m) => m.id === req.params.markerId)) {
      return notFound(res, 'Marker not found.');
    }
    storeApi.deleteJournalismMarker(req.params.markerId);
    res.json({ success: true });
  });

  // ── Broadcast transcript ───────────────────────────────────────────────

  router.post('/cases/:id/transcript/chunks', (req, res) => {
    const caseRecord = loadCase(req, res);
    if (!caseRecord) return;
    const chunks = normalizeTranscriptChunks(
      Array.isArray(req.body?.chunks) ? req.body.chunks : [],
    );
    if (chunks.length === 0) return badRequest(res, 'chunks must be a non-empty array.');
    for (const chunk of chunks) {
      storeApi.putJournalismTranscriptChunk({
        id: randomUUID(),
        caseId: caseRecord.id,
        userId: uidOf(req),
        text: chunk.text,
        timestamp: chunk.timestamp,
        createdAt: now(),
      });
    }
    res.status(201).json({ added: chunks.length });
  });

  router.get('/cases/:id/transcript', (req, res) => {
    const caseRecord = loadCase(req, res);
    if (!caseRecord) return;
    const chunks = storeApi.listJournalismTranscriptChunks(caseRecord.id);
    const format = String(req.query?.format || 'json').toLowerCase();
    if (format === 'vtt') {
      res.setHeader('Content-Type', 'text/vtt');
      res.send(buildTranscriptVtt(chunks));
      return;
    }
    if (format === 'srt') {
      res.setHeader('Content-Type', 'application/x-subrip');
      res.send(buildTranscriptSrt(chunks));
      return;
    }
    if (format === 'text') {
      res.setHeader('Content-Type', 'text/plain');
      res.send(buildTranscriptText(chunks));
      return;
    }
    res.json({ chunks });
  });

  // ── Investigative timeline ─────────────────────────────────────────────

  router.post('/cases/:id/timeline', (req, res) => {
    const caseRecord = loadCase(req, res);
    if (!caseRecord) return;
    const errors = validateTimelineEvent(req.body || {});
    if (errors.length > 0) return badRequest(res, errors.join(' '));
    const event = {
      id: randomUUID(),
      caseId: caseRecord.id,
      userId: uidOf(req),
      title: String(req.body.title).trim(),
      description: req.body.description ? String(req.body.description).trim() : '',
      atSeconds: Number(req.body.atSeconds),
      markerId: req.body.markerId ? String(req.body.markerId) : null,
      documentId: req.body.documentId ? String(req.body.documentId) : null,
      createdAt: now(),
    };
    storeApi.putJournalismTimelineEvent(event);
    res.status(201).json({ event });
  });

  router.get('/cases/:id/timeline', (req, res) => {
    const caseRecord = loadCase(req, res);
    if (!caseRecord) return;
    const events = storeApi
      .listJournalismTimeline(caseRecord.id)
      .sort((a, b) => a.atSeconds - b.atSeconds);
    res.json({ events });
  });

  router.delete('/cases/:id/timeline/:eventId', (req, res) => {
    const caseRecord = loadCase(req, res);
    if (!caseRecord) return;
    const events = storeApi.listJournalismTimeline(caseRecord.id);
    if (!events.some((e) => e.id === req.params.eventId)) {
      return notFound(res, 'Timeline event not found.');
    }
    storeApi.deleteJournalismTimelineEvent(req.params.eventId);
    res.json({ success: true });
  });

  // ── Protected research notes ───────────────────────────────────────────
  // Owner-only. Notes are never included in /export or in any payload
  // handed to a broadcast destination.

  router.post('/cases/:id/notes', (req, res) => {
    const caseRecord = loadCase(req, res);
    if (!caseRecord) return;
    const errors = validateNote(req.body || {});
    if (errors.length > 0) return badRequest(res, errors.join(' '));
    const note = {
      id: randomUUID(),
      caseId: caseRecord.id,
      userId: uidOf(req),
      body: String(req.body.body).trim(),
      linkedTimestamp:
        req.body.linkedTimestamp === undefined || req.body.linkedTimestamp === null
          ? null
          : Number(req.body.linkedTimestamp),
      linkedMarkerId: req.body.linkedMarkerId ? String(req.body.linkedMarkerId) : null,
      protected: true,
      createdAt: now(),
    };
    storeApi.putJournalismNote(note);
    res.status(201).json({ note });
  });

  router.get('/cases/:id/notes', (req, res) => {
    const caseRecord = loadCase(req, res);
    if (!caseRecord) return;
    res.json({ notes: storeApi.listJournalismNotes(caseRecord.id) });
  });

  router.delete('/cases/:id/notes/:noteId', (req, res) => {
    const caseRecord = loadCase(req, res);
    if (!caseRecord) return;
    const notes = storeApi.listJournalismNotes(caseRecord.id);
    if (!notes.some((n) => n.id === req.params.noteId)) {
      return notFound(res, 'Note not found.');
    }
    storeApi.deleteJournalismNote(req.params.noteId);
    res.json({ success: true });
  });

  // ── Evidence export (public-safe: notes stripped) ─────────────────────

  router.get('/cases/:id/export', (req, res) => {
    const caseRecord = loadCase(req, res);
    if (!caseRecord) return;
    const documents = storeApi.listJournalismDocuments(caseRecord.id);
    const markers = storeApi.listJournalismMarkers(caseRecord.id);
    const timeline = storeApi.listJournalismTimeline(caseRecord.id);
    const transcriptChunks = storeApi.listJournalismTranscriptChunks(caseRecord.id);
    const archives = storeApi
      .listJournalismRedactions(caseRecord.id)
      .map((r) => r.archive)
      .filter(Boolean);
    const payload = sanitizeForPublicExport({
      case: caseRecord,
      documents,
      markers,
      timeline,
      transcriptChunks,
      archives,
    });
    const format = String(req.query?.format || 'text').toLowerCase();
    if (format === 'json') {
      res.json(payload);
      return;
    }
    res.setHeader('Content-Type', 'text/plain');
    res.send(
      buildEvidenceExport({
        caseRecord: payload.case,
        documents: payload.documents,
        markers: payload.markers,
        timeline: payload.timeline,
        transcriptChunks: payload.transcriptChunks,
        archives: payload.archives,
      }),
    );
  });

  // ── Recording integrity + unedited archive ─────────────────────────────

  router.post('/archive/:recordingId/preserve', async (req, res) => {
    const sourcePath = resolveSourcePath(req.body?.sourcePath);
    if (!sourcePath) {
      return badRequest(res, 'sourcePath must be a file inside the server uploads/data tree.');
    }
    if (!fs.existsSync(sourcePath)) {
      return notFound(res, 'Source recording file not found.');
    }
    try {
      const manifest = await preserveRecording(
        {
          recordingId: req.params.recordingId,
          sourcePath,
          preservedBy: uidOf(req),
          title: text(req.body?.title, 300),
        },
        { archiveRoot, hashFile },
      );
      auditFn('journalism.archive.preserved', {
        actor: uidOf(req),
        recordingId: req.params.recordingId,
        hash: manifest.hash,
        bytes: manifest.bytes,
        caseId: req.body?.caseId ? String(req.body.caseId) : null,
      });
      res.status(201).json({ archive: manifest });
    } catch (error) {
      if (error.code === ARCHIVE_ALREADY_PRESERVED) {
        return res.status(409).json({ message: error.message, code: error.code });
      }
      throw error;
    }
  });

  router.get('/archive/:recordingId/verify', async (req, res) => {
    try {
      const report = await verifyArchive(
        { recordingId: req.params.recordingId },
        { archiveRoot, hashFile },
      );
      res.json({ verification: report });
    } catch (error) {
      if (error.code === ARCHIVE_NOT_FOUND) {
        return res.status(404).json({ message: error.message, code: error.code });
      }
      throw error;
    }
  });

  router.get('/archive/:recordingId', (req, res) => {
    const manifest = readArchiveManifest(archiveRoot, req.params.recordingId);
    if (!manifest) return notFound(res, 'No preserved archive exists for this recording.');
    res.json({ archive: manifest });
  });

  /**
   * In-place trim guard: a preserved original can never be trimmed in
   * place. This endpoint exists to enforce that — it always refuses a
   * preserved recording (409 ARCHIVE_IMMUTABLE) and 404s when nothing
   * was preserved. Trimming is done by creating a clip/redacted export
   * (see /clip and /redact), never by mutating the original.
   */
  router.post('/archive/:recordingId/trim', (req, res) => {
    try {
      assertArchiveMutable(archiveRoot, req.params.recordingId, 'trimmed');
    } catch (error) {
      if (error instanceof ArchiveImmutableError) {
        return res.status(409).json({ message: error.message, code: ARCHIVE_IMMUTABLE });
      }
      throw error;
    }
    return notFound(res, 'No preserved archive exists for this recording.');
  });

  /** Derivative clip from a preserved original — the original is untouched. */
  router.post('/archive/:recordingId/clip', async (req, res) => {
    const manifest = readArchiveManifest(archiveRoot, req.params.recordingId);
    if (!manifest) return notFound(res, 'No preserved archive exists for this recording.');
    const startSeconds = Number(req.body?.startSeconds);
    const endSeconds = Number(req.body?.endSeconds);
    if (
      !Number.isFinite(startSeconds) ||
      !Number.isFinite(endSeconds) ||
      startSeconds < 0 ||
      endSeconds <= startSeconds ||
      endSeconds - startSeconds > 3600
    ) {
      return badRequest(res, 'startSeconds/endSeconds must be a valid range up to 1 hour.');
    }
    fs.mkdirSync(exportsDir, { recursive: true });
    const outputPath = path.join(exportsDir, `${req.params.recordingId}-clip-${Date.now()}.mp4`);
    try {
      await runFfmpegFn(buildClipArgs(manifest.archivedPath, startSeconds, endSeconds, outputPath));
    } catch (error) {
      return res.status(502).json({ message: `Clip export failed: ${error.message}` });
    }
    // The original must be byte-identical after the derivative was cut.
    const after = await verifyArchive({ recordingId: req.params.recordingId }, { archiveRoot, hashFile });
    if (!after.ok) {
      return res.status(500).json({ message: 'Archive integrity check failed after clip export.' });
    }
    res.status(201).json({ clip: { outputPath, startSeconds, endSeconds, sourceHash: manifest.hash } });
  });

  // ── Controlled redaction ───────────────────────────────────────────────

  router.post('/archive/:recordingId/redact', async (req, res) => {
    const manifest = readArchiveManifest(archiveRoot, req.params.recordingId);
    if (!manifest) return notFound(res, 'No preserved archive exists for this recording.');
    const regions = Array.isArray(req.body?.regions) ? req.body.regions : [];
    if (regions.length > MAX_REDACTION_REGIONS) {
      return badRequest(res, `At most ${MAX_REDACTION_REGIONS} redaction regions per export.`);
    }
    const regionErrors = regions.flatMap(validateRedactionRegion);
    if (regionErrors.length > 0) return badRequest(res, regionErrors.join(' '));
    const stripMetadata = req.body?.stripMetadata !== false;
    const caseId = req.body?.caseId ? String(req.body.caseId) : null;

    // ffmpeg is required for any redacted export (visual regions and
    // metadata stripping both run through it). Fail honestly when it is
    // missing instead of shipping an unredacted file.
    try {
      await runFfmpegFn(['-version']);
    } catch {
      return res.status(501).json({
        message: 'ffmpeg is unavailable, so a redacted export cannot be produced on this host.',
      });
    }

    fs.mkdirSync(exportsDir, { recursive: true });
    const outputPath = path.join(exportsDir, `${req.params.recordingId}-redacted-${Date.now()}.mp4`);
    const args = buildRedactionFfmpegArgs({
      inputPath: manifest.archivedPath,
      outputPath,
      regions,
      stripMetadata,
    });
    try {
      await runFfmpegFn(args);
    } catch (error) {
      return res.status(502).json({ message: `Redacted export failed: ${error.message}` });
    }

    const redactedMetadata = stripMetadata ? redactExportMetadata(manifest) : null;
    const record = {
      id: randomUUID(),
      caseId,
      userId: uidOf(req),
      recordingId: req.params.recordingId,
      regions,
      stripMetadata,
      redactedMetadata,
      outputPath,
      sourceHash: manifest.hash,
      createdAt: now(),
    };
    storeApi.putJournalismRedaction(record);
    // Audit entry naming who redacted what and when (item 18 pattern).
    auditFn('journalism.redaction', {
      actor: uidOf(req),
      recordingId: req.params.recordingId,
      caseId,
      regionCount: regions.length,
      regionLabels: regions.map((r) => r.label || 'unlabeled'),
      stripMetadata,
      outputPath,
      at: record.createdAt,
    });
    res.status(201).json({ redaction: record });
  });

  router.get('/archive/:recordingId/redactions', (req, res) => {
    const manifest = readArchiveManifest(archiveRoot, req.params.recordingId);
    if (!manifest) return notFound(res, 'No preserved archive exists for this recording.');
    const caseId = req.query?.caseId ? String(req.query.caseId) : null;
    const all = caseId
      ? storeApi.listJournalismRedactions(caseId)
      : storeApi.listJournalismRedactionsForRecording(req.params.recordingId);
    res.json({
      redactions: all.filter((r) => r.recordingId === req.params.recordingId),
    });
  });

  // ── Recording integrity hash (no archive needed) ───────────────────────

  router.post('/recordings/:recordingId/hash', async (req, res) => {
    const sourcePath = resolveSourcePath(req.body?.sourcePath);
    if (!sourcePath) {
      return badRequest(res, 'sourcePath must be a file inside the server uploads/data tree.');
    }
    if (!fs.existsSync(sourcePath)) {
      return notFound(res, 'Recording file not found.');
    }
    try {
      const report = await hashRecording(sourcePath, { hashFile });
      res.json({ integrity: { ...report, recordingId: req.params.recordingId } });
    } catch (error) {
      return res.status(502).json({ message: `Hashing failed: ${error.message}` });
    }
  });

  return router;
};

export default createJournalismRouter;
