import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import Redis from 'ioredis';
import { drizzle } from 'drizzle-orm/node-postgres';
import { eq } from 'drizzle-orm';
import * as schema from './db/schema.js';
import { runDatabaseMigrations } from './db/migrate.js';
import { decryptPlatformRecord, encryptPlatformRecord } from './services/credentialVault.js';

const envDataDir = String(process.env.CHATSCREAM_DATA_DIR || '').trim();
const defaultDataDir = process.env.VERCEL
  ? path.join('/tmp', 'chatscream')
  : path.join(process.cwd(), 'server', 'data');

const DATA_DIR = envDataDir || defaultDataDir;
const DATA_FILE = path.join(DATA_DIR, 'runtime.json');

const nowIso = () => new Date().toISOString();
const normalizeEmail = (value = '') => value.trim().toLowerCase();
const normalizeCode = (value = '') => value.trim().toUpperCase();

// Root admins — always treated as admin regardless of what's persisted in
// the `access` config (which lives in a local file/tmp dir, not the durable
// Postgres store, and can be wiped or start fresh on a new deployment).
const ROOT_ADMIN_EMAILS = [
  'mreardon@wtpnews.org',
  'don@donmatthews.live',
  'patriotnewsactivism@gmail.com',
];
const parseBoolean = (value) =>
  ['1', 'true', 'yes', 'on'].includes(
    String(value || '')
      .trim()
      .toLowerCase(),
  );

const postgresUrl = String(process.env.POSTGRES_URL || process.env.DATABASE_URL || '').trim();
const redisUrl = String(process.env.REDIS_URL || '').trim();
const identityStorageMode = String(process.env.IDENTITY_STORAGE_MODE || 'managed')
  .trim()
  .toLowerCase();
const managedIdentityRequired = identityStorageMode !== 'local';
const managedIdentityConfigured = Boolean(postgresUrl);
const redisConfigured = Boolean(redisUrl);
let managedIdentityEnabled = managedIdentityConfigured && managedIdentityRequired;

let identityClients = null;
let identityInitPromise = null;

const sessionKey = (token) => `chatscream:session:${token}`;
const passwordResetTokenKey = (tokenHash) => `chatscream:password_reset:${tokenHash}`;
const ensureManagedIdentityAvailable = () => {
  if (managedIdentityRequired && !managedIdentityEnabled) {
    throw new Error(
      'Managed identity storage is required but unavailable. Configure POSTGRES_URL (and optionally REDIS_URL) or set IDENTITY_STORAGE_MODE=local for local development.',
    );
  }
};

const getIdentityClients = async () => {
  ensureManagedIdentityAvailable();
  if (!managedIdentityEnabled) return null;
  if (identityClients) return identityClients;
  if (identityInitPromise) return identityInitPromise;

  identityInitPromise = (async () => {
    const usePostgresTls = parseBoolean(process.env.POSTGRES_SSL);
    const pool = new Pool({
      connectionString: postgresUrl,
      connectionTimeoutMillis: 10000,
      ...(usePostgresTls ? { ssl: { rejectUnauthorized: false } } : {}),
    });

    await runDatabaseMigrations(pool);
    const db = drizzle(pool, { schema });

    let redis = null;
    if (redisConfigured) {
      try {
        const useRedisTls = parseBoolean(process.env.REDIS_TLS);
        redis = new Redis(redisUrl, {
          maxRetriesPerRequest: 2,
          ...(useRedisTls ? { tls: { rejectUnauthorized: false } } : {}),
        });
        await redis.ping();
      } catch (err) {
        console.warn('Redis connection failed, using Postgres for sessions:', err.message);
        redis = null;
      }
    }

    identityClients = { pool, db, redis };
    return identityClients;
  })().catch((error) => {
    console.error('Managed identity storage unavailable.', error);
    managedIdentityEnabled = false;
    identityClients = null;
    identityInitPromise = null;
    if (managedIdentityRequired) {
      throw error;
    }
    return null;
  });

  return identityInitPromise;
};

export const isManagedIdentityStorageEnabled = () => managedIdentityEnabled;
export const isManagedIdentityStorageRequired = () => managedIdentityRequired;
export const getIdentityStorageMode = () => {
  if (!managedIdentityEnabled) return 'local';
  if (identityClients?.redis) return 'postgres+redis';
  return 'postgres';
};

export const initIdentityStorage = async () => {
  if (managedIdentityRequired && !managedIdentityConfigured) {
    throw new Error(
      'Missing managed identity storage configuration. Set POSTGRES_URL and REDIS_URL (and optional TLS flags).',
    );
  }
  if (!managedIdentityEnabled) return 'local';
  const clients = await getIdentityClients();
  if (managedIdentityRequired && !clients) {
    throw new Error('Managed identity storage failed to initialize.');
  }
  if (!clients) return 'local';
  // Warm the runtime-config cache before the server accepts traffic, so the
  // first request already sees durable admin settings rather than defaults.
  await loadRuntimeConfig();
  return clients.redis ? 'postgres+redis' : 'postgres';
};

