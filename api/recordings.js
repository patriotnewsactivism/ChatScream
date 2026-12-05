import {
  applyAccessOverrides,
  getSession,
  getUserByUid,
  initIdentityStorage,
  putUser,
} from '../server/store.js';
import {
  quotaBytesForPlan,
  recordingExpiresAt,
  retentionDaysForPlan,
  storageSummary,
  pruneExpiredRecordings,
} from '../server/services/recordingPolicy.js';
import {
  buildTranscriptSrt,
  buildTranscriptVtt,
  normalizeTranscriptChunks,
} from '../server/services/recordingDvr.js';
import { deleteRecordingObject } from '../server/storage.js';

let initPromise = null;
const ensureStore = () => {
  if (!initPromise) initPromise = initIdentityStorage();
  return initPromise;
};

const readBearer = (req) => {
  const value = String(req.headers.authorization || '');
  return value.startsWith('Bearer ') ? value.slice(7).trim() : '';
};

const authenticate = async (req) => {
  await ensureStore();
  const token = readBearer(req);
  if (!token) return null;
  const session = await getSession(token);
  if (!session) return null;
  const record = await getUserByUid(session.uid);
  if (!record) return null;
  const profile = applyAccessOverrides({
    ...record.profile,
    uid: record.uid,
    email: record.email,
  });
  return { token, session, record, profile };
};

const cleanRecordings = (profile) =>
  (Array.isArray(profile?.recordings) ? profile.recordings : [])
    .filter((item) => item && typeof item === 'object')
    .slice(-200);

const MAX_TRANSCRIPT_CHUNKS = 2000;

