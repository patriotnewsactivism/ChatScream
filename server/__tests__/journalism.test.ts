// @vitest-environment node
/**
 * journalism package tests (Assembly Bible Phase 6, item 24):
 * recording integrity hashes, unedited-archive immutability, controlled
 * redaction + audit, protected-note exclusion from exports, and the
 * marker / transcript / timeline / document flows over the real router.
 *
 * The router runs on a throwaway express app with a stub auth layer and
 * an in-memory store fake; ffmpeg is a fake that records its args and
 * writes the output file, so no real media tools are needed.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import express from 'express';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createJournalismRouter } from '../journalism/router.js';
import {
  sha256Buffer,
  sha256File,
  preserveRecording,
  verifyArchive,
  assertArchiveMutable,
  buildRedactionFfmpegArgs,
  redactExportMetadata,
  stripProtectedFields,
  sanitizeForBroadcast,
  buildEvidenceExport,
  validateRedactionRegion,
} from '../services/journalism.js';

// ── In-memory store fake (same shape as the store.js journalism helpers) ──

const createMemoryStore = () => {
  const tables: Record<string, Map<string, Record<string, unknown>>> = {
    cases: new Map(),
    documents: new Map(),
    markers: new Map(),
    timeline: new Map(),
    transcripts: new Map(),
    notes: new Map(),
    redactions: new Map(),
  };
  const byCase = (key: string, caseId: string) =>
    [...tables[key].values()].filter((r) => r.caseId === caseId);
  return {
    listJournalismCases: (userId: string) =>
      [...tables.cases.values()].filter((c) => c.userId === userId),
    getJournalismCase: (id: string) => tables.cases.get(id) || null,
    putJournalismCase: (record: Record<string, unknown>) => {
      tables.cases.set(record.id as string, record);
    },
    deleteJournalismCase: (id: string) => {
      tables.cases.delete(id);
      for (const key of Object.keys(tables)) {
        for (const [recordId, record] of tables[key]) {
          if (record.caseId === id) tables[key].delete(recordId);
        }
      }
    },
    listJournalismDocuments: (caseId: string) => byCase('documents', caseId),
    getJournalismDocument: (id: string) => tables.documents.get(id) || null,
    putJournalismDocument: (record: Record<string, unknown>) => {
      tables.documents.set(record.id as string, record);
    },
    deleteJournalismDocument: (id: string) => tables.documents.delete(id),
    listJournalismMarkers: (caseId: string) => byCase('markers', caseId),
    putJournalismMarker: (record: Record<string, unknown>) => {
      tables.markers.set(record.id as string, record);
    },
    deleteJournalismMarker: (id: string) => tables.markers.delete(id),
    listJournalismTranscriptChunks: (caseId: string) =>
      byCase('transcripts', caseId).sort(
        (a, b) => (a.timestamp as number) - (b.timestamp as number),
      ),
    putJournalismTranscriptChunk: (record: Record<string, unknown>) => {
      tables.transcripts.set(record.id as string, record);
    },
    clearJournalismTranscript: (caseId: string) => {
      for (const [recordId, record] of tables.transcripts) {
        if (record.caseId === caseId) tables.transcripts.delete(recordId);
      }
    },
    listJournalismTimeline: (caseId: string) => byCase('timeline', caseId),
    putJournalismTimelineEvent: (record: Record<string, unknown>) => {
      tables.timeline.set(record.id as string, record);
    },
    deleteJournalismTimelineEvent: (id: string) => tables.timeline.delete(id),
    listJournalismNotes: (caseId: string) => byCase('notes', caseId),
    putJournalismNote: (record: Record<string, unknown>) => {
      tables.notes.set(record.id as string, record);
    },
    deleteJournalismNote: (id: string) => tables.notes.delete(id),
    listJournalismRedactions: (caseId: string) => byCase('redactions', caseId),
    listJournalismRedactionsForRecording: (recordingId: string) =>
      [...tables.redactions.values()].filter((r) => r.recordingId === recordingId),
    putJournalismRedaction: (record: Record<string, unknown>) => {
      tables.redactions.set(record.id as string, record);
    },
    getJournalismRedaction: (id: string) => tables.redactions.get(id) || null,
  };
};

describe('journalism domain — hashing', () => {
  it('sha256Buffer matches the known empty-string vector', () => {
    expect(sha256Buffer(Buffer.from(''))).toBe(
      'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    );
  });

  it('sha256File streams a real file and rejects a missing one', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'journalism-hash-'));
    const file = path.join(dir, 'recording.mp4');
    fs.writeFileSync(file, Buffer.from('fake recording bytes'));
    const expected = createHash('sha256').update('fake recording bytes').digest('hex');
    const { hash, bytes } = await sha256File(file);
    expect(hash).toBe(expected);
    expect(bytes).toBe(20);
    await expect(sha256File(path.join(dir, 'missing.mp4'))).rejects.toThrow();
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe('journalism domain — archive immutability', () => {
  let dir: string;
  let source: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'journalism-archive-'));
    source = path.join(dir, 'source.mp4');
    fs.writeFileSync(source, Buffer.from('unedited original footage'));
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('preserve stores a read-only copy with a hash manifest; re-preserve is refused', async () => {
    const archiveRoot = path.join(dir, 'archive');
    const manifest = await preserveRecording(
      { recordingId: 'rec-1', sourcePath: source, preservedBy: 'user-1', title: 'Rally' },
      { archiveRoot },
    );
    expect(manifest.hash).toBe(createHash('sha256').update('unedited original footage').digest('hex'));
    expect(manifest.immutable).toBe(true);
    const archivedPath = path.join(archiveRoot, 'rec-1', 'original.mp4');
    expect(fs.existsSync(archivedPath)).toBe(true);
    expect(fs.statSync(archivedPath).mode & 0o777).toBe(0o444);
    await expect(
      preserveRecording(
        { recordingId: 'rec-1', sourcePath: source, preservedBy: 'user-1' },
        { archiveRoot },
      ),
    ).rejects.toMatchObject({ code: 'ARCHIVE_ALREADY_PRESERVED' });
  });

  it('assertArchiveMutable throws ARCHIVE_IMMUTABLE once preserved', async () => {
    const archiveRoot = path.join(dir, 'archive');
    expect(() => assertArchiveMutable(archiveRoot, 'rec-1', 'trimmed')).not.toThrow();
    await preserveRecording(
      { recordingId: 'rec-1', sourcePath: source, preservedBy: 'user-1' },
      { archiveRoot },
    );
    expect(() => assertArchiveMutable(archiveRoot, 'rec-1', 'trimmed')).toThrow(
      /cannot be trimmed/,
    );
    try {
      assertArchiveMutable(archiveRoot, 'rec-1', 'trimmed');
      expect.unreachable();
    } catch (error) {
      expect((error as { code?: string }).code).toBe('ARCHIVE_IMMUTABLE');
    }
  });

  it('verifyArchive detects a tampered original', async () => {
    const archiveRoot = path.join(dir, 'archive');
    await preserveRecording(
      { recordingId: 'rec-1', sourcePath: source, preservedBy: 'user-1' },
      { archiveRoot },
    );
    const ok = await verifyArchive({ recordingId: 'rec-1' }, { archiveRoot });
    expect(ok.ok).toBe(true);
    const archivedPath = path.join(archiveRoot, 'rec-1', 'original.mp4');
    fs.chmodSync(archivedPath, 0o644);
    fs.writeFileSync(archivedPath, Buffer.from('tampered footage'));
    const bad = await verifyArchive({ recordingId: 'rec-1' }, { archiveRoot });
    expect(bad.ok).toBe(false);
    expect(bad.actualHash).not.toBe(bad.hash);
    await expect(verifyArchive({ recordingId: 'rec-missing' }, { archiveRoot })).rejects.toMatchObject({
      code: 'ARCHIVE_NOT_FOUND',
    });
  });
});

describe('journalism domain — redaction + note protection', () => {
  it('buildRedactionFfmpegArgs draws time-boxed boxes and strips metadata', () => {
    const args = buildRedactionFfmpegArgs({
      inputPath: '/a/in.mp4',
      outputPath: '/a/out.mp4',
      regions: [{ x: 0.1, y: 0.2, w: 0.3, h: 0.4, startSeconds: 5, endSeconds: 9, label: 'face' }],
      stripMetadata: true,
    });
    expect(args).toContain('-map_metadata');
    expect(args).toContain('-1');
    const vf = args[args.indexOf('-vf') + 1];
    expect(vf).toContain('drawbox=');
    expect(vf).toContain("enable='between(t,5,9)'");
  });

  it('validateRedactionRegion rejects out-of-range rects and inverted windows', () => {
    expect(validateRedactionRegion({ x: 0, y: 0, w: 0.5, h: 0.5 })).toEqual([]);
    expect(validateRedactionRegion({ x: 1.2, y: 0, w: 0.5, h: 0.5 }).length).toBeGreaterThan(0);
    expect(
      validateRedactionRegion({ x: 0, y: 0, w: 0.5, h: 0.5, startSeconds: 10, endSeconds: 5 })
        .length,
    ).toBeGreaterThan(0);
  });

  it('redactExportMetadata strips identifying fields and flags the record', () => {
    const out = redactExportMetadata({
      title: 'Secret location',
      location: '123 Main St',
      tags: ['x'],
      duration: 42,
    });
    expect(out.title).toBeUndefined();
    expect(out.location).toBeUndefined();
    expect(out.duration).toBe(42);
    expect(out.redacted).toBe(true);
  });

  it('stripProtectedFields removes notes at any depth; broadcast payloads stay clean', () => {
    const payload = {
      case: { title: 'Rally', notes: [{ body: 'source name' }] },
      markers: [{ label: 'arrest', researchNotes: 'do not air' }],
      nested: { sourceIdentity: 'Jane', keep: 'yes' },
    };
    const clean = sanitizeForBroadcast(payload);
    expect(JSON.stringify(clean)).not.toContain('source name');
    expect(JSON.stringify(clean)).not.toContain('do not air');
    expect(JSON.stringify(clean)).not.toContain('Jane');
    expect((clean as { nested: { keep: string } }).nested.keep).toBe('yes');
    expect(stripProtectedFields({ notes: 'x', a: 1 })).toEqual({ a: 1 });
  });

  it('buildEvidenceExport includes markers/timeline/transcript but never notes', () => {
    const text = buildEvidenceExport({
      caseRecord: { id: 'c1', title: 'Rally' },
      documents: [{ title: 'permit.txt', mimeType: 'text/plain', bytes: 10, highlights: [{ text: 'denied', linkedTimestamp: 65 }] }],
      markers: [{ timestamp: 65, label: 'Permit denied on camera' }],
      timeline: [{ atSeconds: 65, title: 'Permit shown', description: 'Officer held it up' }],
      transcriptChunks: [{ timestamp: 60, text: 'You cannot film here.' }],
      archives: [{ recordingId: 'rec-1', hash: 'abc123', bytes: 99, preservedAt: '2026-12-04T00:00:00.000Z' }],
    });
    expect(text).toContain('Permit denied on camera');
    expect(text).toContain('[1:05]');
    expect(text).toContain('sha256 abc123');
    expect(text).toContain('Research notes are excluded');
  });
});

// ── Router integration ───────────────────────────────────────────────────

describe('journalism router', () => {
  let tmp: string;
  let docsDir: string;
  let archiveRoot: string;
  let exportsDir: string;
  let uploadsDir: string;
  let server: http.Server;
  let baseUrl: string;
  let auditEntries: Array<Record<string, unknown>>;
  let ffmpegCalls: string[][];
  let store: ReturnType<typeof createMemoryStore>;
  let currentUid = 'user-1';

  const fakeFfmpeg = async (args: string[]) => {
    ffmpegCalls.push(args);
    if (args[0] === '-version') return;
    const output = args[args.length - 1];
    fs.mkdirSync(path.dirname(output), { recursive: true });
    fs.writeFileSync(output, Buffer.from('redacted export bytes'));
  };

  const startServer = async () => {
    const app = express();
    app.use(express.json({ limit: '2mb' }));
    app.use((req, _res, next) => {
      (req as unknown as { auth: unknown }).auth = { session: { uid: currentUid } };
      next();
    });
    app.use(
      '/api/journalism',
      createJournalismRouter({
        storeApi: store as never,
        auditFn: (event: string, details: Record<string, unknown>) => {
          auditEntries.push({ event, ...details });
          return { ts: new Date().toISOString(), event, ...details };
        },
        docsDir,
        archiveRoot,
        exportsDir,
        uploadsDir,
        runFfmpegFn: fakeFfmpeg as never,
      }),
    );
    server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const address = server.address() as { port: number };
    baseUrl = `http://127.0.0.1:${address.port}`;
  };

  const api = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: body !== undefined ? { 'Content-Type': 'application/json' } : {},
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let json: unknown = null;
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
    return { status: res.status, json: json as Record<string, unknown> | null, text };
  };

  beforeEach(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'journalism-router-'));
    docsDir = path.join(tmp, 'docs');
    archiveRoot = path.join(tmp, 'archive');
    exportsDir = path.join(tmp, 'exports');
    uploadsDir = path.join(tmp, 'uploads');
    fs.mkdirSync(uploadsDir, { recursive: true });
    auditEntries = [];
    ffmpegCalls = [];
    store = createMemoryStore();
    currentUid = 'user-1';
    await startServer();
  });

  afterEach(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  const createCase = async (title = 'City Hall protest') => {
    const res = await api('POST', '/api/journalism/cases', { title });
    expect(res.status).toBe(201);
    return (res.json as { case: { id: string } }).case.id;
  };

  it('creates a case, documents with highlights, markers, transcript and timeline', async () => {
    const caseId = await createCase();

    // Source document upload (multipart text file).
    const form = new FormData();
    form.append('file', new Blob(['The permit was denied at noon. The crowd stayed peaceful.'], { type: 'text/plain' }), 'permit.txt');
    form.append('title', 'Permit denial note');
    const uploadRes = await fetch(`${baseUrl}/api/journalism/cases/${caseId}/documents`, {
      method: 'POST',
      body: form,
    });
    expect(uploadRes.status).toBe(201);
    const uploaded = (await uploadRes.json()) as { document: { id: string; textAvailable: boolean; textContent: string } };
    expect(uploaded.document.textAvailable).toBe(true);
    expect(uploaded.document.textContent).toContain('permit was denied');
    const docId = uploaded.document.id;

    // Highlight linked to a timestamp.
    const hl = await api('POST', `/api/journalism/cases/${caseId}/documents/${docId}/highlights`, {
      text: 'permit was denied',
      startOffset: 4,
      endOffset: 21,
      linkedTimestamp: 65,
    });
    expect(hl.status).toBe(201);
    const badHl = await api('POST', `/api/journalism/cases/${caseId}/documents/${docId}/highlights`, {
      text: 'x',
      startOffset: 10,
      endOffset: 5,
    });
    expect(badHl.status).toBe(400);

    // Timestamped evidence markers.
    const marker = await api('POST', `/api/journalism/cases/${caseId}/markers`, {
      label: 'Permit denied on camera',
      timestamp: 65,
      documentId: docId,
    });
    expect(marker.status).toBe(201);
    const markers = await api('GET', `/api/journalism/cases/${caseId}/markers`);
    expect((markers.json as { markers: Array<{ label: string }> }).markers).toHaveLength(1);

    // Transcript chunks + formats.
    const chunks = await api('POST', `/api/journalism/cases/${caseId}/transcript/chunks`, {
      chunks: [
        { text: 'You cannot film here.', timestamp: 60 },
        { text: 'This is a public sidewalk.', timestamp: 66 },
      ],
    });
    expect(chunks.status).toBe(201);
    const vtt = await api('GET', `/api/journalism/cases/${caseId}/transcript?format=vtt`);
    expect(vtt.text).toContain('WEBVTT');
    expect(vtt.text).toContain('You cannot film here.');
    const plain = await api('GET', `/api/journalism/cases/${caseId}/transcript?format=text`);
    expect(plain.text).toContain('public sidewalk');

    // Investigative timeline.
    const event = await api('POST', `/api/journalism/cases/${caseId}/timeline`, {
      title: 'Permit shown on camera',
      description: 'Officer held the denial up to the lens.',
      atSeconds: 65,
      markerId: (marker.json as { marker: { id: string } }).marker.id,
      documentId: docId,
    });
    expect(event.status).toBe(201);
    const timeline = await api('GET', `/api/journalism/cases/${caseId}/timeline`);
    expect((timeline.json as { events: unknown[] }).events).toHaveLength(1);
  });

  it('keeps research notes out of evidence exports', async () => {
    const caseId = await createCase();
    const note = await api('POST', `/api/journalism/cases/${caseId}/notes`, {
      body: 'Source is Officer Jane Doe, badge 4417 — DO NOT AIR.',
    });
    expect(note.status).toBe(201);
    await api('POST', `/api/journalism/cases/${caseId}/markers`, {
      label: 'Arrest on camera',
      timestamp: 120,
    });

    const notes = await api('GET', `/api/journalism/cases/${caseId}/notes`);
    expect((notes.json as { notes: Array<{ body: string }> }).notes[0].body).toContain('Jane Doe');

    const exported = await api('GET', `/api/journalism/cases/${caseId}/export`);
    expect(exported.status).toBe(200);
    expect(exported.text).not.toContain('Jane Doe');
    expect(exported.text).not.toContain('4417');
    expect(exported.text).toContain('Arrest on camera');

    const exportedJson = await api('GET', `/api/journalism/cases/${caseId}/export?format=json`);
    expect(JSON.stringify(exportedJson.json)).not.toContain('Jane Doe');
    expect(JSON.stringify(exportedJson.json)).not.toContain('notes');
  });

  it('another user cannot see a case (404, no leak)', async () => {
    const caseId = await createCase();
    currentUid = 'user-2';
    const res = await api('GET', `/api/journalism/cases/${caseId}`);
    expect(res.status).toBe(404);
    const notes = await api('GET', `/api/journalism/cases/${caseId}/notes`);
    expect(notes.status).toBe(404);
  });

  it('preserve → verify → trim refused (409) → redact audited → clip leaves original intact', async () => {
    const sourcePath = path.join(uploadsDir, 'rally.mp4');
    fs.writeFileSync(sourcePath, Buffer.from('unedited rally footage'));

    const preserved = await api('POST', '/api/journalism/archive/rec-9/preserve', {
      sourcePath: 'rally.mp4',
      title: 'Rally',
    });
    expect(preserved.status).toBe(201);
    const manifest = (preserved.json as { archive: { hash: string } }).archive;
    expect(manifest.hash).toBe(createHash('sha256').update('unedited rally footage').digest('hex'));

    const again = await api('POST', '/api/journalism/archive/rec-9/preserve', {
      sourcePath: 'rally.mp4',
    });
    expect(again.status).toBe(409);

    const verified = await api('GET', '/api/journalism/archive/rec-9/verify');
    expect((verified.json as { verification: { ok: boolean } }).verification.ok).toBe(true);

    const trim = await api('POST', '/api/journalism/archive/rec-9/trim', {
      startSeconds: 0,
      endSeconds: 10,
    });
    expect(trim.status).toBe(409);
    expect((trim.json as { code: string }).code).toBe('ARCHIVE_IMMUTABLE');

    // Controlled redaction: visual region + metadata strip, audited.
    const redacted = await api('POST', '/api/journalism/archive/rec-9/redact', {
      regions: [{ x: 0.1, y: 0.1, w: 0.4, h: 0.3, startSeconds: 5, endSeconds: 12, label: 'bystander face' }],
      stripMetadata: true,
    });
    expect(redacted.status).toBe(201);
    const record = (redacted.json as { redaction: { outputPath: string; sourceHash: string } }).redaction;
    expect(fs.existsSync(record.outputPath)).toBe(true);
    expect(record.sourceHash).toBe(manifest.hash);
    const audit = auditEntries.find((e) => e.event === 'journalism.redaction');
    expect(audit).toBeTruthy();
    expect(audit?.actor).toBe('user-1');
    expect(audit?.recordingId).toBe('rec-9');
    expect(audit?.regionLabels).toEqual(['bystander face']);
    expect(audit?.stripMetadata).toBe(true);

    // Too many regions / bad region rejected.
    const tooMany = await api('POST', '/api/journalism/archive/rec-9/redact', {
      regions: Array.from({ length: 21 }, () => ({ x: 0, y: 0, w: 0.1, h: 0.1 })),
    });
    expect(tooMany.status).toBe(400);

    // Derivative clip: original hash still verifies afterwards.
    const clip = await api('POST', '/api/journalism/archive/rec-9/clip', {
      startSeconds: 0,
      endSeconds: 30,
    });
    expect(clip.status).toBe(201);
    const after = await api('GET', '/api/journalism/archive/rec-9/verify');
    expect((after.json as { verification: { ok: boolean } }).verification.ok).toBe(true);
    expect(ffmpegCalls.some((args) => args.join(' ').includes('drawbox'))).toBe(true);
  });

  it('hash endpoint reports SHA-256 over a stored recording file', async () => {
    const sourcePath = path.join(uploadsDir, 'clip.mp4');
    fs.writeFileSync(sourcePath, Buffer.from('clip bytes'));
    const res = await api('POST', '/api/journalism/recordings/rec-2/hash', {
      sourcePath: 'clip.mp4',
    });
    expect(res.status).toBe(200);
    expect((res.json as { integrity: { hash: string; algorithm: string } }).integrity).toMatchObject({
      algorithm: 'sha256',
      hash: createHash('sha256').update('clip bytes').digest('hex'),
    });
    const missing = await api('POST', '/api/journalism/recordings/rec-2/hash', {
      sourcePath: 'nope.mp4',
    });
    expect(missing.status).toBe(404);
    const traversal = await api('POST', '/api/journalism/recordings/rec-2/hash', {
      sourcePath: '/etc/passwd',
    });
    expect(traversal.status).toBe(400);
  });

  it('redact fails honestly when ffmpeg is unavailable', async () => {
    const sourcePath = path.join(uploadsDir, 'rally2.mp4');
    fs.writeFileSync(sourcePath, Buffer.from('footage'));
    await api('POST', '/api/journalism/archive/rec-10/preserve', { sourcePath: 'rally2.mp4' });
    // Swap the runner for one that always fails the -version probe.
    // (Rebuild the app with a failing runner.)
    await new Promise<void>((resolve) => server.close(() => resolve()));
    const app = express();
    app.use(express.json({ limit: '2mb' }));
    app.use((req, _res, next) => {
      (req as unknown as { auth: unknown }).auth = { session: { uid: 'user-1' } };
      next();
    });
    app.use(
      '/api/journalism',
      createJournalismRouter({
        storeApi: store as never,
        auditFn: () => ({} as never),
        docsDir,
        archiveRoot,
        exportsDir,
        uploadsDir,
        runFfmpegFn: (async () => {
          throw new Error('ffmpeg: not found');
        }) as never,
      }),
    );
    server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const address = server.address() as { port: number };
    baseUrl = `http://127.0.0.1:${address.port}`;
    const res = await api('POST', '/api/journalism/archive/rec-10/redact', {
      regions: [{ x: 0, y: 0, w: 0.2, h: 0.2 }],
    });
    expect(res.status).toBe(501);
  });
});

describe('journalism store (real store.js, local mode)', () => {
  it('persists cases, markers and notes to the local data dir', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'journalism-store-'));
    const ORIGINAL_ENV = { ...process.env };
    process.env.CHATSCREAM_DATA_DIR = dir;
    process.env.IDENTITY_STORAGE_MODE = 'local';
    delete process.env.POSTGRES_URL;
    delete process.env.DATABASE_URL;
    try {
      vi.resetModules();
      const storeModule = await import('../store.js');
      const record = {
        id: 'case-store-1',
        userId: 'user-1',
        title: 'Store check',
        description: '',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      storeModule.putJournalismCase(record);
      expect(storeModule.getJournalismCase('case-store-1')?.title).toBe('Store check');
      storeModule.putJournalismMarker({
        id: 'm-1',
        caseId: 'case-store-1',
        userId: 'user-1',
        label: 'marker',
        timestamp: 5,
        createdAt: new Date().toISOString(),
      });
      expect(storeModule.listJournalismMarkers('case-store-1')).toHaveLength(1);
      storeModule.putJournalismNote({
        id: 'n-1',
        caseId: 'case-store-1',
        userId: 'user-1',
        body: 'protected',
        protected: true,
        createdAt: new Date().toISOString(),
      });
      expect(storeModule.listJournalismNotes('case-store-1')).toHaveLength(1);
      // Durable on disk: runtime.json in the data dir holds the records.
      const saved = JSON.parse(fs.readFileSync(path.join(dir, 'runtime.json'), 'utf8'));
      expect(saved.journalism.cases['case-store-1'].title).toBe('Store check');
      storeModule.deleteJournalismCase('case-store-1');
      expect(storeModule.getJournalismCase('case-store-1')).toBeNull();
      expect(storeModule.listJournalismMarkers('case-store-1')).toHaveLength(0);
      expect(storeModule.listJournalismNotes('case-store-1')).toHaveLength(0);
    } finally {
      process.env = ORIGINAL_ENV;
      vi.resetModules();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