export const closeIdentityStorage = async () => {
  if (!identityClients) return;
  const { pool, redis } = identityClients;
  identityClients = null;
  identityInitPromise = null;
  try {
    await pool.end();
  } finally {
    if (redis) redis.disconnect();
  }
};

// --- Local File Storage Fallback ---
const baseState = () => ({
  users: {},
  usersByEmail: {},
  sessions: {},
  affiliates: {},
  referrals: [],
  config: {
    access: {
      admins: [...ROOT_ADMIN_EMAILS],
      betaTesters: [],
      adminUids: [],
      betaTesterUids: [],
      updatedAt: nowIso(),
      updatedBy: 'system',
    },
    oauth: {
      youtubeClientId: '',
      facebookAppId: '',
      twitchClientId: '',
      redirectUriBase: '',
      updatedAt: nowIso(),
      updatedBy: 'system',
    },
  },
  chatMessages: [],
  cloud: { sessions: {}, usage: {} },
  media: {},
  leaderboard: [],
  schedules: {},
  scenes: {},
  // Journalism workspace (Assembly Bible item 24): cases, source
  // documents + highlights, timestamped evidence markers, investigative
  // timeline events, broadcast transcripts and protected research notes.
  // Local-first like media/schedules/scenes; Postgres holds identity only.
  journalism: {
    cases: {},
    documents: {},
    markers: {},
    timeline: {},
    transcripts: {},
    notes: {},
    redactions: {},
  },
  passwordResetTokens: {},
});

let stateCache = null;
let saveTimer = null;
let persistenceEnabled = true;