export default async function handler(req, res) {
  const auth = await authenticate(req);
  if (!auth) {
    res.status(401).json({ message: 'Authentication required.' });
    return;
  }

  const plan = String(auth.profile?.subscription?.plan || 'free');
  // Item 25: the account's own retention control (Privacy page) may
  // shorten retention below the plan default; it never extends it.
  const userRetentionDays = auth.profile?.retention?.recordingsDays;
  const quotaBytes = quotaBytesForPlan(plan);
  let recordings = cleanRecordings(auth.profile);

  // Automatic retention: expired recordings are pruned from the account
  // on read, and their storage keys are reported so a storage cleanup
  // pass can delete the objects themselves.
  const { kept, removed } = pruneExpiredRecordings(recordings, plan, new Date(), userRetentionDays);
  if (removed.length > 0) {
    recordings = kept;
    const nextProfile = { ...auth.profile, recordings: kept.slice(-200) };
    await putUser({ ...auth.record, profile: nextProfile });
    auth.profile = nextProfile;
  }
  const retentionRemoved = removed.map((item) => ({
    id: item.id,
    storageKey: item.storageKey,
    audioStorageKey: item.audioStorageKey || null,
  }));

  const usedBytes = recordings.reduce((sum, item) => sum + Math.max(0, Number(item.sizeBytes) || 0), 0);
  const storage = {
    ...storageSummary(recordings, plan, userRetentionDays),
    retentionDays: retentionDaysForPlan(plan, userRetentionDays),
  };

  if (req.method === 'GET') {
    const id = String(req.query?.id || '').trim();
    const format = String(req.query?.format || '').trim().toLowerCase();
    if (id && (format === 'vtt' || format === 'srt')) {
      const recording = recordings.find((item) => item.id === id);
      if (!recording) {
        res.status(404).json({ message: 'Recording not found.' });
        return;
      }
      if (!recording.transcriptVtt && !recording.transcriptSrt) {
        res.status(404).json({ message: 'No transcript stored for this recording.' });
        return;
      }
      const body = format === 'vtt'
        ? recording.transcriptVtt || buildTranscriptVtt(recording.transcriptChunks || [])
        : recording.transcriptSrt || buildTranscriptSrt(recording.transcriptChunks || []);
      res.setHeader('Content-Type', format === 'vtt' ? 'text/vtt; charset=utf-8' : 'text/plain; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="chatscream-${id}.${format}"`);
      res.status(200).send(body);
      return;
    }
    if (id) {
      const recording = recordings.find((item) => item.id === id);
      if (!recording) {
        res.status(404).json({ message: 'Recording not found.' });
        return;
      }
      res.status(200).json({ recording, storage });
      return;
    }
    res.status(200).json({
      recordings: [...recordings].sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))),
      storage,
      retention: { removed: retentionRemoved },
    });
    return;
  }

  if (req.method === 'POST') {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const id = String(body.id || '').trim();
    const url = String(body.url || '').trim();
    const storageKey = String(body.storageKey || '').trim();
    const sizeBytes = Math.max(0, Number(body.sizeBytes) || 0);
    const durationSeconds = Math.max(0, Number(body.durationSeconds) || 0);

    if (
      !id ||
      (url && !/^https:\/\//i.test(url)) ||
      !storageKey.startsWith('recordings/') ||
      sizeBytes <= 0
    ) {
      res.status(400).json({ message: 'Invalid recording metadata.' });
      return;
    }

    if (quotaBytes <= 0 || usedBytes + sizeBytes > quotaBytes) {
      res.status(403).json({ message: 'Cloud recording storage quota exceeded for this plan.' });
      return;
    }

    // Optional live-caption transcript, stored as WebVTT + SRT so the
    // recording page can offer downloadable transcripts.
    const transcriptChunks = normalizeTranscriptChunks(body.transcript || []).slice(0, MAX_TRANSCRIPT_CHUNKS);
    const audioStorageKey = String(body.audioStorageKey || '').trim();
    const audioUrl = String(body.audioUrl || '').trim();

    const item = {
      id,
      title: String(body.title || `Live show ${new Date().toLocaleDateString()}`).slice(0, 160),
      url,
      storageKey,
      ...(audioStorageKey.startsWith('recordings/') ? { audioStorageKey } : {}),
      ...(audioUrl && /^https:\/\//i.test(audioUrl) ? { audioUrl } : {}),
      sizeBytes,
      durationSeconds,
      format: String(body.format || 'mkv').slice(0, 20),
      createdAt: String(body.createdAt || new Date().toISOString()),
      expiresAt: recordingExpiresAt(String(body.createdAt || new Date().toISOString()), plan, userRetentionDays),
      retentionDays: retentionDaysForPlan(plan, userRetentionDays),
      ...(transcriptChunks.length > 0
        ? {
            hasTranscript: true,
            transcriptChunks,
            transcriptVtt: buildTranscriptVtt(transcriptChunks),
            transcriptSrt: buildTranscriptSrt(transcriptChunks),
          }
        : {}),
      destinations: Array.isArray(body.destinations)
        ? body.destinations.map((value) => String(value).slice(0, 40)).slice(0, 12)
        : [],
    };

    const next = recordings.filter((recording) => recording.id !== item.id);
    next.push(item);

    const nextProfile = {
      ...auth.profile,
      recordings: next.slice(-200),
    };
    await putUser({ ...auth.record, profile: nextProfile });

    res.status(201).json({ recording: item });
    return;
  }

  if (req.method === 'DELETE') {
    const id = String(req.query?.id || bodyId(req) || '').trim();
    if (!id) {
      res.status(400).json({ message: 'Recording id is required.' });
      return;
    }
    const recording = recordings.find((item) => item.id === id);
    if (!recording) {
      res.status(404).json({ message: 'Recording not found.' });
      return;
    }
    const next = recordings.filter((item) => item.id !== id);
    const nextProfile = { ...auth.profile, recordings: next.slice(-200) };
    await putUser({ ...auth.record, profile: nextProfile });

    // Best effort: delete the stored objects too. A storage failure
    // must not resurrect the record — the keys are reported instead.
    let storageDeleted = false;
    const storageErrors = [];
    for (const key of [recording.storageKey, recording.audioStorageKey].filter(Boolean)) {
      try {
        if (await deleteRecordingObject(key)) storageDeleted = true;
      } catch (error) {
        storageErrors.push(String(error?.message || error));
      }
    }

    res.status(200).json({
      deleted: id,
      storageDeleted,
      storageKeys: [recording.storageKey, recording.audioStorageKey].filter(Boolean),
      ...(storageErrors.length > 0 ? { storageErrors } : {}),
    });
    return;
  }

  res.setHeader('Allow', 'GET, POST, DELETE');
  res.status(405).json({ message: 'Method not allowed.' });
}

const bodyId = (req) => {
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  return String(body.id || '');
};