export const loadState = () => {
  if (!stateCache) {
    if (fs.existsSync(DATA_FILE)) {
      try {
        stateCache = { ...baseState(), ...JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')) };
      } catch (e) {
        stateCache = baseState();
      }
    } else {
      stateCache = baseState();
    }
  }
  return stateCache;
};

const writeState = (updater) => {
  const current = loadState();
  updater(current);
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(DATA_FILE, JSON.stringify(current, null, 2));
};

export const flushState = () => {
  if (stateCache) fs.writeFileSync(DATA_FILE, JSON.stringify(stateCache, null, 2));
};

// --- USER OPERATIONS ---

export const putUser = async (record) => {
  if (managedIdentityEnabled) {
    const { db } = await getIdentityClients();
    await db
      .insert(schema.users)
      .values({
        uid: record.uid,
        email: normalizeEmail(record.email),
        passwordHash: record.passwordHash,
        profile: record.profile || {},
      })
      .onConflictDoUpdate({
        target: schema.users.uid,
        set: {
          email: normalizeEmail(record.email),
          passwordHash: record.passwordHash,
          profile: record.profile || {},
          updatedAt: new Date(),
        },
      });
    return;
  }
  ensureManagedIdentityAvailable();

  writeState((state) => {
    state.users[record.uid] = record;
    state.usersByEmail[normalizeEmail(record.email)] = record.uid;
  });
};

export const getUserByUid = async (uid) => {
  if (!uid) return null;
  if (managedIdentityEnabled) {
    const { db } = await getIdentityClients();
    const result = await db.query.users.findFirst({
      where: eq(schema.users.uid, uid),
    });
    if (!result) return null;
    return { ...result, passwordHash: result.passwordHash }; // normalize naming
  }
  ensureManagedIdentityAvailable();
  return loadState().users[uid] || null;
};

export const getUserByEmail = async (email) => {
  const norm = normalizeEmail(email);
  if (managedIdentityEnabled) {
    const { db } = await getIdentityClients();
    const result = await db.query.users.findFirst({
      where: eq(schema.users.email, norm),
    });
    return result || null;
  }
  ensureManagedIdentityAvailable();
  const uid = loadState().usersByEmail[norm];
  return uid ? loadState().users[uid] : null;
};

export const listUsers = async () => {
  if (managedIdentityEnabled) {
    const { db } = await getIdentityClients();
    return await db.select().from(schema.users);
  }
  ensureManagedIdentityAvailable();
  return Object.values(loadState().users);
};

// --- SESSION OPERATIONS ---

export const saveSession = async (session) => {
  if (managedIdentityEnabled) {
    const { redis, pool } = await getIdentityClients();
    const ttl = Math.floor((new Date(session.expiresAt).getTime() - Date.now()) / 1000);
    if (ttl > 0) {
      if (redis) {
        await redis.set(sessionKey(session.token), JSON.stringify(session), 'EX', ttl);
      } else {
        await pool.query(
          `INSERT INTO chatscream_sessions (token, data, expires_at) VALUES ($1, $2, $3)
           ON CONFLICT (token) DO UPDATE SET data = $2, expires_at = $3`,
          [session.token, JSON.stringify(session), session.expiresAt],
        );
      }
    }
    return;
  }
  ensureManagedIdentityAvailable();
  writeState((state) => {
    state.sessions[session.token] = session;
  });
};

export const getSession = async (token) => {
  if (managedIdentityEnabled) {
    const { redis, pool } = await getIdentityClients();
    if (redis) {
      const data = await redis.get(sessionKey(token));
      return data ? JSON.parse(data) : null;
    } else {
      const result = await pool.query(
        'SELECT data FROM chatscream_sessions WHERE token = $1 AND expires_at > NOW()',
        [token],
      );
      return result.rows[0]?.data || null;
    }
  }
  ensureManagedIdentityAvailable();
  return loadState().sessions[token] || null;
};

export const removeSession = async (token) => {
  if (managedIdentityEnabled) {
    const { redis, pool } = await getIdentityClients();
    if (redis) {
      await redis.del(sessionKey(token));
    } else {
      await pool.query('DELETE FROM chatscream_sessions WHERE token = $1', [token]);
    }
    return;
  }
  ensureManagedIdentityAvailable();
  writeState((state) => {
    delete state.sessions[token];
  });
};

/**
 * List a user's sessions (Assembly Bible item 25: session management).
 * Sessions are 1h TTL and keyed by token, so this scans the session store
 * for the uid — bounded (2,000 keys) so a large Redis keyspace cannot hang
 * the account page. Each entry is { token, uid, expiresAt }; the client
 * only ever sees a token preview, never the full token.
 */
export const listSessionsByUid = async (uid) => {
  if (!uid) return [];
  if (managedIdentityEnabled) {
    const { redis, pool } = await getIdentityClients();
    if (redis) {
      const tokens = [];
      let cursor = '0';
      do {
        const [next, keys] = await redis.scan(
          cursor,
          'MATCH',
          'chatscream:session:*',
          'COUNT',
          200,
        );
        cursor = next;
        for (const key of keys) tokens.push(key.slice('chatscream:session:'.length));
        if (tokens.length > 2000) break;
      } while (cursor !== '0');
      if (tokens.length === 0) return [];
      const raw = await redis.mget(tokens.map(sessionKey));
      return raw
        .map((value) => {
          try {
            return value ? JSON.parse(value) : null;
          } catch {
            return null;
          }
        })
        .filter((session) => session && session.uid === uid);
    }
    const result = await pool.query(
      "SELECT data FROM chatscream_sessions WHERE data->>'uid' = $1",
      [uid],
    );
    return result.rows.map((row) => row.data).filter(Boolean);
  }
  ensureManagedIdentityAvailable();
  return Object.values(loadState().sessions || {}).filter((session) => session?.uid === uid);
};

/** Revoke every session for `uid` except `keepToken` (the current one). */
export const removeSessionsByUidExcept = async (uid, keepToken) => {
  const sessions = await listSessionsByUid(uid);
  let removed = 0;
  for (const session of sessions) {
    if (session?.token && session.token !== keepToken) {
      await removeSession(session.token);
      removed += 1;
    }
  }
  return removed;
};

/**
 * Delete a user record and all of their sessions (account deletion,
 * item 25). Returns true when a record existed.
 */
export const deleteUser = async (uid) => {
  if (!uid) return false;
  if (managedIdentityEnabled) {
    const { db } = await getIdentityClients();
    await db.delete(schema.users).where(eq(schema.users.uid, uid));
    const sessions = await listSessionsByUid(uid);
    for (const session of sessions) {
      if (session?.token) await removeSession(session.token);
    }
    return true;
  }
  ensureManagedIdentityAvailable();
  const record = loadState().users[uid] || null;
  writeState((state) => {
    if (record) delete state.usersByEmail[normalizeEmail(record.email)];
    delete state.users[uid];
    for (const [token, session] of Object.entries(state.sessions || {})) {
      if (session?.uid === uid) delete state.sessions[token];
    }
  });
  return Boolean(record);
};

// --- SUPPORT REQUESTS (item 25) -------------------------------------------------
// Operational data, not identity: file-backed in server/data regardless of
// identity mode, same pattern as the scream ledger's JSONL file.
const SUPPORT_FILE = path.join(DATA_DIR, 'support-requests.json');

const loadSupportRequests = () => {
  try {
    if (!fs.existsSync(SUPPORT_FILE)) return [];
    const parsed = JSON.parse(fs.readFileSync(SUPPORT_FILE, 'utf8'));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
};

export const addSupportRequest = (entry) => {
  const record = {
    id: randomUUID(),
    createdAt: nowIso(),
    status: 'open',
    ...entry,
  };
  const all = loadSupportRequests();
  all.push(record);
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(SUPPORT_FILE, JSON.stringify(all, null, 2));
  return record;
};

/** Newest first. Admins see all; users see only their own email's requests. */
export const listSupportRequests = ({ email, limit = 100 } = {}) => {
  const all = loadSupportRequests();
  const filtered = email
    ? all.filter((item) => normalizeEmail(item.email) === normalizeEmail(email))
    : all;
  return filtered.slice(-Math.max(1, limit)).reverse();
};

// --- PASSWORD RESET TOKEN OPERATIONS ---

export const savePasswordResetToken = async (tokenRecord) => {
  if (managedIdentityEnabled) {
    const { redis, pool } = await getIdentityClients();
    const ttl = Math.floor((new Date(tokenRecord.expiresAt).getTime() - Date.now()) / 1000);
    if (ttl > 0) {
      if (redis) {
        await redis.set(
          passwordResetTokenKey(tokenRecord.tokenHash),
          JSON.stringify(tokenRecord),
          'EX',
          ttl,
        );
      } else {
        await pool.query(
          `INSERT INTO chatscream_reset_tokens (token_hash, data, expires_at) VALUES ($1, $2, $3)
           ON CONFLICT (token_hash) DO UPDATE SET data = $2, expires_at = $3`,
          [tokenRecord.tokenHash, JSON.stringify(tokenRecord), tokenRecord.expiresAt],
        );
      }
    }
    return;
  }
  ensureManagedIdentityAvailable();
  writeState((state) => {
    state.passwordResetTokens[tokenRecord.tokenHash] = tokenRecord;
  });
};

export const consumePasswordResetToken = async (tokenHash) => {
  if (!tokenHash) return null;
  if (managedIdentityEnabled) {
    const { redis, pool } = await getIdentityClients();
    let tokenRecord;
    if (redis) {
      const key = passwordResetTokenKey(tokenHash);
      const [raw] = await redis.multi().get(key).del(key).exec();
      const data = Array.isArray(raw) && raw.length > 1 ? raw[1] : null;
      if (!data) return null;
      tokenRecord = JSON.parse(data);
    } else {
      const result = await pool.query(
        'DELETE FROM chatscream_reset_tokens WHERE token_hash = $1 AND expires_at > NOW() RETURNING data',
        [tokenHash],
      );
      if (!result.rows[0]) return null;
      tokenRecord = result.rows[0].data;
    }
    const expiresAt = new Date(tokenRecord.expiresAt).getTime();
    if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
      return null;
    }
    return tokenRecord;
  }
  ensureManagedIdentityAvailable();
  const existing = loadState().passwordResetTokens[tokenHash];
  if (!existing) return null;
  writeState((state) => {
    delete state.passwordResetTokens[tokenHash];
  });
  const expiresAt = new Date(existing.expiresAt).getTime();
  if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
    return null;
  }
  return existing;
};

// --- CONFIG & APP STATE ---

// --- RUNTIME CONFIG ---
//
// Admin-portal settings (OAuth client IDs, access lists) are durable in the
// managed store. They used to live only in runtime.json on the container's
// local disk, which Cloud Run discards on every cold start, scale-to-zero and
// new revision — so a setting saved in the admin portal silently reverted.
//
// Reads stay synchronous because they happen inside request handlers and
// profile mapping. A memory cache backs them, hydrated at boot by
// loadRuntimeConfig() and refreshed in the background so other instances
// converge after an admin change.
const CONFIG_REFRESH_MS = 30_000;
let configCache = null;
let configCacheLoadedAt = 0;
let configRefreshPromise = null;

const configFromLocalState = () => ({ ...loadState().config });

const readConfigFromDatabase = async () => {
  const clients = await getIdentityClients();
  if (!clients) return null;
  const { pool } = clients;
  const result = await pool.query('SELECT key, value FROM chatscream_config');
  const loaded = {};
  for (const row of result.rows) {
    loaded[row.key] = row.value;
  }
  // Seed defaults for keys the database has never been given, so a fresh
  // deployment still reports root admins rather than an empty access list.
  return { ...baseState().config, ...loaded };
};

const refreshRuntimeConfig = async () => {
  if (configRefreshPromise) return configRefreshPromise;
  configRefreshPromise = (async () => {
    try {
      const loaded = managedIdentityEnabled ? await readConfigFromDatabase() : null;
      configCache = loaded || configFromLocalState();
      configCacheLoadedAt = Date.now();
      return configCache;
    } finally {
      configRefreshPromise = null;
    }
  })();
  return configRefreshPromise;
};

export const loadRuntimeConfig = async () => refreshRuntimeConfig();

export const getConfig = (key) => {
  if (!configCache) {
    // Not hydrated yet (or local mode): fall back to the file-backed state so
    // reads never block, and kick a load so later reads see durable values.
    if (managedIdentityEnabled) void refreshRuntimeConfig().catch(() => {});
    return configFromLocalState()[key];
  }
  if (managedIdentityEnabled && Date.now() - configCacheLoadedAt > CONFIG_REFRESH_MS) {
    void refreshRuntimeConfig().catch(() => {});
  }
  return configCache[key];
};

export const setConfig = async (key, value, updatedBy) => {
  const record = {
    ...value,
    updatedAt: new Date().toISOString(),
    updatedBy: updatedBy || 'system',
  };

  if (managedIdentityEnabled) {
    const clients = await getIdentityClients();
    if (clients) {
      await clients.pool.query(
        `INSERT INTO chatscream_config (key, value, updated_by, updated_at)
         VALUES ($1, $2::jsonb, $3, NOW())
         ON CONFLICT (key) DO UPDATE
           SET value = EXCLUDED.value,
               updated_by = EXCLUDED.updated_by,
               updated_at = NOW()`,
        [key, JSON.stringify(record), record.updatedBy],
      );
      configCache = { ...(configCache || baseState().config), [key]: record };
      configCacheLoadedAt = Date.now();
      return record;
    }
  }

  writeState((state) => {
    state.config[key] = record;
  });
  configCache = { ...(configCache || {}), [key]: record };
  configCacheLoadedAt = Date.now();
  return record;
};

export const listMediaAssets = () => Object.values(loadState().media || {});
export const addMediaAsset = (asset) =>
  writeState((state) => {
    state.media[asset.id] = asset;
  });
export const removeMediaAsset = (id) =>
  writeState((state) => {
    delete state.media[id];
  });

export const createUserProfile = (data) => ({
  ...data,
  subscription: { plan: 'free', status: 'active' },
  connectedPlatforms: {},
});

export const getPublicProfile = (record) => ({
  uid: record.uid,
  email: record.email,
  displayName: record.profile?.displayName || record.email.split('@')[0],
  photoURL: record.profile?.photoURL || '',
});

const CONNECTED_PLATFORM_SECRET_FIELDS = new Set([
  'accessToken',
  'refreshToken',
  'clientSecret',
  'streamKey',
]);

export const getConnectedPlatformsSummary = (platforms = {}) =>
  Object.fromEntries(
    Object.entries(platforms).map(([platform, account]) => {
      if (!account || typeof account !== 'object') return [platform, account];
      return [
        platform,
        Object.fromEntries(
          Object.entries(account).filter(([key]) => !CONNECTED_PLATFORM_SECRET_FIELDS.has(key)),
        ),
      ];
    }),
  );

// Full profile — only for the record owner (or admin) to see, never for
// cross-user lookups. Includes billing, connected destinations, and
// affiliate data that getPublicProfile intentionally omits.
export const getOwnProfile = (record) => ({
  ...getPublicProfile(record),
  createdAt: record.profile?.createdAt,
  role: record.profile?.role,
  betaTester: Boolean(record.profile?.betaTester),
  subscription: record.profile?.subscription,
  usage: record.profile?.usage,
  affiliate: record.profile?.affiliate,
  settings: record.profile?.settings,
  // Item 25: MFA status (never the secret), team role and retention prefs.
  // The TOTP secret lives in profile.mfa.secret and is never serialized.
  mfa: { enabled: Boolean(record.profile?.mfa?.enabled) },
  teamRole: record.profile?.teamRole || null,
  teamOwnerUid: record.profile?.teamOwnerUid || null,
  retention: record.profile?.retention || null,
  onboarding: record.profile?.onboarding || null,
  connectedPlatforms: getConnectedPlatformsSummary(record.profile?.connectedPlatforms),
});

export const setConnectedPlatform = async (uid, platform, value) => {
  const user = await getUserByUid(uid);
  if (user) {
    if (!user.profile.connectedPlatforms) user.profile.connectedPlatforms = {};
    // Credential fields (access/refresh tokens, stream keys) are
    // encrypted at rest (server/services/credentialVault.js). Legacy
    // plaintext rows decrypt transparently and re-encrypt on next write.
    user.profile.connectedPlatforms[platform] = encryptPlatformRecord(value);
    await putUser(user);
  }
};

/** Forget one connected platform for a user (OAuth disconnect). Tokens are
 *  revoked by the caller first where the provider supports it; this only
 *  drops the stored record. */
export const removeConnectedPlatform = async (uid, platform) => {
  const user = await getUserByUid(uid);
  if (user?.profile?.connectedPlatforms?.[platform]) {
    delete user.profile.connectedPlatforms[platform];
    await putUser(user);
  }
};

/** Decrypting read of one connected platform (tokens usable as-is). */
export const getConnectedPlatform = async (uid, platform) => {
  const user = await getUserByUid(uid);
  const record = user?.profile?.connectedPlatforms?.[platform] || null;
  return record ? decryptPlatformRecord(record) : null;
};

// --- SCHEDULE OPERATIONS ---

export const listSchedules = (userId) => {
  const all = loadState().schedules || {};
  return Object.values(all).filter((s) => s.userId === userId);
};

export const getSchedule = (id) => (loadState().schedules || {})[id] || null;

export const putSchedule = (schedule) =>
  writeState((state) => {
    if (!state.schedules) state.schedules = {};
    state.schedules[schedule.id] = schedule;
  });

export const deleteSchedule = (id) =>
  writeState((state) => {
    if (state.schedules) delete state.schedules[id];
  });

// ── Scenes ──────────────────────────────────────────────────────────────────

export const listScenes = (userId) => {
  const all = loadState().scenes || {};
  return Object.values(all).filter((s) => s.userId === userId);
};

export const getScene = (id) => (loadState().scenes || {})[id] || null;

export const putScene = (scene) =>
  writeState((state) => {
    if (!state.scenes) state.scenes = {};
    state.scenes[scene.id] = scene;
  });

export const deleteScene = (id) =>
  writeState((state) => {
    if (state.scenes) delete state.scenes[id];
  });

// ── Journalism workspace (Assembly Bible item 24) ────────────────────────
// Local-first store, same pattern as schedules/scenes. Every record is
// owned by a user id; research notes live here and are never included in
// a public export (the router strips them before responding).

const journalismState = () => {
  const state = loadState();
  if (!state.journalism) {
    state.journalism = {
      cases: {},
      documents: {},
      markers: {},
      timeline: {},
      transcripts: {},
      notes: {},
      redactions: {},
    };
  }
  return state.journalism;
};

const journalismCollection = (key) => {
  const journal = journalismState();
  if (!journal[key]) journal[key] = {};
  return journal[key];
};

export const listJournalismCases = (userId) => {
  const all = journalismCollection('cases');
  return Object.values(all).filter((c) => c.userId === userId);
};

export const getJournalismCase = (id) => journalismCollection('cases')[id] || null;

export const putJournalismCase = (record) => putJournalismRecord('cases', record);

export const deleteJournalismCase = (id) =>
  writeState(() => {
    const journal = journalismCollection('cases');
    delete journal[id];
    for (const key of ['documents', 'markers', 'timeline', 'transcripts', 'notes', 'redactions']) {
      const collection = journalismCollection(key);
      for (const [recordId, record] of Object.entries(collection)) {
        if (record.caseId === id) delete collection[recordId];
      }
    }
  });

const putJournalismRecord = (key, record) =>
  writeState(() => {
    journalismCollection(key)[record.id] = record;
  });

const deleteJournalismRecord = (key, id) =>
  writeState(() => {
    delete journalismCollection(key)[id];
  });

const listJournalismRecords = (key, caseId) =>
  Object.values(journalismCollection(key)).filter((r) => r.caseId === caseId);

export const listJournalismDocuments = (caseId) => listJournalismRecords('documents', caseId);
export const getJournalismDocument = (id) => journalismCollection('documents')[id] || null;
export const putJournalismDocument = (record) => putJournalismRecord('documents', record);
export const deleteJournalismDocument = (id) => deleteJournalismRecord('documents', id);

export const listJournalismMarkers = (caseId) => listJournalismRecords('markers', caseId);
export const putJournalismMarker = (record) => putJournalismRecord('markers', record);
export const deleteJournalismMarker = (id) => deleteJournalismRecord('markers', id);

export const listJournalismTimeline = (caseId) => listJournalismRecords('timeline', caseId);
export const putJournalismTimelineEvent = (record) => putJournalismRecord('timeline', record);
export const deleteJournalismTimelineEvent = (id) => deleteJournalismRecord('timeline', id);

export const listJournalismTranscriptChunks = (caseId) =>
  listJournalismRecords('transcripts', caseId).sort((a, b) => a.timestamp - b.timestamp);
export const putJournalismTranscriptChunk = (record) => putJournalismRecord('transcripts', record);
export const clearJournalismTranscript = (caseId) =>
  writeState(() => {
    const collection = journalismCollection('transcripts');
    for (const [recordId, record] of Object.entries(collection)) {
      if (record.caseId === caseId) delete collection[recordId];
    }
  });

export const listJournalismNotes = (caseId) => listJournalismRecords('notes', caseId);
export const putJournalismNote = (record) => putJournalismRecord('notes', record);
export const deleteJournalismNote = (id) => deleteJournalismRecord('notes', id);

export const listJournalismRedactions = (caseId) => listJournalismRecords('redactions', caseId);
export const listJournalismRedactionsForRecording = (recordingId) =>
  Object.values(journalismCollection('redactions')).filter((r) => r.recordingId === recordingId);
export const putJournalismRedaction = (record) => putJournalismRecord('redactions', record);
export const getJournalismRedaction = (id) => journalismCollection('redactions')[id] || null;

// Older builds seeded the public leaderboard with made-up streamers so the
// landing page never looked empty. Those names were shown as "live from the
// platform", so strip them from any state file that still holds them. Real
// entries always carry a uid; the seeded ones never did.
const SEEDED_LEADERBOARD_NAMES = new Set([
  'StreamKingXL',
  'NovaBlastLive',
  'VortexCaster',
  'PixelHeroTV',
  'ChaosCrafter',
  'ZeroCoolGaming',
  'LunaticStreamer',
  'SurgeWave99',
  'EchoBlitz',
  'TurboHostPro',
]);

export const purgeSeededLeaderboard = () =>
  writeState((state) => {
    if (!Array.isArray(state.leaderboard) || state.leaderboard.length === 0) return;
    const real = state.leaderboard.filter(
      (entry) => entry && (entry.uid || !SEEDED_LEADERBOARD_NAMES.has(entry.username)),
    );
    if (real.length === state.leaderboard.length) return;
    real.sort((a, b) => (b.screams || 0) - (a.screams || 0));
    real.forEach((entry, i) => {
      entry.rank = i + 1;
    });
    state.leaderboard = real;
  });

/**
 * The public view of the leaderboard: ranks, display names and scream counts
 * only. Streamer uids and donation totals stay server-side.
 */
export const getPublicLeaderboard = () =>
  (loadState().leaderboard || []).map((entry) => ({
    rank: entry.rank,
    // Older real entries stored the uid as the name; never show a uid.
    username: entry.uid && entry.username === entry.uid ? 'ChatScream creator' : entry.username,
    screams: entry.screams || 0,
    weeklyGain: entry.weeklyGain || 0,
  }));

// ── Leaderboard ─────────────────────────────────────────────────────────────

/**
 * Update (or create) a leaderboard entry when a scream donation is received.
 * Tracks scream count and total donated per streamer, re-ranks after each update.
 */
export const updateLeaderboardEntry = (streamerUid, amount, displayName) =>
  writeState((state) => {
    if (!state.leaderboard) state.leaderboard = [];
    if (!state.screamHistory) state.screamHistory = [];

    // Find or create entry for this streamer
    let entry = state.leaderboard.find((e) => e.uid === streamerUid || e.username === streamerUid);

    // Show the streamer's display name, never their internal uid.
    const publicName = String(displayName || '').trim() || 'ChatScream creator';

    if (entry) {
      entry.screams = (entry.screams || 0) + 1;
      entry.donated = (entry.donated || 0) + amount;
      if (!entry.uid) entry.uid = streamerUid;
      if (displayName || entry.username === streamerUid) entry.username = publicName;
    } else {
      entry = {
        uid: streamerUid,
        username: publicName,
        screams: 1,
        donated: amount,
        weeklyGain: 0,
      };
      state.leaderboard.push(entry);
    }

    // Re-rank by scream count (descending)
    state.leaderboard.sort((a, b) => (b.screams || 0) - (a.screams || 0));
    state.leaderboard.forEach((e, i) => {
      const oldRank = e.rank || i + 1;
      e.rank = i + 1;
      e.weeklyGain = oldRank - e.rank; // positive = climbed
    });
  });

/**
 * Weekly leaderboard reset. Clears scream counts but preserves usernames.
 * The #1 streamer gets flagged for a free Pro month.
 */
export const resetWeeklyLeaderboard = () =>
  writeState((state) => {
    if (!state.leaderboard || state.leaderboard.length === 0) return;

    // Record the winner
    const winner = state.leaderboard[0];
    if (!state.weeklyWinners) state.weeklyWinners = [];
    if (winner) {
      state.weeklyWinners.push({
        username: winner.username,
        uid: winner.uid,
        screams: winner.screams,
        donated: winner.donated,
        weekEnding: new Date().toISOString(),
        prizeAwarded: false,
      });
    }

    // Reset counts
    state.leaderboard.forEach((e) => {
      e.screams = 0;
      e.donated = 0;
      e.weeklyGain = 0;
    });
  });

export const getWeeklyWinners = () => loadState().weeklyWinners || [];

// ── Scream broadcast bridge ──────────────────────────────────────────────
// Set by server/index.js at startup so the Stripe webhook can push
// real-time scream alerts to connected streamer WebSocket clients.
let _screamBroadcaster = null;

export const setScreamBroadcaster = (fn) => {
  _screamBroadcaster = fn;
};

export const broadcastScreamAlert = (streamerUid, alert) => {
  if (_screamBroadcaster) _screamBroadcaster(streamerUid, alert);
};

// ── Scream moderation bridge ───────────────────────────────────────────
// Set by server/index.js at startup so the webhook / director routes can
// tell the studio an alert was HELD for review (type 'scream_queued'),
// distinct from 'scream_alert' which means "air this now".
let _screamQueuedBroadcaster = null;

export const setScreamQueuedBroadcaster = (fn) => {
  _screamQueuedBroadcaster = fn;
};

export const broadcastScreamQueued = (streamerUid, alert) => {
  if (_screamQueuedBroadcaster) _screamQueuedBroadcaster(streamerUid, alert);
};

/**
 * Reverse a donation total after a refund. Unlike updateLeaderboardEntry
 * this does NOT change the scream count — the scream happened; only the
 * money comes back. Totals are floored at zero.
 */
export const reverseLeaderboardDonation = (streamerUid, amount) =>
  writeState((state) => {
    if (!state.leaderboard) return;
    const entry = state.leaderboard.find((e) => e.uid === streamerUid || e.username === streamerUid);
    if (!entry) return;
    entry.donated = Math.max(0, (entry.donated || 0) - amount);
  });

export const addChatMessage = (msg) =>
  writeState((state) => {
    state.chatMessages.push(msg);
  });
export const listChatMessages = (streamId, limit) => {
  const all = loadState().chatMessages || [];
  const filtered = streamId ? all.filter((m) => m.streamId === streamId) : all;
  return limit && limit > 0 ? filtered.slice(-limit) : filtered;
};
export const getAffiliate = (code) => loadState().affiliates[code];
export const setAffiliate = (aff) =>
  writeState((state) => {
    state.affiliates[aff.code] = aff;
  });
export const addReferral = (ref) =>
  writeState((state) => {
    state.referrals.push(ref);
  });
export const applyAccessOverrides = (profile) => {
  if (!profile || typeof profile !== 'object') return profile;

  const accessConfig = getConfig('access') || {};
  const configuredAdminEmails = Array.isArray(accessConfig.admins)
    ? accessConfig.admins.map((value) => normalizeEmail(value)).filter(Boolean)
    : [];
  const adminEmails = [
    ...new Set([...configuredAdminEmails, ...ROOT_ADMIN_EMAILS.map(normalizeEmail)]),
  ];
  const betaEmails = Array.isArray(accessConfig.betaTesters)
    ? accessConfig.betaTesters.map((value) => normalizeEmail(value)).filter(Boolean)
    : [];
  const adminUids = Array.isArray(accessConfig.adminUids)
    ? accessConfig.adminUids.map((value) => String(value || '').trim()).filter(Boolean)
    : [];
  const betaUids = Array.isArray(accessConfig.betaTesterUids)
    ? accessConfig.betaTesterUids.map((value) => String(value || '').trim()).filter(Boolean)
    : [];

  const email = normalizeEmail(profile.email || '');
  const uid = String(profile.uid || '').trim();

  const isAdmin = adminUids.includes(uid) || adminEmails.includes(email);
  const isBetaTester = betaUids.includes(uid) || betaEmails.includes(email) || isAdmin;

  const nextRole = isAdmin ? 'admin' : isBetaTester ? 'beta_tester' : profile.role || 'user';
  const nextPlan = isBetaTester ? 'business' : profile.subscription?.plan || 'free';
  const nextStatus = isBetaTester ? 'active' : profile.subscription?.status || 'active';

  return {
    ...profile,
    role: nextRole,
    betaTester: isBetaTester,
    subscription: {
      ...(profile.subscription || {}),
      plan: nextPlan,
      status: nextStatus,
      betaOverride: isBetaTester ? true : profile.subscription?.betaOverride,
    },
  };
};
export const createAffiliateCode = () => Math.random().toString(36).substring(2, 8).toUpperCase();
export const getCloudUsage = (uid) => loadState().cloud.usage[uid] || {};
export const setCloudUsage = (uid, usage) =>
  writeState((state) => {
    state.cloud.usage[uid] = usage;
  });
