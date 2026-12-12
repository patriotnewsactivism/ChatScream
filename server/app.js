import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import path from 'node:path';
import fs from 'node:fs';
import multer from 'multer';
import Stripe from 'stripe';
import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import bcrypt from 'bcryptjs';
import {
  addChatMessage,
  addReferral,
  applyAccessOverrides,
  createAffiliateCode,
  createUserProfile,
  getAffiliate,
  getCloudUsage,
  getConfig,
  getIdentityStorageMode,
  isManagedIdentityStorageRequired,
  getConnectedPlatformsSummary,
  getPublicProfile,
  getOwnProfile,
  getSession,
  getUserByEmail,
  getUserByUid,
  listChatMessages,
  listMediaAssets,
  listUsers,
  deleteUser,
  listSessionsByUid,
  removeSessionsByUidExcept,
  addSupportRequest,
  listSupportRequests,
  loadState,
  flushState,
  putUser,
  removeMediaAsset,
  removeSession,
  consumePasswordResetToken,
  savePasswordResetToken,
  saveSession,
  seedLeaderboard,
  updateLeaderboardEntry,
  resetWeeklyLeaderboard,
  getWeeklyWinners,
  setAffiliate,
  setCloudUsage,
  setConfig,
  setConnectedPlatform,
  removeConnectedPlatform,
  getConnectedPlatform,
  addMediaAsset,
  listSchedules,
  getSchedule,
  putSchedule,
  deleteSchedule,
  listScenes,
  getScene,
  putScene,
  deleteScene,
} from './store.js';
import {
  confirmPasswordReset,
  dispatchPasswordResetEmail,
  getGenericResetResponse,
  issuePasswordResetToken,
} from './auth/passwordReset.js';
import {
  DEFAULT_GUEST_INVITE_TTL_MS,
  MAX_GUEST_INVITE_TTL_MS,
  mintGuestInviteToken,
  verifyGuestInviteToken,
} from './services/guestInvites.js';
import { getIceServers } from './services/rtcConfig.js';
import { audit } from './services/auditLog.js';
import {
  analyzeStreamContentWithAi,
  generateAnchorSegment,
  generateChatResponseWithAi,
  generateCoHostLine,
  generateFreeformContent,
  generateStreamMetadataWithAi,
  generateViralPackageWithAi,
  getBrainInfo,
  moderateMessageWithAi,
  suggestProducerActions,
  translateCaption,
} from './ai.js';
import { AnamError, getAnamInfo, mintAnamSession } from './avatar/anam.js';
import commercialRouter from './commercial/router.js';
import broadcastRouter from './commercial/broadcastRouter.js';
import publicCommercialRouter from './commercial/publicRouter.js';
import aiModeratorRouter from './aiModerator/router.js';
import { createJournalismRouter } from './journalism/router.js';
import {
  ingressRouter as internalStudioIngressRouter,
  adminRouter as internalStudioAdminRouter,
} from './internalBridge/router.js';
import {
  DEFAULT_AFFILIATE_COMMISSION_RATE,
  findAffiliateByCode,
  recordDurableReferral,
} from './commercial/affiliate.js';
import { buildYouTubeDestinationRedirectTarget } from './youtubeDestinationOAuthCallback.js';
import { resolveFrontendOAuthCallbackUrl } from './frontendOAuthRedirect.js';
import {
  createDirectorToken,
  listDirectorTokens,
  revokeDirectorTokens,
} from './directorAuth.js';
import {
  FACEBOOK_ACCOUNT_OAUTH_SCOPES,
  getFacebookAuthorizationEndpoint,
  getFacebookGraphBaseUrl,
  normalizeFacebookGraphApiVersion,
} from '../shared/facebookOAuth.js';
import { preflightDestinations } from './destinationPreflight.js';
import { PLAN_TIERS } from '../shared/planCatalog.js';
import { sanitizeOnboardingRecord } from '../shared/onboarding.js';
import { sentryErrorMiddleware } from './services/sentry.js';

const FACEBOOK_GRAPH_API_VERSION = normalizeFacebookGraphApiVersion(
  process.env.FACEBOOK_GRAPH_API_VERSION,
);
const FACEBOOK_AUTHORIZATION_ENDPOINT = getFacebookAuthorizationEndpoint(
  FACEBOOK_GRAPH_API_VERSION,
);
const FACEBOOK_BASE_URL = getFacebookGraphBaseUrl(FACEBOOK_GRAPH_API_VERSION);
const FACEBOOK_TOKEN_ENDPOINT = `${FACEBOOK_BASE_URL}/oauth/access_token`;

const app = express();
app.set('trust proxy', true);

const parseAllowedOrigins = () => {
  const addOriginWithWwwVariants = (accumulator, rawOrigin) => {
    const origin = String(rawOrigin || '').trim();
    if (!origin) return;

    accumulator.add(origin);

    try {
      const parsed = new URL(origin);
      const hostname = parsed.hostname;

      if (hostname.startsWith('www.')) {
        const withoutWww = hostname.replace(/^www\./, '');
        accumulator.add(`${parsed.protocol}//${withoutWww}${parsed.port ? `:${parsed.port}` : ''}`);
      } else if (!hostname.includes('localhost') && !hostname.includes('127.0.0.1')) {
        accumulator.add(
          `${parsed.protocol}//www.${hostname}${parsed.port ? `:${parsed.port}` : ''}`,
        );
      }
    } catch {
      // Ignore malformed origins; they are not valid allowlist entries.
    }
  };

  const configuredOrigins = String(process.env.CORS_ORIGINS || '')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);
  const appBaseUrl = String(process.env.APP_BASE_URL || '').trim();
  // Hard-coded fallback origins (dev + production + fallback domains).
  // Vercel preview deployments of this project are allowed by pattern below;
  // any other custom domain goes in CORS_ORIGINS.
  const defaults = [
    'http://localhost:5173',
    'http://127.0.0.1:5173',
    'http://localhost:8787',
    'http://127.0.0.1:8787',
    'https://chatscream.live',
    'https://www.chatscream.live',
    'https://chatscream.donmatthews.live',
  ];
  const allOrigins = new Set();
  [...defaults, ...configuredOrigins, appBaseUrl].forEach((origin) =>
    addOriginWithWwwVariants(allOrigins, origin),
  );
  return allOrigins;
};

const allowedOrigins = parseAllowedOrigins();

// Vercel preview URLs for this project change every deployment
// (chatscream-<hash>-don-matthews.vercel.app, chatscream-git-<branch>-don-matthews.vercel.app),
// so they cannot be listed in CORS_ORIGINS ahead of time. Allow that exact
// project/team pattern only; other vercel.app origins stay blocked.
const VERCEL_PREVIEW_ORIGIN = /^https:\/\/chatscream(?:-[a-z0-9-]+)?-don-matthews\.vercel\.app$/;

app.use(
  cors({
    origin: (origin, callback) => {
      if (!origin || allowedOrigins.has(origin) || VERCEL_PREVIEW_ORIGIN.test(origin)) {
        callback(null, true);
        return;
      }
      callback(new Error('Origin not allowed by CORS'));
    },
    credentials: true,
  }),
);
// ── Security headers ──────────────────────────────────────────────────────
app.use(
  helmet({
    contentSecurityPolicy: false, // CSP handled by Vite in production
    crossOriginEmbedderPolicy: false,
    crossOriginResourcePolicy: { policy: 'cross-origin' },
  }),
);

// ── Simple in-memory rate limiter (protects against brute-force) ──────────
const rateLimitStore = new Map();
const RATE_LIMIT_WINDOW_MS = 60 * 1000;
const RATE_LIMIT_DEFAULT_MAX = 100;
const RATE_LIMIT_AUTH_MAX = 10;

const rateLimiter =
  (maxRequests = RATE_LIMIT_DEFAULT_MAX) =>
  (req, res, next) => {
    const ip = req.ip || req.socket?.remoteAddress || 'unknown';
    const key = `${ip}:${req.path}`;
    const now = Date.now();
    const entry = rateLimitStore.get(key);

    if (entry && now - entry.start < RATE_LIMIT_WINDOW_MS) {
      entry.count++;
      if (entry.count > maxRequests) {
        res.status(429).json({ message: 'Too many requests. Please try again later.' });
        return;
      }
    } else {
      rateLimitStore.set(key, { start: now, count: 1 });
    }

    // Cleanup old entries periodically
    if (Math.random() < 0.01) {
      const cutoff = now - RATE_LIMIT_WINDOW_MS;
      rateLimitStore.forEach((v, k) => {
        if (v.start < cutoff) rateLimitStore.delete(k);
      });
    }

    next();
  };

// Apply rate limiting to auth and payment routes
app.use('/api/auth', rateLimiter(RATE_LIMIT_AUTH_MAX));
app.use('/api/scream', rateLimiter(RATE_LIMIT_AUTH_MAX));
app.use('/api/billing', rateLimiter(RATE_LIMIT_AUTH_MAX));
app.use('/api/media/upload', rateLimiter(20));
// ── Stripe Webhook (must be BEFORE express.json to get raw body) ──────────
app.post(
  '/api/webhooks/stripe',
  express.raw({ type: 'application/json' }),
  (() => {
    let handler = null;
    return async (req, res) => {
      if (!handler) {
        try {
          const { createStripeWebhookHandler } = await import('./webhooks/stripe.js');
          handler = createStripeWebhookHandler({ getUserByUid, putUser });
        } catch (err) {
          console.error('Failed to load Stripe webhook handler:', err);
          return res.status(500).json({ error: 'Webhook handler not available' });
        }
      }
      return handler(req, res);
    };
  })(),
);

app.use(express.json({ limit: '2mb' }));

const asyncHandler = (handler) => (req, res, next) =>
  Promise.resolve(handler(req, res, next)).catch(next);

const readBearerToken = (req) => {
  const raw = req.headers.authorization || '';
  if (!raw.startsWith('Bearer ')) return '';
  return raw.slice('Bearer '.length).trim();
};

const requireAuth = asyncHandler(async (req, res, next) => {
  const token = readBearerToken(req);
  if (!token) {
    res.status(401).json({ message: 'Missing authorization token.' });
    return;
  }
  const session = await getSession(token);
  if (!session) {
    res.status(401).json({ message: 'Session expired. Please sign in again.' });
    return;
  }
  const userRecord = await getUserByUid(session.uid);
  if (!userRecord) {
    res.status(401).json({ message: 'User not found.' });
    return;
  }

  // Enforce root-admin access on every authenticated request. This closes the
  // gap before the client's background /api/access/sync call completes.
  const enforcedProfile = applyAccessOverrides({
    ...userRecord.profile,
    uid: userRecord.uid,
    email: userRecord.email,
  });
  const accessChanged =
    userRecord.profile?.role !== enforcedProfile.role ||
    Boolean(userRecord.profile?.betaTester) !== Boolean(enforcedProfile.betaTester) ||
    userRecord.profile?.subscription?.plan !== enforcedProfile.subscription?.plan ||
    userRecord.profile?.subscription?.status !== enforcedProfile.subscription?.status ||
    Boolean(userRecord.profile?.subscription?.betaOverride) !==
      Boolean(enforcedProfile.subscription?.betaOverride);

  const enforcedRecord = accessChanged ? { ...userRecord, profile: enforcedProfile } : userRecord;
  if (accessChanged) {
    await putUser(enforcedRecord);
  }

  req.auth = { session, record: enforcedRecord, profile: enforcedProfile, token };
  next();
});


// ── Stripe Checkout (paid plans) ──────────────────────────────────────────
// The frontend POSTs here when a member picks a plan ("Choose Starter") with
// { priceId, userId, userEmail, successUrl, cancelUrl, referralCode } and
// expects { url } back (it redirects the browser to the Stripe page).
// Price IDs are the live Stripe prices already mapped in webhooks/stripe.js.
// Returns 503 while STRIPE_SECRET_KEY is not configured on the server.
const BILLING_PRICE_TO_PLAN = Object.freeze({
  price_1U4uH8Q38lVRBBaogRLIp28w: 'pro', // Starter $19
  price_1U4uH9Q38lVRBBaoUmGHtu4p: 'expert', // Creator legacy $29
  price_1U7PZkQ38lVRBBao8s6AHo1O: 'expert', // Creator $39
  price_1U4uH9Q38lVRBBaoARXrq46a: 'enterprise', // Pro legacy $59
  price_1U7PZpQ38lVRBBao4VjArshi: 'enterprise', // Pro $79
  price_1U7PZuQ38lVRBBaoUb0prwoJ: 'business', // Business $149
});

const getStripeClient = () => {
  const key = String(process.env.STRIPE_SECRET_KEY || '').trim();
  if (!key) return null;
  return new Stripe(key, { apiVersion: '2023-10-16' });
};

const isSafeCheckoutRedirectUrl = (value) => {
  try {
    const url = new URL(String(value || ''));
    if (url.protocol === 'https:') {
      return url.hostname === 'chatscream.live' || url.hostname.endsWith('.chatscream.live');
    }
    if (url.protocol === 'http:') {
      return url.hostname === 'localhost' || url.hostname === '127.0.0.1';
    }
    return false;
  } catch {
    return false;
  }
};

app.post(
  '/api/billing/create-checkout',
  requireAuth,
  asyncHandler(async (req, res) => {
    const stripe = getStripeClient();
    if (!stripe) {
      res.status(503).json({ message: 'Payments are not configured yet. The Stripe secret key is missing on the server.' });
      return;
    }
    const priceId = String(req.body?.priceId || '').trim();
    const plan = BILLING_PRICE_TO_PLAN[priceId];
    if (!plan) {
      res.status(400).json({ message: 'Unknown plan price.' });
      return;
    }
    // The authenticated user is authoritative; ignore any userId in the body.
    const uid = req.auth.record.uid;
    const email = String(req.body?.userEmail || req.auth.record.email || '').trim();
    const successUrl = isSafeCheckoutRedirectUrl(req.body?.successUrl)
      ? req.body.successUrl
      : 'https://chatscream.live/?checkout=success';
    const cancelUrl = isSafeCheckoutRedirectUrl(req.body?.cancelUrl)
      ? req.body.cancelUrl
      : 'https://chatscream.live/?checkout=cancelled';
    const referralCode = String(req.body?.referralCode || '').trim();
    const session = await stripe.checkout.sessions.create({
      mode: 'subscription',
      client_reference_id: uid,
      customer_email: email || undefined,
      line_items: [{ price: priceId, quantity: 1 }],
      success_url: successUrl,
      cancel_url: cancelUrl,
      allow_promotion_codes: true,
      metadata: { uid, plan, referralCode },
      subscription_data: { metadata: { uid, plan } },
    });
    res.json({ url: session.url, sessionId: session.id });
  }),
);

app.use('/api/public/commercial', publicCommercialRouter);
app.use('/api/cloud-v2', requireAuth, commercialRouter);
app.use('/api/broadcast-v1', requireAuth, broadcastRouter);
app.use('/api/ai-moderator', rateLimiter(60), requireAuth, aiModeratorRouter);
// Journalism workspace (Assembly Bible Phase 6, item 24): source
// documents, evidence markers, transcripts, timelines, protected notes,
// archive integrity and controlled redaction. Local-first storage;
// Hermes only — no cloud provider paths.
app.use('/api/journalism', rateLimiter(60), requireAuth, createJournalismRouter());
app.use('/api/internal-studio/ingress', rateLimiter(60), internalStudioIngressRouter);
app.use('/api/internal-studio/admin', rateLimiter(60), requireAuth, internalStudioAdminRouter);

// ── Remote director tokens (Phase 3, item 14) ────────────────────────────
// A token lets a second device drive production control for one room
// over /ws/director/:roomId. Tokens are issued only to the authenticated
// streamer, are random and unguessable, expire after 12 hours, and are
// revoked here. The token value is returned exactly once, at issue time.
app.post(
  '/api/director/token',
  rateLimiter(60),
  requireAuth,
  asyncHandler(async (req, res) => {
    const roomId = typeof req.body?.roomId === 'string' ? req.body.roomId.trim() : '';
    if (!roomId) {
      res.status(400).json({ message: 'roomId is required.' });
      return;
    }
    const issued = createDirectorToken(req.auth.session.uid, roomId);
    res.status(201).json(issued);
  }),
);

app.get(
  '/api/director/token',
  rateLimiter(60),
  requireAuth,
  asyncHandler(async (req, res) => {
    const roomId = typeof req.query?.roomId === 'string' ? req.query.roomId : '';
    res.json({ tokens: roomId ? listDirectorTokens(req.auth.session.uid, roomId) : [] });
  }),
);

app.delete(
  '/api/director/token',
  rateLimiter(60),
  requireAuth,
  asyncHandler(async (req, res) => {
    const roomId = typeof req.body?.roomId === 'string' ? req.body.roomId.trim() : '';
    if (!roomId) {
      res.status(400).json({ message: 'roomId is required.' });
      return;
    }
    const revoked = revokeDirectorTokens(req.auth.session.uid, roomId);
    res.json({ revoked });
  }),
);

// ── Stripe billing (checkout / portal / ChatScream donations) ────────────
// The billing router enforces requireAuth on the account routes itself;
// /api/billing/chatscream stays open so viewers can donate anonymously.
app.use(
  '/api/billing',
  (() => {
    let router = null;
    return async (req, res, next) => {
      if (!router) {
        try {
          const { createBillingRouter } = await import('./billing.js');
          router = createBillingRouter({ getUserByUid, putUser, requireAuth, getCloudUsage });
        } catch (err) {
          console.error('Failed to load billing router:', err);
          return res.status(500).json({ message: 'Billing is not available' });
        }
      }
      return router(req, res, next);
    };
  })(),
);

// ── Item 25: account / sessions / MFA / subscription / team / support / ─────
// ── privacy / admin costs. Mounted at /api with full paths in the router; ──
// ── non-matching requests fall through to the routes below. ────────────────
app.use(
  '/api',
  (() => {
    let router = null;
    return async (req, res, next) => {
      if (!router) {
        try {
          const { createItem25Router } = await import('./item25.js');
          router = createItem25Router({
            getUserByUid,
            getUserByEmail,
            putUser,
            listUsers,
            deleteUser,
            listSessionsByUid,
            removeSessionsByUidExcept,
            removeSession,
            addSupportRequest,
            listSupportRequests,
            getOwnProfile,
            getPublicProfile,
            listSchedules,
            requireAuth,
            requireAdmin,
            audit,
          });
        } catch (err) {
          console.error('Failed to load item25 router:', err);
          return res.status(500).json({ message: 'Account services are not available' });
        }
      }
      return router(req, res, next);
    };
  })(),
);

// ── Chat Screamer director queue (item 20) ───────────────────────────────
// Owner-only moderation of held alerts + emergency mute + mode. The
// broadcast callback pushes approved alerts to the streamer's scream room.
app.use(
  '/api/scream',
  (() => {
    let router = null;
    return async (req, res, next) => {
      if (!router) {
        try {
          const { createScreamRouter } = await import('./screamRoutes.js');
          const { broadcastScreamAlert } = await import('./store.js');
          router = createScreamRouter({
            requireAuth,
            getUserByUid,
            putUser,
            broadcastAlert: broadcastScreamAlert,
          });
        } catch (err) {
          console.error('Failed to load scream router:', err);
          return res.status(500).json({ message: 'Scream queue is not available' });
        }
      }
      return router(req, res, next);
    };
  })(),
);

// ── Leaderboard (public read; the landing page polls this every 30s) ─────
// The landing page reads `data.entries`; the dashboard reads the per-streamer
// stats shape. Both come from the same store state the Stripe webhook keeps.
app.get(
  '/api/leaderboard',
  asyncHandler(async (_req, res) => {
    const entries = loadState().leaderboard || [];
    res.json({ entries });
  }),
);

app.get(
  '/api/leaderboard/stats',
  requireAuth,
  asyncHandler(async (req, res) => {
    const streamerUid = String(req.query.streamerUid || req.auth.profile.uid || '');
    const entries = loadState().leaderboard || [];
    const entry = entries.find((e) => e.uid === streamerUid || e.username === streamerUid);
    const winners = typeof getWeeklyWinners === 'function' ? getWeeklyWinners() || [] : [];
    const previousWins = winners.filter((w) => w.uid === streamerUid || w.username === streamerUid).length;
    res.json({
      streamerUid,
      streamerName: entry?.username || streamerUid,
      rank: entry?.rank || 0,
      screams: entry?.screams || 0,
      donated: entry?.donated || 0,
      totalEntries: entries.length,
      previousWins,
    });
  }),
);

// Multer Setup
const uploadDir = process.env.VERCEL
  ? path.join('/tmp', 'uploads')
  : path.join(process.cwd(), 'uploads');
if (!fs.existsSync(uploadDir)) {
  fs.mkdirSync(uploadDir, { recursive: true });
}

const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    cb(null, uploadDir);
  },
  filename: (req, file, cb) => {
    const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1e9);
    // Sanitize the client-supplied name: strip any path separators so a
    // crafted originalname can never escape uploadDir.
    const safeName = path
      .basename(String(file.originalname || 'file'))
      .replace(/[^a-zA-Z0-9._-]/g, '_')
      .slice(0, 100);
    cb(null, `${uniqueSuffix}-${safeName || 'file'}`);
  },
});

// Media assets are user uploads served back publicly: only image/video/audio
// are accepted, and all three routes require a signed-in account.
const MEDIA_MIME_PREFIXES = ['image/', 'video/', 'audio/'];
const isMediaMimeType = (mimetype) =>
  MEDIA_MIME_PREFIXES.some((prefix) => String(mimetype || '').startsWith(prefix));

const upload = multer({ storage });
app.use('/uploads', express.static(uploadDir));

app.get(
  '/api/media/list',
  requireAuth,
  asyncHandler(async (req, res) => {
    const assets = listMediaAssets();
    res.json({ assets });
  }),
);

app.post(
  '/api/media/upload',
  requireAuth,
  upload.single('file'),
  asyncHandler(async (req, res) => {
    if (!req.file) {
      res.status(400).json({ message: 'No file uploaded' });
      return;
    }

    if (!isMediaMimeType(req.file.mimetype)) {
      try {
        fs.unlinkSync(req.file.path);
      } catch {
        // Best effort cleanup of the rejected upload.
      }
      res.status(400).json({ message: 'Only image, video, and audio uploads are allowed.' });
      return;
    }

    const { originalname, mimetype } = req.file;
    const baseUrl = getServerBaseUrl(req);

    // Use S3-compatible storage if configured, otherwise local fallback
    let url;
    let storageKey;
    try {
      const { uploadFile } = await import('./storage.js');
      const result = await uploadFile(req.file, baseUrl);
      url = result.url;
      storageKey = result.key;
    } catch {
      // Fallback to legacy local path
      url = `${baseUrl}/uploads/${req.file.filename}`;
      storageKey = req.file.filename;
    }

    let type = 'image';
    if (mimetype.startsWith('video/')) type = 'video';
    else if (mimetype.startsWith('audio/')) type = 'audio';

    const asset = {
      id: randomUUID(),
      type,
      url,
      name: originalname,
      filename: req.file.filename || storageKey,
      storageKey,
    };

    addMediaAsset(asset);
    res.status(201).json({ asset });
  }),
);

// Storage info endpoint (for admin/debugging)
app.get(
  '/api/storage/info',
  asyncHandler(async (_req, res) => {
    try {
      const { getStorageInfo } = await import('./storage.js');
      res.json(getStorageInfo());
    } catch {
      res.json({ backend: 'local', warning: 'Storage module not loaded' });
    }
  }),
);

app.post(
  '/api/ai/stream-metadata',
  requireAuth,
  asyncHandler(async (req, res) => {
    const topic = String(req.body?.topic || '').trim();
    if (!topic) {
      res.status(400).json({ message: 'Topic is required.' });
      return;
    }

    const result = await generateStreamMetadataWithAi(topic);
    res.json(result);
  }),
);

app.post(
  '/api/ai/viral-package',
  requireAuth,
  asyncHandler(async (req, res) => {
    const topic = String(req.body?.topic || '').trim();
    const platforms = Array.isArray(req.body?.platforms)
      ? req.body.platforms.map((value) => String(value || '').trim()).filter(Boolean)
      : [];

    if (!topic) {
      res.status(400).json({ message: 'Topic is required.' });
      return;
    }

    const result = await generateViralPackageWithAi(topic, platforms);
    res.json(result);
  }),
);

app.post(
  '/api/ai/moderation',
  requireAuth,
  asyncHandler(async (req, res) => {
    const message = String(req.body?.message || '').trim();
    if (!message) {
      res.status(400).json({ message: 'Message is required.' });
      return;
    }

    const result = await moderateMessageWithAi(message);
    res.json(result);
  }),
);

app.post(
  '/api/ai/chat-response',
  requireAuth,
  asyncHandler(async (req, res) => {
    const viewerMessage = String(req.body?.viewerMessage || '').trim();
    const streamContext = String(req.body?.streamContext || '').trim();
    const previousMessages = Array.isArray(req.body?.previousMessages)
      ? req.body.previousMessages.map((value) => String(value || '').trim()).filter(Boolean)
      : [];

    if (!viewerMessage || !streamContext) {
      res.status(400).json({ message: 'viewerMessage and streamContext are required.' });
      return;
    }

    const result = await generateChatResponseWithAi(viewerMessage, streamContext, previousMessages);
    res.json(result);
  }),
);

app.post(
  '/api/ai/analyze-content',
  requireAuth,
  asyncHandler(async (req, res) => {
    const recentChat = Array.isArray(req.body?.recentChat)
      ? req.body.recentChat.map((value) => String(value || '').trim()).filter(Boolean)
      : [];
    const streamTitle = String(req.body?.streamTitle || '').trim();
    const streamTopic = String(req.body?.streamTopic || '').trim();

    if (!streamTitle) {
      res.status(400).json({ message: 'streamTitle is required.' });
      return;
    }

    const result = await analyzeStreamContentWithAi(recentChat, streamTitle, streamTopic);
    res.json(result);
  }),
);


// ── AI talent routes ────────────────────────────────────────────────────────
// One brain (OpenRouter), three roles: AI Producer, AI Co-Host, AI Anchor.
// Every route degrades to a safe local answer instead of a 5xx so a brain
// outage never takes the studio off air.

app.get(
  '/api/ai/brain',
  requireAuth,
  asyncHandler(async (_req, res) => {
    res.json(getBrainInfo());
  }),
);

app.post(
  '/api/ai/producer/suggest',
  requireAuth,
  asyncHandler(async (req, res) => {
    const capability = String(req.body?.capability || 'director').trim();
    const prompt = String(req.body?.prompt || '').trim();
    const context =
      req.body?.context && typeof req.body.context === 'object' && !Array.isArray(req.body.context)
        ? req.body.context
        : {};
    const suggestions = await suggestProducerActions({ capability, context, prompt });
    res.json({ suggestions, capability });
  }),
);

app.post(
  '/api/ai/translate',
  requireAuth,
  asyncHandler(async (req, res) => {
    const text = String(req.body?.text || '').trim();
    const targetLang = String(req.body?.targetLang || '').trim();
    if (!text || !targetLang) {
      res.status(400).json({ message: 'text and targetLang are required.' });
      return;
    }
    res.json(await translateCaption(text, targetLang));
  }),
);

app.post(
  '/api/ai/cohost/line',
  requireAuth,
  asyncHandler(async (req, res) => {
    const prompt = String(req.body?.prompt || '').trim();
    const persona = String(req.body?.persona || 'co-host').trim();
    const context =
      req.body?.context && typeof req.body.context === 'object' && !Array.isArray(req.body.context)
        ? req.body.context
        : {};
    res.json(await generateCoHostLine({ context, prompt, persona }));
  }),
);

app.post(
  '/api/ai/anchor/segment',
  requireAuth,
  asyncHandler(async (req, res) => {
    const prompt = String(req.body?.prompt || '').trim();
    const persona = String(req.body?.persona || 'anchor').trim();
    const context =
      req.body?.context && typeof req.body.context === 'object' && !Array.isArray(req.body.context)
        ? req.body.context
        : {};
    res.json(await generateAnchorSegment({ context, prompt, persona }));
  }),
);

// ── Anam avatar sessions ────────────────────────────────────────────────────
// The Anam key never leaves this server. The client receives a short-lived
// session token plus signalling details and attaches media itself.

app.get(
  '/api/avatar/anam/status',
  requireAuth,
  asyncHandler(async (_req, res) => {
    res.json(getAnamInfo());
  }),
);

app.post(
  '/api/avatar/anam/session',
  requireAuth,
  asyncHandler(async (req, res) => {
    const personaId = String(req.body?.personaId || '').trim();
    if (!personaId) {
      res.status(400).json({ message: 'personaId is required.' });
      return;
    }
    try {
      const session = await mintAnamSession({
        personaId,
        avatarId: req.body?.avatarId ? String(req.body.avatarId) : undefined,
        voiceId: req.body?.voiceId ? String(req.body.voiceId) : undefined,
        languageCode: req.body?.languageCode ? String(req.body.languageCode) : undefined,
      });
      res.json(session);
    } catch (err) {
      if (err instanceof AnamError) {
        res.status(err.status).json({ message: err.message, code: err.code });
        return;
      }
      throw err;
    }
  }),
);

app.delete(
  '/api/media/:id',
  requireAuth,
  asyncHandler(async (req, res) => {
    const { id } = req.params;
    const assets = listMediaAssets();
    const asset = assets.find((a) => a.id === id);
    if (asset && asset.filename) {
      // Resolve inside uploadDir: a stored filename must never delete
      // outside the uploads directory (e.g. a legacy unsanitized name).
      const filePath = path.resolve(uploadDir, path.basename(String(asset.filename)));
      if (filePath.startsWith(path.resolve(uploadDir) + path.sep) && fs.existsSync(filePath)) {
        fs.unlinkSync(filePath);
      }
    }
    removeMediaAsset(id);
    res.json({ success: true });
  }),
);

// Item 21: cloud-hour allowance per plan, derived from the shared plan
// catalog (shared/planCatalog.js) — no second copy of the numbers.
const PLAN_HOURS = Object.freeze(
  Object.fromEntries(PLAN_TIERS.map((tier) => [tier.id, tier.limits.cloudHours])),
);

const AWS_COST_MODEL = Object.freeze({
  region: 'us-east-1',
  minDestinations: 1,
  maxDestinations: 10,
  instanceRatesPerHour: {
    't3.medium': 0.0416,
    'c7g.large': 0.0725,
    'c6i.xlarge': 0.17,
    'g4dn.xlarge': 0.526,
  },
  publicIpv4PerHour: 0.005,
  dataOutPerGb: 0.09,
  storagePerGbMonth: 0.08,
  bitrateKbpsByQuality: {
    '720p': 4000,
    '1080p': 6000,
  },
});

const GOOGLE_TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token';
const GOOGLE_AUTH_ENDPOINT = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_USERINFO_ENDPOINT = 'https://openidconnect.googleapis.com/v1/userinfo';
const YOUTUBE_API_BASE_URL = 'https://www.googleapis.com/youtube/v3';
const YOUTUBE_TOKEN_REFRESH_SKEW_MS = 60 * 1000;
const OAUTH_STATE_MAX_AGE_MS = 10 * 60 * 1000;

const clampNumber = (value, min, max, fallback = min) => {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, num));
};

const round = (value, digits = 4) => {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
};

const normalizeQuality = (value) => {
  const normalized = String(value || '')
    .trim()
    .toLowerCase();
  if (normalized === '1080p') return '1080p';
  return '720p';
};

const normalizeInstanceProfile = (value) => {
  const normalized = String(value || '')
    .trim()
    .toLowerCase();
  if (AWS_COST_MODEL.instanceRatesPerHour[normalized]) return normalized;
  return 'c7g.large';
};

const estimateAwsCloudCost = ({
  destinationCount,
  quality,
  bitrateKbps,
  instanceProfile,
  storageGb = 0,
}) => {
  const safeDestinationCount = clampNumber(
    destinationCount,
    AWS_COST_MODEL.minDestinations,
    AWS_COST_MODEL.maxDestinations,
    AWS_COST_MODEL.minDestinations,
  );
  const safeQuality = normalizeQuality(quality);
  const safeInstanceProfile = normalizeInstanceProfile(instanceProfile);
  const defaultBitrate = AWS_COST_MODEL.bitrateKbpsByQuality[safeQuality];
  const safeBitrateKbps = clampNumber(bitrateKbps, 500, 20000, defaultBitrate);
  const safeStorageGb = clampNumber(storageGb, 0, 10000, 0);

  const instancePerHour = AWS_COST_MODEL.instanceRatesPerHour[safeInstanceProfile];
  const ipv4PerHour = AWS_COST_MODEL.publicIpv4PerHour;
  const totalBitrateMbps = (safeBitrateKbps / 1000) * safeDestinationCount;
  const dataOutGbPerHour = totalBitrateMbps * 0.45;
  const dataOutPerHour = dataOutGbPerHour * AWS_COST_MODEL.dataOutPerGb;
  const storagePerHour = (safeStorageGb * AWS_COST_MODEL.storagePerGbMonth) / (30 * 24);
  const basePerHour = instancePerHour + ipv4PerHour;
  const totalPerHour = basePerHour + dataOutPerHour + storagePerHour;

  return {
    region: AWS_COST_MODEL.region,
    destinationCount: safeDestinationCount,
    quality: safeQuality,
    bitrateKbps: safeBitrateKbps,
    instanceProfile: safeInstanceProfile,
    storageGb: safeStorageGb,
    instancePerHour: round(instancePerHour),
    ipv4PerHour: round(ipv4PerHour),
    dataOutPerHour: round(dataOutPerHour),
    storagePerHour: round(storagePerHour),
    basePerHour: round(basePerHour),
    totalPerHour: round(totalPerHour),
    totalPerMonth: round(totalPerHour * 730, 2),
    dataOutGbPerHour: round(dataOutGbPerHour),
    totalBitrateMbps: round(totalBitrateMbps),
    notes:
      'Estimate excludes transcoder overhead, control-plane services, and destination platform fees.',
  };
};

const normalizeEmail = (value = '') => value.trim().toLowerCase();
const normalizeCode = (value = '') => value.trim().toUpperCase();
const nowIso = () => new Date().toISOString();

const createHttpError = (status, message, details) => {
  const error = new Error(message);
  error.status = status;
  if (details !== undefined) {
    error.details = details;
  }
  return error;
};

const getHttpErrorStatus = (error, fallback = 500) => {
  const status = Number(error?.status);
  return Number.isFinite(status) ? status : fallback;
};

const parseJsonResponse = async (response) => {
  const text = await response.text();
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    return { raw: text };
  }
};

const base64UrlEncode = (value) => Buffer.from(value, 'utf8').toString('base64url');
const base64UrlDecode = (value) => Buffer.from(value, 'base64url').toString('utf8');

const getServerBaseUrl = (req) => {
  const configured = String(process.env.SERVER_BASE_URL || process.env.API_BASE_URL || '').trim();
  if (configured) {
    return configured.replace(/\/+$/, '');
  }

  const forwardedProto = String(req.headers['x-forwarded-proto'] || '')
    .split(',')[0]
    .trim();
  const forwardedHost = String(req.headers['x-forwarded-host'] || '')
    .split(',')[0]
    .trim();
  const host =
    forwardedHost ||
    String(req.headers.host || 'localhost')
      .split(',')[0]
      .trim();
  const protocol = forwardedProto || req.protocol || 'http';
  return `${protocol}://${host || 'localhost'}`;
};

// The API's canonical public origin. OAuth redirect URIs have to match what is
// registered with the provider byte for byte, so they must never be derived
// from the request's Host header: reaching the same service through its
// *.run.app URL (or any other alias) would otherwise build a redirect_uri that
// Google has never seen and fail the whole sign-in with redirect_uri_mismatch.
const CANONICAL_API_BASE_URL = 'https://api.chatscream.live';

const isLocalHostBaseUrl = (value) => {
  try {
    const { hostname } = new URL(value);
    return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]';
  } catch {
    return false;
  }
};

const getOAuthRedirectBaseUrl = (req) => {
  const configured = String(process.env.SERVER_BASE_URL || process.env.API_BASE_URL || '').trim();
  if (configured) return configured.replace(/\/+$/, '');

  // Local development still needs the real origin so the loopback callback works.
  const derived = getServerBaseUrl(req);
  if (isLocalHostBaseUrl(derived)) return derived;

  return CANONICAL_API_BASE_URL;
};

const getFrontendOAuthCallbackUrl = (req) =>
  resolveFrontendOAuthCallbackUrl({
    explicitRedirectUrl: process.env.AUTH_REDIRECT_URL || process.env.VITE_OAUTH_REDIRECT_URI || '',
    appBaseUrl: process.env.APP_BASE_URL || '',
    serverBaseUrl: getServerBaseUrl(req),
  });

const redirectToFrontendOAuth = (req, res, params = {}) => {
  const target = new URL(getFrontendOAuthCallbackUrl(req));
  Object.entries(params).forEach(([key, value]) => {
    if (value === undefined || value === null || value === '') return;
    target.searchParams.set(key, String(value));
  });
  res.redirect(302, target.toString());
};

// A client ID and its secret are a matched pair belonging to one OAuth client.
// ChatScream runs two Google clients — one for account sign-in, one for the
// YouTube streaming destination — so these must be resolved together. Letting
// the ID and the secret fall back independently can pair an ID from one client
// with a secret from the other, which Google rejects as invalid_client at token
// exchange, after the user has already approved consent.
const getGoogleAuthCredentials = () => {
  const oauth = getConfig('oauth') || {};
  const googleClientId = String(process.env.GOOGLE_CLIENT_ID || oauth.googleClientId || '').trim();
  const googleClientSecret = String(process.env.GOOGLE_CLIENT_SECRET || '').trim();
  if (googleClientId && googleClientSecret) {
    return { clientId: googleClientId, clientSecret: googleClientSecret };
  }

  // Single-client deployments configure only YOUTUBE_*. Adopt that pair whole
  // rather than borrowing half of it.
  const youtube = getYouTubeOAuthCredentials();
  if (youtube.clientId && youtube.clientSecret) {
    return youtube;
  }

  // Nothing complete: report whatever is present so callers surface a precise
  // "not configured" error instead of a confusing rejection from Google.
  return {
    clientId: googleClientId || youtube.clientId,
    clientSecret: googleClientSecret || youtube.clientSecret,
  };
};

const getBackendCapabilities = () => {
  const oauth = getConfig('oauth') || {};
  const { clientId: googleClientId, clientSecret: googleClientSecret } = getGoogleAuthCredentials();
  const authStateSecret = getAuthStateSecret();

  const youtubeClientId = String(
    process.env.YOUTUBE_CLIENT_ID || oauth.youtubeClientId || '',
  ).trim();
  const youtubeClientSecret = String(process.env.YOUTUBE_CLIENT_SECRET || '').trim();
  const facebookAppId = String(process.env.FACEBOOK_APP_ID || oauth.facebookAppId || '').trim();
  const facebookAppSecret = String(process.env.FACEBOOK_APP_SECRET || '').trim();
  const twitchClientId = String(process.env.TWITCH_CLIENT_ID || oauth.twitchClientId || '').trim();
  const twitchClientSecret = String(process.env.TWITCH_CLIENT_SECRET || '').trim();
  const tiktokClientKey = String(
    process.env.TIKTOK_CLIENT_KEY || oauth.tiktokClientKey || '',
  ).trim();
  const tiktokClientSecret = String(process.env.TIKTOK_CLIENT_SECRET || '').trim();

  // NOTE: We check ALL credentials to determine capability. This helps the UI show
  // the correct state. When credentials are missing, OAuth will still appear but
  // will fail with clear error messages when actually attempting to connect.
  const hasFullYouTube = Boolean(youtubeClientId && youtubeClientSecret);
  const hasFullFacebook = Boolean(facebookAppId && facebookAppSecret);
  const hasFullTwitch = Boolean(twitchClientId && twitchClientSecret);
  const hasFullTikTok = Boolean(tiktokClientKey && tiktokClientSecret);

  return {
    authProviders: {
      google: Boolean(googleClientId && googleClientSecret && authStateSecret),
    },
    streamKeyPlatforms: {
      youtube: hasFullYouTube,
      facebook: hasFullFacebook,
      twitch: hasFullTwitch,
      tiktok: hasFullTikTok,
    },
    // Diagnostic info for admin UI - shows what's configured vs what's missing
    oauthDiagnostics:
      {
        youtube: {
          configured: hasFullYouTube,
          missingSecret: !!youtubeClientId && !youtubeClientSecret,
        },
        facebook: {
          configured: hasFullFacebook,
          missingSecret: !!facebookAppId && !facebookAppSecret,
        },
        twitch: { configured: hasFullTwitch, missingSecret: !!twitchClientId && !twitchClientSecret },
        tiktok: {
          configured: hasFullTikTok,
          missingSecret: !!tiktokClientKey && !tiktokClientSecret,
        },
      },
  };
};

const getAuthStateSecret = () =>
  String(
    process.env.AUTH_STATE_SECRET ||
      process.env.GOOGLE_CLIENT_SECRET ||
      process.env.YOUTUBE_CLIENT_SECRET ||
      '',
  ).trim();

const signAuthState = (rawState) => {
  const secret = getAuthStateSecret();
  if (!secret) return '';
  return createHmac('sha256', secret).update(rawState).digest('base64url');
};

const createAuthState = (payload) => {
  const rawPayload = base64UrlEncode(JSON.stringify(payload));
  const signature = signAuthState(rawPayload);
  if (!signature) return '';
  return `${rawPayload}.${signature}`;
};

const parseAuthState = (encodedState) => {
  const [rawPayload, signature] = String(encodedState || '').split('.', 2);
  if (!rawPayload || !signature) {
    return null;
  }

  const expectedSignature = signAuthState(rawPayload);
  if (!expectedSignature) {
    return null;
  }

  const expectedBuffer = Buffer.from(expectedSignature);
  const actualBuffer = Buffer.from(signature);
  if (expectedBuffer.length !== actualBuffer.length) {
    return null;
  }
  if (!timingSafeEqual(expectedBuffer, actualBuffer)) {
    return null;
  }

  try {
    const payload = JSON.parse(base64UrlDecode(rawPayload));
    if (!payload || typeof payload !== 'object') {
      return null;
    }
    const issuedAt = Number(payload.ts || 0);
    if (!Number.isFinite(issuedAt) || issuedAt <= 0) {
      return null;
    }
    if (Date.now() - issuedAt > OAUTH_STATE_MAX_AGE_MS) {
      return null;
    }
    return payload;
  } catch {
    return null;
  }
};

const getYouTubeOAuthCredentials = () => {
  const oauth = getConfig('oauth') || {};
  return {
    clientId: String(process.env.YOUTUBE_CLIENT_ID || oauth.youtubeClientId || '').trim(),
    clientSecret: String(process.env.YOUTUBE_CLIENT_SECRET || '').trim(),
  };
};

const getExpiryFromSeconds = (seconds, fallbackSeconds = 3600) => {
  const expiresIn = Number(seconds);
  const safeSeconds = Number.isFinite(expiresIn) && expiresIn > 0 ? expiresIn : fallbackSeconds;
  return new Date(Date.now() + safeSeconds * 1000).toISOString();
};

const isExpiredOrNearExpiry = (expiresAt) => {
  const expiresMs = new Date(String(expiresAt || '')).getTime();
  if (!Number.isFinite(expiresMs)) return true;
  return expiresMs <= Date.now() + YOUTUBE_TOKEN_REFRESH_SKEW_MS;
};

const requestYouTubeTokenExchange = async ({ code, redirectUri }) => {
  const { clientId, clientSecret } = getYouTubeOAuthCredentials();
  if (!clientId || !clientSecret) {
    throw createHttpError(
      500,
      'YouTube OAuth server configuration is incomplete. Add YOUTUBE_CLIENT_SECRET.',
    );
  }
  if (!code) {
    throw createHttpError(400, 'Missing YouTube authorization code.');
  }
  if (!redirectUri) {
    throw createHttpError(400, 'Missing OAuth redirect URI.');
  }

  const body = new URLSearchParams({
    code,
    client_id: clientId,
    client_secret: clientSecret,
    redirect_uri: redirectUri,
    grant_type: 'authorization_code',
  });

  const response = await fetch(GOOGLE_TOKEN_ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });
  const payload = await parseJsonResponse(response);

  if (!response.ok) {
    // Log only the error fields: the full payload can carry tokens or
    // other sensitive values and must never land in logs.
    const googleError = payload?.error || '';
    const googleDesc = payload?.error_description || '';
    console.error('YouTube token exchange failed:', googleError, googleDesc);
    const message = googleDesc || googleError || 'Failed to exchange YouTube OAuth code.';
    const status = String(googleError).toLowerCase() === 'invalid_grant' ? 400 : 502;
    throw createHttpError(status, `${message} (${googleError})`, payload);
  }

  return payload;
};

const requestYouTubeTokenRefresh = async (refreshToken) => {
  const { clientId, clientSecret } = getYouTubeOAuthCredentials();
  if (!clientId || !clientSecret) {
    throw createHttpError(
      500,
      'YouTube OAuth server configuration is incomplete. Add YOUTUBE_CLIENT_SECRET.',
    );
  }
  if (!refreshToken) {
    throw createHttpError(401, 'YouTube refresh token missing. Reconnect your YouTube account.');
  }

  const body = new URLSearchParams({
    refresh_token: refreshToken,
    client_id: clientId,
    client_secret: clientSecret,
    grant_type: 'refresh_token',
  });

  const response = await fetch(GOOGLE_TOKEN_ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });
  const payload = await parseJsonResponse(response);

  if (!response.ok) {
    const message =
      payload?.error_description || payload?.error || 'Failed to refresh YouTube access token.';
    const status = String(payload?.error || '').toLowerCase() === 'invalid_grant' ? 401 : 502;
    throw createHttpError(status, message, payload);
  }

  return payload;
};

const buildYouTubeApiUrl = (pathName, query = {}) => {
  const url = new URL(`${YOUTUBE_API_BASE_URL}/${pathName}`);
  Object.entries(query).forEach(([key, value]) => {
    if (value === undefined || value === null || value === '') return;
    url.searchParams.set(key, String(value));
  });
  return url.toString();
};

// YouTube's Live Streaming API (liveStreams/liveBroadcasts) is documented by Google as
// occasionally returning transient 5xx errors (commonly surfaced as a generic
// "Internal error encountered." / status INTERNAL) that succeed on a plain retry.
// Google's own API guidance recommends exponential backoff for these. Only retry
// on 5xx (server-side/transient) -- never on 4xx (auth/permission/bad-request), which
// won't be fixed by retrying and should fail fast.
const YOUTUBE_RETRYABLE_STATUS = new Set([500, 502, 503, 504]);
const YOUTUBE_MAX_ATTEMPTS = 3;
const YOUTUBE_RETRY_BASE_DELAY_MS = 400;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const youtubeApiRequest = async ({ accessToken, pathName, method = 'GET', query, body }) => {
  if (!accessToken) {
    throw createHttpError(401, 'Missing YouTube access token. Reconnect your account.');
  }

  let lastError;
  for (let attempt = 1; attempt <= YOUTUBE_MAX_ATTEMPTS; attempt += 1) {
    const response = await fetch(buildYouTubeApiUrl(pathName, query), {
      method,
      headers: {
        Authorization: `Bearer ${accessToken}`,
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const payload = await parseJsonResponse(response);

    if (response.ok) {
      return payload;
    }

    const message =
      payload?.error?.message ||
      payload?.error_description ||
      `YouTube API request failed (${response.status}).`;
    lastError = createHttpError(response.status, message, payload);

    const isRetryable = YOUTUBE_RETRYABLE_STATUS.has(response.status);
    const hasAttemptsLeft = attempt < YOUTUBE_MAX_ATTEMPTS;
    if (!isRetryable || !hasAttemptsLeft) {
      throw lastError;
    }

    const delayMs = YOUTUBE_RETRY_BASE_DELAY_MS * 2 ** (attempt - 1);
    console.warn(
      `YouTube API transient ${response.status} on ${pathName} (attempt ${attempt}/${YOUTUBE_MAX_ATTEMPTS}): ${message} -- retrying in ${delayMs}ms`,
    );
    await sleep(delayMs);
  }

  throw lastError;
};

const parseYouTubeChannels = (payload) => {
  const items = Array.isArray(payload?.items) ? payload.items : [];
  return items
    .map((channel) => ({
      id: String(channel?.id || '').trim(),
      name: String(channel?.snippet?.title || '').trim(),
      thumbnailUrl:
        String(
          channel?.snippet?.thumbnails?.default?.url ||
            channel?.snippet?.thumbnails?.medium?.url ||
            channel?.snippet?.thumbnails?.high?.url ||
            '',
        ).trim() || undefined,
    }))
    .filter((channel) => channel.id && channel.name);
};

const parseYouTubeIngestionInfo = (stream) => {
  const streamKey = String(stream?.cdn?.ingestionInfo?.streamName || '').trim();
  const ingestUrl = String(stream?.cdn?.ingestionInfo?.ingestionAddress || '').trim();
  return { streamKey, ingestUrl };
};

const listYouTubeStreams = async (accessToken) => {
  const payload = await youtubeApiRequest({
    accessToken,
    pathName: 'liveStreams',
    query: {
      part: 'id,snippet,cdn,status',
      mine: 'true',
      maxResults: '50',
    },
  });
  return Array.isArray(payload?.items) ? payload.items : [];
};

const createYouTubeStream = async (accessToken) => {
  return youtubeApiRequest({
    accessToken,
    pathName: 'liveStreams',
    method: 'POST',
    query: { part: 'id,snippet,cdn,status,contentDetails' },
    body: {
      snippet: { title: `ChatScream Stream ${new Date().toISOString()}` },
      cdn: {
        ingestionType: 'rtmp',
        frameRate: 'variable',
        resolution: 'variable',
      },
      contentDetails: { isReusable: true },
    },
  });
};

const listYouTubeChannels = async (accessToken) => {
  const payload = await youtubeApiRequest({
    accessToken,
    pathName: 'channels',
    query: {
      part: 'id,snippet',
      mine: 'true',
      maxResults: '50',
    },
  });
  return parseYouTubeChannels(payload);
};

const getConnectedYouTubeAccount = async (uid) => {
  const youtube = await getConnectedPlatform(uid, 'youtube');
  if (!youtube) {
    throw createHttpError(400, 'YouTube account is not connected.');
  }
  return { youtube };
};

const refreshStoredYouTubeAccessToken = async (uid, youtubeAccount) => {
  const refreshed = await requestYouTubeTokenRefresh(String(youtubeAccount?.refreshToken || ''));
  const accessToken = String(refreshed?.access_token || '').trim();
  if (!accessToken) {
    throw createHttpError(502, 'YouTube refresh response did not include an access token.');
  }

  const nextYoutube = {
    ...youtubeAccount,
    accessToken,
    refreshToken: String(refreshed?.refresh_token || youtubeAccount?.refreshToken || '').trim(),
    expiresAt: getExpiryFromSeconds(refreshed?.expires_in, 3600),
    scope:
      typeof refreshed?.scope === 'string' && refreshed.scope.trim()
        ? refreshed.scope.trim()
        : youtubeAccount?.scope,
  };

  await setConnectedPlatform(uid, 'youtube', nextYoutube);
  return nextYoutube;
};

const executeWithYouTubeAccessToken = async (uid, handler) => {
  const { youtube } = await getConnectedYouTubeAccount(uid);
  let activeAccount = youtube;

  if (isExpiredOrNearExpiry(activeAccount?.expiresAt)) {
    activeAccount = await refreshStoredYouTubeAccessToken(uid, activeAccount);
  }

  try {
    return await handler(activeAccount.accessToken, activeAccount);
  } catch (error) {
    if (getHttpErrorStatus(error, 500) !== 401 || !activeAccount?.refreshToken) {
      throw error;
    }
    const refreshed = await refreshStoredYouTubeAccessToken(uid, activeAccount);
    return handler(refreshed.accessToken, refreshed);
  }
};

// ── Multistreaming destination OAuth lifecycle (Assembly Bible Phase 4,
// item 17) ────────────────────────────────────────────────────────────────
// The client (services/oauthService.ts) already calls these flows; the
// server side was never wired, so every destination connect dead-ended in
// a 404 at token exchange. These helpers complete the lifecycle for the
// four OAuth platforms: code exchange, token refresh, stream-key fetch,
// and revocation. Secrets stay server-side; only the summary (never
// tokens or keys) is ever returned to the client.

const DESTINATION_OAUTH_PLATFORMS = ['youtube', 'facebook', 'twitch', 'tiktok'];

const getFacebookOAuthCredentials = () => ({
  appId: String(process.env.FACEBOOK_APP_ID || getConfig('oauth')?.facebookAppId || '').trim(),
  appSecret: String(process.env.FACEBOOK_APP_SECRET || '').trim(),
});

const getTwitchOAuthCredentials = () => ({
  clientId: String(process.env.TWITCH_CLIENT_ID || getConfig('oauth')?.twitchClientId || '').trim(),
  clientSecret: String(process.env.TWITCH_CLIENT_SECRET || '').trim(),
});

const getTikTokOAuthCredentials = () => ({
  clientKey: String(process.env.TIKTOK_CLIENT_KEY || getConfig('oauth')?.tiktokClientKey || '').trim(),
  clientSecret: String(process.env.TIKTOK_CLIENT_SECRET || '').trim(),
});

const getConnectedPlatformAccount = async (uid, platform) => {
  const record = await getUserByUid(uid);
  if (!record) throw createHttpError(404, 'User not found.');
  const account = record.profile?.connectedPlatforms?.[platform] || null;
  if (!account) {
    throw createHttpError(
      400,
      `${platform} account is not connected. Connect the account first.`,
    );
  }
  return { record, account };
};

/** Exchange an authorization code for tokens and store the connected
 *  account. Returns the stored account value (tokens included — the caller
 *  must strip them before responding). */
const exchangeDestinationCode = async ({ platform, code, redirectUri }) => {
  if (!code) throw createHttpError(400, 'Missing OAuth authorization code.');
  if (!redirectUri) throw createHttpError(400, 'Missing OAuth redirect URI.');
  const connectedAt = new Date().toISOString();

  if (platform === 'youtube') {
    const payload = await requestYouTubeTokenExchange({ code, redirectUri });
    const accessToken = String(payload?.access_token || '').trim();
    if (!accessToken) {
      throw createHttpError(502, 'YouTube token exchange did not return an access token.');
    }
    const channels = await listYouTubeChannels(accessToken).catch(() => []);
    const channel = channels[0] || null;
    return {
      accountId: channel?.id || '',
      channelId: channel?.id || '',
      accountName: channel?.name || 'YouTube',
      channelName: channel?.name || '',
      thumbnailUrl: channel?.thumbnailUrl,
      accessToken,
      refreshToken: String(payload?.refresh_token || '').trim(),
      expiresAt: getExpiryFromSeconds(payload?.expires_in, 3600),
      scope: String(payload?.scope || '').trim(),
      connectedAt,
    };
  }

  if (platform === 'facebook') {
    const { appId, appSecret } = getFacebookOAuthCredentials();
    if (!appId || !appSecret) {
      throw createHttpError(
        500,
        'Facebook OAuth is not configured on this server. Add FACEBOOK_APP_ID and FACEBOOK_APP_SECRET.',
      );
    }
    const shortTokenRes = await fetch(
      `${FACEBOOK_TOKEN_ENDPOINT}?` +
        new URLSearchParams({
          client_id: appId,
          client_secret: appSecret,
          redirect_uri: redirectUri,
          code,
        }),
    );
    const shortToken = await parseJsonResponse(shortTokenRes);
    if (!shortTokenRes.ok || !shortToken?.access_token) {
      const message =
        shortToken?.error?.message ||
        shortToken?.error_description ||
        'Facebook token exchange failed.';
      throw createHttpError(502, message);
    }
    // Short-lived user tokens last hours; exchange for a ~60-day token so
    // the connection survives between broadcasts.
    const longTokenRes = await fetch(
      `${FACEBOOK_TOKEN_ENDPOINT}?` +
        new URLSearchParams({
          grant_type: 'fb_exchange_token',
          client_id: appId,
          client_secret: appSecret,
          fb_exchange_token: shortToken.access_token,
        }),
    );
    const longToken = await parseJsonResponse(longTokenRes);
    const accessToken = String(
      (longTokenRes.ok && longToken?.access_token) || shortToken.access_token || '',
    ).trim();
    const expiresAt = getExpiryFromSeconds(
      longTokenRes.ok ? longToken?.expires_in : shortToken?.expires_in,
      60 * 24 * 60 * 60,
    );
    const meRes = await fetch(`${FACEBOOK_BASE_URL}/me?fields=id,name`, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    const me = await parseJsonResponse(meRes);
    return {
      accountId: String(me?.id || '').trim(),
      accountName: String(me?.name || 'Facebook').trim(),
      accessToken,
      expiresAt,
      tokenType: 'long-lived',
      connectedAt,
    };
  }

  if (platform === 'twitch') {
    const { clientId, clientSecret } = getTwitchOAuthCredentials();
    if (!clientId || !clientSecret) {
      throw createHttpError(
        500,
        'Twitch OAuth is not configured on this server. Add TWITCH_CLIENT_ID and TWITCH_CLIENT_SECRET.',
      );
    }
    const tokenRes = await fetch('https://id.twitch.tv/oauth2/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        code,
        grant_type: 'authorization_code',
        redirect_uri: redirectUri,
      }).toString(),
    });
    const token = await parseJsonResponse(tokenRes);
    if (!tokenRes.ok || !token?.access_token) {
      const message =
        token?.message || token?.error_description || 'Twitch token exchange failed.';
      throw createHttpError(502, message);
    }
    const usersRes = await fetch('https://api.twitch.tv/helix/users', {
      headers: {
        Authorization: `Bearer ${token.access_token}`,
        'Client-Id': clientId,
      },
    });
    const users = await parseJsonResponse(usersRes);
    const user = Array.isArray(users?.data) ? users.data[0] : null;
    return {
      accountId: String(user?.id || '').trim(),
      accountName: String(user?.display_name || user?.login || 'Twitch').trim(),
      channelName: String(user?.login || '').trim(),
      accessToken: String(token.access_token).trim(),
      refreshToken: String(token?.refresh_token || '').trim(),
      expiresAt: getExpiryFromSeconds(token?.expires_in, 3600),
      scope: Array.isArray(token?.scope) ? token.scope.join(' ') : String(token?.scope || ''),
      connectedAt,
    };
  }

  if (platform === 'tiktok') {
    const { clientKey, clientSecret } = getTikTokOAuthCredentials();
    if (!clientKey || !clientSecret) {
      throw createHttpError(
        500,
        'TikTok OAuth is not configured on this server. Add TIKTOK_CLIENT_KEY and TIKTOK_CLIENT_SECRET.',
      );
    }
    const tokenRes = await fetch('https://open.tiktokapis.com/v2/oauth/token/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_key: clientKey,
        client_secret: clientSecret,
        code,
        grant_type: 'authorization_code',
        redirect_uri: redirectUri,
      }).toString(),
    });
    const token = await parseJsonResponse(tokenRes);
    if (!tokenRes.ok || !token?.access_token) {
      const message =
        token?.error?.message || token?.error_description || 'TikTok token exchange failed.';
      throw createHttpError(502, message);
    }
    const accessToken = String(token.access_token).trim();
    let displayName = 'TikTok';
    try {
      const infoRes = await fetch(
        'https://open.tiktokapis.com/v2/user/info/?fields=open_id,display_name',
        { headers: { Authorization: `Bearer ${accessToken}` } },
      );
      const info = await parseJsonResponse(infoRes);
      if (infoRes.ok && info?.data?.user?.display_name) {
        displayName = String(info.data.user.display_name).trim();
      }
    } catch {
      // Display name is cosmetic; the connection itself already succeeded.
    }
    return {
      accountId: String(token?.open_id || '').trim(),
      accountName: displayName,
      accessToken,
      refreshToken: String(token?.refresh_token || '').trim(),
      expiresAt: getExpiryFromSeconds(token?.expires_in, 3600),
      scope: String(token?.scope || '').trim(),
      connectedAt,
    };
  }

  throw createHttpError(501, `OAuth exchange is not supported for platform: ${platform}.`);
};

/** Refresh a stored account's access token in place. Returns the updated
 *  stored account. Facebook has no refresh token: its long-lived token is
 *  re-exchanged instead. */
const refreshDestinationToken = async (uid, platform, account) => {
  if (platform === 'youtube') {
    return refreshStoredYouTubeAccessToken(uid, account);
  }

  if (platform === 'facebook') {
    const { appId, appSecret } = getFacebookOAuthCredentials();
    if (!appId || !appSecret) {
      throw createHttpError(
        500,
        'Facebook OAuth is not configured on this server. Add FACEBOOK_APP_ID and FACEBOOK_APP_SECRET.',
      );
    }
    if (!account?.accessToken) {
      throw createHttpError(401, 'Facebook token missing. Reconnect your Facebook account.');
    }
    const res = await fetch(
      `${FACEBOOK_TOKEN_ENDPOINT}?` +
        new URLSearchParams({
          grant_type: 'fb_exchange_token',
          client_id: appId,
          client_secret: appSecret,
          fb_exchange_token: account.accessToken,
        }),
    );
    const payload = await parseJsonResponse(res);
    if (!res.ok || !payload?.access_token) {
      throw createHttpError(
        401,
        payload?.error?.message || 'Facebook token could not be renewed. Reconnect your Facebook account.',
      );
    }
    const next = {
      ...account,
      accessToken: String(payload.access_token).trim(),
      expiresAt: getExpiryFromSeconds(payload?.expires_in, 60 * 24 * 60 * 60),
    };
    await setConnectedPlatform(uid, 'facebook', next);
    return next;
  }

  if (platform === 'twitch') {
    const { clientId, clientSecret } = getTwitchOAuthCredentials();
    if (!clientId || !clientSecret) {
      throw createHttpError(
        500,
        'Twitch OAuth is not configured on this server. Add TWITCH_CLIENT_ID and TWITCH_CLIENT_SECRET.',
      );
    }
    if (!account?.refreshToken) {
      throw createHttpError(401, 'Twitch refresh token missing. Reconnect your Twitch account.');
    }
    const res = await fetch('https://id.twitch.tv/oauth2/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        grant_type: 'refresh_token',
        refresh_token: account.refreshToken,
      }).toString(),
    });
    const payload = await parseJsonResponse(res);
    if (!res.ok || !payload?.access_token) {
      throw createHttpError(
        401,
        payload?.message || 'Twitch token could not be refreshed. Reconnect your Twitch account.',
      );
    }
    const next = {
      ...account,
      accessToken: String(payload.access_token).trim(),
      refreshToken: String(payload?.refresh_token || account.refreshToken || '').trim(),
      expiresAt: getExpiryFromSeconds(payload?.expires_in, 3600),
      scope: Array.isArray(payload?.scope)
        ? payload.scope.join(' ')
        : String(payload?.scope || account?.scope || ''),
    };
    await setConnectedPlatform(uid, 'twitch', next);
    return next;
  }

  if (platform === 'tiktok') {
    const { clientKey, clientSecret } = getTikTokOAuthCredentials();
    if (!clientKey || !clientSecret) {
      throw createHttpError(
        500,
        'TikTok OAuth is not configured on this server. Add TIKTOK_CLIENT_KEY and TIKTOK_CLIENT_SECRET.',
      );
    }
    if (!account?.refreshToken) {
      throw createHttpError(401, 'TikTok refresh token missing. Reconnect your TikTok account.');
    }
    const res = await fetch('https://open.tiktokapis.com/v2/oauth/token/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_key: clientKey,
        client_secret: clientSecret,
        grant_type: 'refresh_token',
        refresh_token: account.refreshToken,
      }).toString(),
    });
    const payload = await parseJsonResponse(res);
    if (!res.ok || !payload?.access_token) {
      throw createHttpError(
        401,
        payload?.error?.message || 'TikTok token could not be refreshed. Reconnect your TikTok account.',
      );
    }
    const next = {
      ...account,
      accessToken: String(payload.access_token).trim(),
      refreshToken: String(payload?.refresh_token || account.refreshToken || '').trim(),
      expiresAt: getExpiryFromSeconds(payload?.expires_in, 3600),
      scope: String(payload?.scope || account?.scope || ''),
    };
    await setConnectedPlatform(uid, 'tiktok', next);
    return next;
  }

  throw createHttpError(501, `Token refresh is not supported for platform: ${platform}.`);
};

/** Best-effort provider-side revocation. Never throws: disconnect must
 *  succeed even when the provider is unreachable — the stored record is
 *  dropped by the caller either way. Returns true when the provider
 *  confirmed the revocation. */
const revokeDestinationToken = async (platform, account) => {
  try {
    if (platform === 'youtube') {
      const token = String(account?.refreshToken || account?.accessToken || '').trim();
      if (!token) return false;
      const res = await fetch('https://oauth2.googleapis.com/revoke', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ token }).toString(),
      });
      return res.ok;
    }
    if (platform === 'twitch') {
      const { clientId } = getTwitchOAuthCredentials();
      const token = String(account?.accessToken || '').trim();
      if (!token || !clientId) return false;
      const res = await fetch('https://id.twitch.tv/oauth2/revoke', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ client_id: clientId, token }).toString(),
      });
      return res.ok;
    }
    if (platform === 'facebook') {
      const userId = String(account?.accountId || '').trim();
      const token = String(account?.accessToken || '').trim();
      if (!userId || !token) return false;
      const res = await fetch(`${FACEBOOK_BASE_URL}/${userId}/permissions`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      });
      return res.ok;
    }
    if (platform === 'tiktok') {
      const { clientKey } = getTikTokOAuthCredentials();
      const token = String(account?.accessToken || '').trim();
      if (!token || !clientKey) return false;
      const res = await fetch('https://open.tiktokapis.com/v2/oauth/revoke/', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ client_key: clientKey, token }).toString(),
      });
      return res.ok;
    }
  } catch (error) {
    console.warn(`Token revocation failed for ${platform}:`, error?.message || error);
  }
  return false;
};

const LEGACY_HASH_ALGORITHM = 'sha256';
const PASSWORD_HASH_ALGORITHM = 'bcrypt';
const BCRYPT_ROUNDS = Math.max(12, Number.parseInt(process.env.BCRYPT_COST || '12', 10) || 12);

const hashLegacyPassword = (value = '') => createHash('sha256').update(value).digest('hex');
const isLegacySha256Hash = (value = '') => /^[a-f0-9]{64}$/i.test(String(value || '').trim());
const isBcryptHash = (value = '') => /^\$2[aby]\$/i.test(String(value || '').trim());
const hashPassword = async (value = '') => bcrypt.hash(value, BCRYPT_ROUNDS);

const verifyPassword = async (value = '', record = null) => {
  const passwordHash = String(record?.passwordHash || '');
  const passwordAlgorithm = String(record?.passwordAlgorithm || '')
    .trim()
    .toLowerCase();

  if (!passwordHash || !value) {
    return { verified: false, needsUpgrade: false };
  }

  if (passwordAlgorithm === PASSWORD_HASH_ALGORITHM || isBcryptHash(passwordHash)) {
    const verified = await bcrypt.compare(value, passwordHash);
    return {
      verified,
      needsUpgrade: verified && passwordAlgorithm !== PASSWORD_HASH_ALGORITHM,
    };
  }

  const legacyMatch = hashLegacyPassword(value) === passwordHash;
  if (
    legacyMatch &&
    (passwordAlgorithm === LEGACY_HASH_ALGORITHM || isLegacySha256Hash(passwordHash))
  ) {
    return {
      verified: true,
      needsUpgrade: true,
      upgradedHash: await hashPassword(value),
    };
  }

  return { verified: false, needsUpgrade: false };
};

const issueSession = async (uid) => {
  const token = randomUUID();
  const expiresAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
  await saveSession({ token, uid, expiresAt });
  return { token, expiresAt };
};

const buildSessionPayload = async (uid, existingToken, existingExpiry) => {
  const record = await getUserByUid(uid);
  if (!record) return null;
  const profile = getPublicProfile(record);
  const token = existingToken || (await issueSession(uid)).token;
  const expiresAt = existingExpiry || new Date(Date.now() + 60 * 60 * 1000).toISOString();
  if (!existingToken) {
    await saveSession({ token, uid, expiresAt });
  }
  return {
    session: {
      token,
      expiresAt,
      user: {
        uid: profile.uid,
        email: profile.email,
        displayName: profile.displayName,
        photoURL: profile.photoURL || '',
      },
    },
  };
};

const isAdmin = (profile) => profile?.role === 'admin';

const requireAdmin = (req, res, next) => {
  if (!isAdmin(req.auth?.profile)) {
    res.status(403).json({ message: 'Admin access required.' });
    return;
  }
  next();
};

/** Audit-log admin mutations (who changed what, when). Applied after
 *  requireAdmin so only authorized actions are recorded. */
const auditAdminAction = (action) => (req, _res, next) => {
  audit('admin.action', {
    action,
    uid: req.auth?.record?.uid || '',
    method: req.method,
    path: req.path,
  });
  next();
};

const OAUTH_PLATFORMS = new Set(['youtube', 'facebook', 'twitch', 'tiktok']);
const USER_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const parseValidatedUserId = (value) => {
  const userId = String(value || '').trim();
  if (!userId || !USER_ID_PATTERN.test(userId)) {
    return null;
  }
  return userId;
};

const deepMerge = (target, patch) => {
  if (!patch || typeof patch !== 'object') return target;
  const next = Array.isArray(target) ? [...target] : { ...(target || {}) };
  Object.entries(patch).forEach(([key, value]) => {
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      next[key] = deepMerge(next[key], value);
    } else {
      next[key] = value;
    }
  });
  return next;
};

const NON_ADMIN_EDITABLE_PROFILE_FIELDS = new Set(['displayName', 'photoURL', 'settings', 'onboarding']);
const NON_ADMIN_BLOCKED_PROFILE_FIELDS = new Set([
  'role',
  'subscription',
  'usage',
  'affiliate',
  'connectedPlatforms',
]);

const canEditUserProfile = (authProfile, authUid, targetUid) =>
  isAdmin(authProfile) || authUid === targetUid;

const validateUserProfileWrite = (isAdminCaller, payload = {}) => {
  if (isAdminCaller) {
    return { ok: true };
  }

  const keys = Object.keys(payload || {});
  const blockedKeys = keys.filter((key) => NON_ADMIN_BLOCKED_PROFILE_FIELDS.has(key));
  if (blockedKeys.length) {
    return {
      ok: false,
      status: 403,
      message: `You are not allowed to edit sensitive profile fields: ${blockedKeys.join(', ')}`,
    };
  }

  const disallowedKeys = keys.filter((key) => !NON_ADMIN_EDITABLE_PROFILE_FIELDS.has(key));
  if (disallowedKeys.length) {
    return {
      ok: false,
      status: 403,
      message: `You can only edit these fields: ${Array.from(NON_ADMIN_EDITABLE_PROFILE_FIELDS).join(', ')}`,
    };
  }

  return { ok: true };
};

// Guided onboarding answers are user-editable but never trusted raw:
// shared/onboarding.js drops unknown values and rebuilds the setup.
const sanitizeProfileWrite = (body = {}) => {
  if (!body || typeof body !== 'object' || !('onboarding' in body)) return body;
  const onboarding = sanitizeOnboardingRecord(body.onboarding);
  const next = { ...body };
  if (onboarding) next.onboarding = onboarding;
  else delete next.onboarding;
  return next;
};

const ensureAffiliateForProfile = (profile) => {
  const next = { ...profile };
  if (!next.affiliate) {
    next.affiliate = {
      code: createAffiliateCode(),
      referredBy: '',
      referredByUserId: '',
      referrals: 0,
      totalEarnings: 0,
      pendingPayout: 0,
    };
  }
  const code = normalizeCode(next.affiliate.code || createAffiliateCode());
  next.affiliate.code = code;

  const existing = getAffiliate(code);
  if (!existing) {
    setAffiliate({
      code,
      ownerId: next.uid,
      ownerEmail: next.email,
      ownerName: next.displayName,
      commissionRate: DEFAULT_AFFILIATE_COMMISSION_RATE,
      bonusTrialDays: 3,
      totalReferrals: 0,
      totalEarnings: 0,
      createdAt: nowIso(),
      isActive: true,
    });
  }
  return next;
};

app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    service: 'chatscream-api',
    timestamp: nowIso(),
    identityStorage: getIdentityStorageMode(),
    managedIdentityRequired: isManagedIdentityStorageRequired(),
  });
});

app.get('/api/ready', (_req, res) => {
  const identityStorage = getIdentityStorageMode();
  const managedRequired = isManagedIdentityStorageRequired();
  const ready =
    !managedRequired || identityStorage === 'postgres+redis' || identityStorage === 'postgres';
  res.status(ready ? 200 : 503).json({
    ok: ready,
    service: 'chatscream-api',
    timestamp: nowIso(),
    identityStorage,
    managedIdentityRequired: managedRequired,
  });
});

// ── Guest cameras (Phase 2, item 9) ──────────────────────────────────────
// Expiring, HMAC-signed invite tokens + server-issued ICE servers (STUN +
// TURN when the operator configured one). The signaling itself stays on
// /ws/signal/:roomId in server/index.js — these routes only mint/verify
// invites and hand out ICE config.
app.post(
  '/api/guests/invites',
  rateLimiter(60),
  requireAuth,
  asyncHandler(async (req, res) => {
    const roomId = String(req.body?.roomId || '').trim();
    if (!roomId || roomId.length > 64) {
      res.status(400).json({ message: 'A roomId is required.' });
      return;
    }
    const requestedTtl = Number(req.body?.ttlMs) || DEFAULT_GUEST_INVITE_TTL_MS;
    const ttlMs = Math.min(Math.max(requestedTtl, 60 * 1000), MAX_GUEST_INVITE_TTL_MS);
    const { token, expiresAt } = mintGuestInviteToken(roomId, { ttlMs });
    const base =
      String(process.env.APP_BASE_URL || '').trim().replace(/\/$/, '') ||
      `${req.protocol}://${req.get('host')}`;
    res.status(201).json({
      token,
      roomId,
      expiresAt,
      inviteUrl: `${base}/guest/${encodeURIComponent(roomId)}?invite=${encodeURIComponent(token)}`,
    });
  }),
);

app.get(
  '/api/guests/invites/:token',
  rateLimiter(120),
  asyncHandler(async (req, res) => {
    const result = verifyGuestInviteToken(req.params.token || '');
    if (!result.valid) {
      res
        .status(result.reason === 'expired' ? 410 : 400)
        .json({ valid: false, reason: result.reason });
      return;
    }
    res.json({ valid: true, roomId: result.roomId, expiresAt: result.expiresAt });
  }),
);

app.get(
  '/api/rtc/ice-servers',
  rateLimiter(120),
  asyncHandler(async (_req, res) => {
    const { iceServers, turnConfigured } = getIceServers();
    res.json({ iceServers, turnConfigured });
  }),
);

app.post(
  '/api/auth/signup',
  asyncHandler(async (req, res) => {
    const email = normalizeEmail(req.body?.email || '');
    const password = String(req.body?.password || '');
    const displayName = String(req.body?.displayName || '').trim();
    const referralCode = normalizeCode(req.body?.referralCode || '');

    if (!email || !password || password.length < 6) {
      res.status(400).json({ message: 'Valid email and password are required.' });
      return;
    }
    if (await getUserByEmail(email)) {
      res.status(409).json({ message: 'This email is already registered.' });
      return;
    }

    const referredAffiliate = referralCode ? await findAffiliateByCode(referralCode) : null;
    const uid = randomUUID();
    const profile = applyAccessOverrides(
      ensureAffiliateForProfile(
        createUserProfile({
          uid,
          email,
          displayName: displayName || email.split('@')[0],
          referredByCode: referredAffiliate?.code || '',
          referredByUserId: referredAffiliate?.ownerId || '',
        }),
      ),
    );

    await putUser({
      uid,
      email,
      passwordHash: await hashPassword(password),
      passwordAlgorithm: PASSWORD_HASH_ALGORITHM,
      profile,
    });

    if (referredAffiliate?.isActive) {
      await recordDurableReferral({
        referredUserId: uid,
        referralCode: referredAffiliate.code,
        referrerId: referredAffiliate.ownerId,
      });
    }

    const payload = await buildSessionPayload(uid);
    res.status(201).json(payload);
  }),
);

app.post(
  '/api/auth/login',
  asyncHandler(async (req, res) => {
    const email = normalizeEmail(req.body?.email || '');
    const password = String(req.body?.password || '');
    const record = await getUserByEmail(email);

    if (!record) {
      res.status(401).json({ message: 'Invalid email or password.' });
      return;
    }

    const verification = await verifyPassword(password, record);
    if (!verification.verified) {
      res.status(401).json({ message: 'Invalid email or password.' });
      return;
    }

    if (verification.needsUpgrade) {
      await putUser({
        ...record,
        email: normalizeEmail(record.email),
        passwordHash: verification.upgradedHash || (await hashPassword(password)),
        passwordAlgorithm: PASSWORD_HASH_ALGORITHM,
      });
    }

    const payload = await buildSessionPayload(record.uid);
    res.json(payload);
  }),
);

app.get(
  '/api/auth/session',
  requireAuth,
  asyncHandler(async (req, res) => {
    const payload = await buildSessionPayload(
      req.auth.record.uid,
      req.auth.token,
      req.auth.session.expiresAt,
    );
    res.json(payload);
  }),
);

app.get(
  '/api/auth/me',
  requireAuth,
  asyncHandler(async (req, res) => {
    const payload = await buildSessionPayload(
      req.auth.record.uid,
      req.auth.token,
      req.auth.session.expiresAt,
    );
    res.json(payload);
  }),
);

// GET /api/auth/plan — subscription facts for server-side enforcement
// (the relay fetches this with the director's token to enforce plan
// destination/session limits; the browser copy is UX only). Returns the
// canonical plan id, subscription status, and email — never tokens.
app.get(
  '/api/auth/plan',
  requireAuth,
  asyncHandler(async (req, res) => {
    const subscription = req.auth.record.profile?.subscription || {};
    res.json({
      plan: String(subscription.plan || 'free'),
      status: String(subscription.status || 'active'),
      email: String(req.auth.record.email || ''),
    });
  }),
);

app.post(
  '/api/auth/refresh',
  requireAuth,
  asyncHandler(async (req, res) => {
    await removeSession(req.auth.token);
    const payload = await buildSessionPayload(req.auth.record.uid);
    res.json(payload);
  }),
);

app.post(
  '/api/auth/logout',
  requireAuth,
  asyncHandler(async (req, res) => {
    await removeSession(req.auth.token);
    res.json({ success: true });
  }),
);

app.post(
  '/api/auth/reset-password',
  asyncHandler(async (req, res) => {
    const email = normalizeEmail(req.body?.email || '');
    const result = await issuePasswordResetToken({
      email,
      ip: req.ip,
      getUserByEmail,
      savePasswordResetToken,
    });

    if (result.email && result.token) {
      try {
        await dispatchPasswordResetEmail({
          email: result.email,
          token: result.token,
        });
      } catch (error) {
        console.error('Failed to dispatch password reset email:', error);
      }
    }

    const payload = getGenericResetResponse();
    // The live reset token is only ever returned in test runs. There is no
    // production reason to echo it: the endpoint is unauthenticated, so
    // returning the token here would let anyone take over the account.
    if (process.env.NODE_ENV === 'test' && result.token) {
      payload.resetToken = result.token;
      payload.expiresAt = result.expiresAt;
    }
    res.json(payload);
  }),
);

app.post(
  '/api/auth/reset-password/confirm',
  asyncHandler(async (req, res) => {
    const outcome = await confirmPasswordReset({
      token: req.body?.token,
      nextPassword: req.body?.password,
      ip: req.ip,
      consumePasswordResetToken,
      getUserByUid,
      putUser,
    });
    if (!outcome.ok && outcome.status === 429 && outcome.retryAfterSeconds > 0) {
      res.setHeader('Retry-After', String(outcome.retryAfterSeconds));
    }
    res.status(outcome.status).json(outcome.body);
  }),
);

app.post(['/api/auth/oauth/start', '/api/auth/social/start'], (req, res) => {
  const provider = String(req.body?.provider || '')
    .trim()
    .toLowerCase();
  const referral = normalizeCode(req.body?.referralCode || '');
  if (!provider) {
    res.status(400).json({ message: 'Provider is required.' });
    return;
  }
  if (!['google', 'facebook'].includes(provider)) {
    res.status(400).json({ message: `${provider} sign-in is not available yet.` });
    return;
  }
  const redirectUrl = `/api/auth/oauth/${provider}${referral ? `?ref=${encodeURIComponent(referral)}` : ''}`;
  res.json({ redirectUrl });
});

app.get(
  '/api/auth/oauth/google/callback',
  asyncHandler(async (req, res) => {
    // YouTube streaming-destination connects reuse this already-authorized
    // Google callback. Their state is client-generated base64 JSON rather than
    // signed account-login state, so hand the code straight back to Studio
    // instead of failing account-state verification. Handled inside the route
    // so it works no matter which file boots the process.
    const destinationTarget = buildYouTubeDestinationRedirectTarget(req.query);
    if (destinationTarget) {
      res.set('Cache-Control', 'no-store');
      res.redirect(302, destinationTarget);
      return;
    }

    const queryError = String(req.query.error || '').trim();
    if (queryError) {
      const message = queryError === 'access_denied' ? 'Authorization was denied.' : queryError;
      redirectToFrontendOAuth(req, res, { platform: 'google', error: message });
      return;
    }

    const code = String(req.query.code || '').trim();
    const state = String(req.query.state || '').trim();
    if (!code || !state) {
      redirectToFrontendOAuth(req, res, {
        platform: 'google',
        error: 'Missing authorization code or state.',
      });
      return;
    }

    const parsedState = parseAuthState(state);
    if (!parsedState) {
      redirectToFrontendOAuth(req, res, {
        platform: 'google',
        error: 'Invalid or expired sign-in state. Please try again.',
      });
      return;
    }

    const { clientId, clientSecret } = getGoogleAuthCredentials();
    if (!clientId || !clientSecret) {
      redirectToFrontendOAuth(req, res, {
        platform: 'google',
        error: 'Google sign-in is not configured.',
      });
      return;
    }

    const redirectUri = `${getOAuthRedirectBaseUrl(req)}/api/auth/oauth/google/callback`;
    const tokenBody = new URLSearchParams({
      code,
      client_id: clientId,
      client_secret: clientSecret,
      redirect_uri: redirectUri,
      grant_type: 'authorization_code',
    });

    const tokenResponse = await fetch(GOOGLE_TOKEN_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: tokenBody.toString(),
    });
    const tokenPayload = await parseJsonResponse(tokenResponse);
    if (!tokenResponse.ok) {
      const message =
        tokenPayload?.error_description ||
        tokenPayload?.error ||
        'Failed to complete Google sign-in.';
      redirectToFrontendOAuth(req, res, { platform: 'google', error: message });
      return;
    }

    const accessToken = String(tokenPayload?.access_token || '').trim();
    if (!accessToken) {
      redirectToFrontendOAuth(req, res, {
        platform: 'google',
        error: 'Google sign-in did not return an access token.',
      });
      return;
    }

    const userInfoResponse = await fetch(GOOGLE_USERINFO_ENDPOINT, {
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    });
    const userInfo = await parseJsonResponse(userInfoResponse);
    if (!userInfoResponse.ok) {
      const message =
        userInfo?.error_description || userInfo?.error || 'Failed to fetch Google profile.';
      redirectToFrontendOAuth(req, res, { platform: 'google', error: message });
      return;
    }

    const email = normalizeEmail(userInfo?.email || '');
    if (!email) {
      redirectToFrontendOAuth(req, res, {
        platform: 'google',
        error: 'Google account did not provide an email address.',
      });
      return;
    }

    const displayName =
      String(userInfo?.name || '').trim() ||
      String(userInfo?.given_name || '').trim() ||
      email.split('@')[0];
    const photoURL = String(userInfo?.picture || '').trim();
    const referral = normalizeCode(parsedState?.ref || '');

    let record = await getUserByEmail(email);
    if (!record) {
      const uid = randomUUID();
      const referredAffiliate = referral ? getAffiliate(referral) : null;
      let profile = createUserProfile({
        uid,
        email,
        displayName,
        referredByCode: referredAffiliate?.code || '',
        referredByUserId: referredAffiliate?.ownerId || '',
      });
      profile.photoURL = photoURL;
      profile = ensureAffiliateForProfile(profile);
      profile = applyAccessOverrides(profile);

      await putUser({
        uid,
        email,
        passwordHash: '',
        profile,
      });

      if (referredAffiliate?.isActive) {
        setAffiliate({
          ...referredAffiliate,
          totalReferrals: Number(referredAffiliate.totalReferrals || 0) + 1,
        });
        addReferral({
          id: randomUUID(),
          affiliateCode: referredAffiliate.code,
          referrerId: referredAffiliate.ownerId,
          referredUserId: uid,
          createdAt: nowIso(),
        });
      }

      record = await getUserByUid(uid);
    } else {
      const nextProfile = applyAccessOverrides({
        ...record.profile,
        email,
        displayName: record.profile?.displayName || displayName,
        photoURL: record.profile?.photoURL || photoURL,
      });
      await putUser({
        ...record,
        email,
        profile: nextProfile,
      });
      record = await getUserByUid(record.uid);
    }

    const issued = await issueSession(record.uid);
    redirectToFrontendOAuth(req, res, {
      platform: 'google',
      token: issued.token,
      uid: record.uid,
      email: record.email,
      displayName: record.profile.displayName || 'User',
      expiresAt: issued.expiresAt,
    });
  }),
);

app.get(
  '/api/auth/oauth/facebook/callback',
  asyncHandler(async (req, res) => {
    const queryError = String(req.query.error || '').trim();
    if (queryError) {
      const message = queryError === 'access_denied' ? 'Authorization was denied.' : queryError;
      redirectToFrontendOAuth(req, res, { platform: 'facebook', error: message });
      return;
    }

    const code = String(req.query.code || '').trim();
    const state = String(req.query.state || '').trim();
    if (!code || !state) {
      redirectToFrontendOAuth(req, res, {
        platform: 'facebook',
        error: 'Missing authorization code or state.',
      });
      return;
    }

    const parsedState = parseAuthState(state);
    if (!parsedState) {
      redirectToFrontendOAuth(req, res, {
        platform: 'facebook',
        error: 'Invalid or expired sign-in state. Please try again.',
      });
      return;
    }

    const facebookAppId = String(process.env.FACEBOOK_APP_ID || '').trim();
    const facebookAppSecret = String(process.env.FACEBOOK_APP_SECRET || '').trim();
    if (!facebookAppId || !facebookAppSecret) {
      redirectToFrontendOAuth(req, res, {
        platform: 'facebook',
        error: 'Facebook sign-in is not configured.',
      });
      return;
    }

    const redirectUri = `${getOAuthRedirectBaseUrl(req)}/api/auth/oauth/facebook/callback`;
    const tokenRes = await fetch(
      `${FACEBOOK_TOKEN_ENDPOINT}?` +
        new URLSearchParams({
          client_id: facebookAppId,
          client_secret: facebookAppSecret,
          redirect_uri: redirectUri,
          code,
        }),
    );
    const tokenData = await parseJsonResponse(tokenRes);
    if (!tokenRes.ok || !tokenData.access_token) {
      redirectToFrontendOAuth(req, res, {
        platform: 'facebook',
        error: tokenData.error?.message || tokenData.error_description || 'Token exchange failed.',
      });
      return;
    }

    const meRes = await fetch(`${FACEBOOK_BASE_URL}/me?fields=id,name,email,picture.type(large)`, {
      headers: { Authorization: `Bearer ${tokenData.access_token}` },
    });
    const me = await parseJsonResponse(meRes);
    if (!meRes.ok) {
      redirectToFrontendOAuth(req, res, {
        platform: 'facebook',
        error: 'Failed to fetch Facebook profile.',
      });
      return;
    }

    const fbEmail = String(me.email || '').trim();
    const fbId = String(me.id || '').trim();
    const fbName = String(me.name || 'Facebook User').trim();
    const fbPhoto = String(me.picture?.data?.url || '').trim();
    // Use a placeholder email for accounts with no email
    const canonicalEmail = normalizeEmail(fbEmail || `fb_${fbId}@chatscream.facebook`);

    let record = fbEmail ? await getUserByEmail(normalizeEmail(fbEmail)) : null;
    if (!record) {
      // Check for existing FB user by canonical placeholder email
      record = await getUserByEmail(canonicalEmail);
    }

    if (!record) {
      const uid = randomUUID();
      const profile = applyAccessOverrides(
        ensureAffiliateForProfile(
          createUserProfile({
            uid,
            email: canonicalEmail,
            displayName: fbName,
            photoURL: fbPhoto,
            referredByCode: normalizeCode(parsedState.ref || ''),
          }),
        ),
      );
      await putUser({ uid, email: canonicalEmail, profile });
      record = await getUserByUid(uid);
    }

    if (!record) {
      redirectToFrontendOAuth(req, res, {
        platform: 'facebook',
        error: 'Failed to create or load user account.',
      });
      return;
    }

    const payload = await buildSessionPayload(record.uid);
    if (!payload) {
      redirectToFrontendOAuth(req, res, {
        platform: 'facebook',
        error: 'Failed to build session.',
      });
      return;
    }

    redirectToFrontendOAuth(req, res, {
      platform: 'facebook',
      token: payload.session?.token,
      expiresAt: payload.session?.expiresAt,
      uid: payload.session?.user?.uid,
      email: payload.session?.user?.email,
      displayName: payload.session?.user?.displayName,
      photoURL: payload.session?.user?.photoURL,
      referral: normalizeCode(parsedState.ref || '') || undefined,
    });
  }),
);

app.get(
  '/api/auth/oauth/:provider',
  asyncHandler(async (req, res) => {
    const provider = String(req.params.provider || '')
      .trim()
      .toLowerCase();
    if (!['google', 'facebook'].includes(provider)) {
      res.status(400).json({ message: `${provider} sign-in is not available yet.` });
      return;
    }

    const referral = normalizeCode(req.query.ref || '');
    const state = createAuthState({
      ts: Date.now(),
      nonce: randomUUID(),
      ref: referral,
    });
    if (!state) {
      // createAuthState fails exactly when no state-signing secret exists;
      // that is missing configuration, not a server error.
      res.status(503).json({
        message:
          'Sign-in is not configured. Set AUTH_STATE_SECRET (or GOOGLE_CLIENT_SECRET) on the API server.',
      });
      return;
    }

    if (provider === 'facebook') {
      const facebookAppId = String(process.env.FACEBOOK_APP_ID || '').trim();
      if (!facebookAppId) {
        res
          .status(503)
          .json({ message: 'Facebook sign-in is not configured. Set FACEBOOK_APP_ID.' });
        return;
      }
      const redirectUri = `${getOAuthRedirectBaseUrl(req)}/api/auth/oauth/facebook/callback`;
      const authUrl = new URL(FACEBOOK_AUTHORIZATION_ENDPOINT);
      authUrl.searchParams.set('client_id', facebookAppId);
      authUrl.searchParams.set('redirect_uri', redirectUri);
      authUrl.searchParams.set('response_type', 'code');
      authUrl.searchParams.set('scope', FACEBOOK_ACCOUNT_OAUTH_SCOPES.join(','));
      authUrl.searchParams.set('state', state);
      return res.redirect(302, authUrl.toString());
    }

    // Google
    const { clientId, clientSecret } = getGoogleAuthCredentials();
    if (!clientId || !clientSecret) {
      res.status(503).json({
        message: 'Google sign-in is not configured. Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET.',
      });
      return;
    }

    if (!getAuthStateSecret()) {
      res.status(503).json({
        message:
          'Google sign-in state secret is missing. Set AUTH_STATE_SECRET (or GOOGLE_CLIENT_SECRET).',
      });
      return;
    }

    const redirectUri = `${getOAuthRedirectBaseUrl(req)}/api/auth/oauth/google/callback`;
    const authUrl = new URL(GOOGLE_AUTH_ENDPOINT);
    authUrl.searchParams.set('client_id', clientId);
    authUrl.searchParams.set('redirect_uri', redirectUri);
    authUrl.searchParams.set('response_type', 'code');
    authUrl.searchParams.set('scope', 'openid email profile');
    authUrl.searchParams.set('access_type', 'offline');
    authUrl.searchParams.set('prompt', 'select_account');
    authUrl.searchParams.set('state', state);

    res.redirect(302, authUrl.toString());
  }),
);

app.post(
  '/api/access/sync',
  requireAuth,
  asyncHandler(async (req, res) => {
    const record = await getUserByUid(req.auth.record.uid);
    if (!record) {
      res.status(404).json({ message: 'User not found.' });
      return;
    }
    const profile = applyAccessOverrides(record.profile);
    await putUser({ ...record, profile });
    res.json({ success: true, profile });
  }),
);

app.get(
  '/api/users/:uid',
  requireAuth,
  asyncHandler(async (req, res) => {
    const record = await getUserByUid(req.params.uid);
    if (!record) {
      res.status(404).json({ message: 'User not found.' });
      return;
    }
    const isSelfOrAdmin = req.params.uid === req.auth.record.uid || isAdmin(req.auth?.profile);
    res.json({ profile: isSelfOrAdmin ? getOwnProfile(record) : getPublicProfile(record) });
  }),
);

app.patch(
  '/api/users/:uid',
  requireAuth,
  asyncHandler(async (req, res) => {
    const isAdminCaller = isAdmin(req.auth?.profile);
    if (!canEditUserProfile(req.auth?.profile, req.auth?.record?.uid, req.params.uid)) {
      res.status(403).json({ message: 'You can only update your own profile.' });
      return;
    }

    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
      res.status(400).json({ message: 'Request body must be a JSON object.' });
      return;
    }

    const validation = validateUserProfileWrite(isAdminCaller, req.body);
    if (!validation.ok) {
      res.status(validation.status).json({ message: validation.message });
      return;
    }

    const record = await getUserByUid(req.params.uid);
    if (!record) {
      res.status(404).json({ message: 'User not found.' });
      return;
    }
    const profile = deepMerge(record.profile, sanitizeProfileWrite(req.body || {}));
    await putUser({ ...record, profile });
    res.json({ profile: getOwnProfile({ ...record, profile }) });
  }),
);

app.get(
  '/api/user/:uid',
  requireAuth,
  asyncHandler(async (req, res) => {
    const record = await getUserByUid(req.params.uid);
    if (!record) {
      res.status(404).json({ message: 'User not found.' });
      return;
    }
    const isSelfOrAdmin = req.params.uid === req.auth.record.uid || isAdmin(req.auth?.profile);
    res.json({ profile: isSelfOrAdmin ? getOwnProfile(record) : getPublicProfile(record) });
  }),
);

app.put(
  '/api/user/:uid',
  requireAuth,
  asyncHandler(async (req, res) => {
    const isAdminCaller = isAdmin(req.auth?.profile);
    if (!canEditUserProfile(req.auth?.profile, req.auth?.record?.uid, req.params.uid)) {
      res.status(403).json({ message: 'You can only update your own profile.' });
      return;
    }

    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
      res.status(400).json({ message: 'Request body must be a JSON object.' });
      return;
    }

    const validation = validateUserProfileWrite(isAdminCaller, req.body);
    if (!validation.ok) {
      res.status(validation.status).json({ message: validation.message });
      return;
    }

    const record = await getUserByUid(req.params.uid);
    if (!record) {
      res.status(404).json({ message: 'User not found.' });
      return;
    }
    const profile = deepMerge(record.profile, sanitizeProfileWrite(req.body || {}));
    await putUser({ ...record, profile });
    res.json({ profile: getOwnProfile({ ...record, profile }) });
  }),
);

app.get('/api/affiliates/:code', requireAuth, (req, res) => {
  const affiliate = getAffiliate(req.params.code);
  if (!affiliate) {
    res.status(404).json({ message: 'Affiliate not found.' });
    return;
  }
  res.json({ affiliate });
});

app.get('/api/affiliate/:code', requireAuth, (req, res) => {
  const affiliate = getAffiliate(req.params.code);
  if (!affiliate) {
    res.status(404).json({ message: 'Affiliate not found.' });
    return;
  }
  res.json({ affiliate });
});

app.post(
  '/api/affiliates',
  requireAuth,
  asyncHandler(async (req, res) => {
    const userId = String(req.body?.userId || req.auth.profile.uid);
    const record = await getUserByUid(userId);
    if (!record) {
      res.status(404).json({ message: 'User not found.' });
      return;
    }
    const profile = ensureAffiliateForProfile(record.profile);
    await putUser({ ...record, profile });
    res.status(201).json({ code: profile.affiliate.code });
  }),
);

app.post(
  '/api/affiliate/create',
  requireAuth,
  asyncHandler(async (req, res) => {
    const userId = String(req.body?.userId || req.auth.profile.uid);
    const record = await getUserByUid(userId);
    if (!record) {
      res.status(404).json({ message: 'User not found.' });
      return;
    }
    const profile = ensureAffiliateForProfile(record.profile);
    await putUser({ ...record, profile });
    res.status(201).json({ code: profile.affiliate.code });
  }),
);

app.post('/api/affiliates/:code/referrals', requireAuth, (req, res) => {
  const code = normalizeCode(req.params.code);
  const affiliate = getAffiliate(code);
  if (!affiliate) {
    res.status(404).json({ message: 'Affiliate not found.' });
    return;
  }
  const entry = {
    id: randomUUID(),
    affiliateCode: code,
    referrerId: String(req.body?.referrerId || affiliate.ownerId || ''),
    referredUserId: String(req.body?.referredUserId || ''),
    createdAt: nowIso(),
  };
  addReferral(entry);
  setAffiliate({
    ...affiliate,
    totalReferrals: Number(affiliate.totalReferrals || 0) + 1,
  });
  res.status(201).json({ success: true });
});

app.post('/api/referrals', requireAuth, (req, res) => {
  const code = normalizeCode(req.body?.affiliateCode || '');
  const affiliate = getAffiliate(code);
  const entry = {
    id: randomUUID(),
    affiliateCode: code,
    referrerId: String(req.body?.referrerId || affiliate?.ownerId || ''),
    referredUserId: String(req.body?.referredUserId || ''),
    createdAt: nowIso(),
  };
  addReferral(entry);
  if (affiliate) {
    setAffiliate({
      ...affiliate,
      totalReferrals: Number(affiliate.totalReferrals || 0) + 1,
    });
  }
  res.status(201).json({ success: true });
});

app.post(
  '/api/affiliates/ensure',
  requireAuth,
  asyncHandler(async (req, res) => {
    const record = await getUserByUid(req.auth.profile.uid);
    if (!record) {
      res.status(404).json({ message: 'User not found.' });
      return;
    }
    const profile = ensureAffiliateForProfile(record.profile);
    await putUser({ ...record, profile });
    res.json({ code: profile.affiliate.code, affiliateCode: profile.affiliate.code });
  }),
);

app.post(
  '/api/users/me/affiliate',
  requireAuth,
  asyncHandler(async (req, res) => {
    const record = await getUserByUid(req.auth.profile.uid);
    if (!record) {
      res.status(404).json({ message: 'User not found.' });
      return;
    }
    const profile = ensureAffiliateForProfile(record.profile);
    await putUser({ ...record, profile });
    res.json({ code: profile.affiliate.code, affiliateCode: profile.affiliate.code });
  }),
);

app.get('/api/config/oauth', requireAuth, (_req, res) => {
  const oauth = getConfig('oauth') || {};
  res.json({
    ...oauth,
    youtubeClientId:
      oauth.youtubeClientId || String(process.env.YOUTUBE_CLIENT_ID || '').trim() || undefined,
    facebookAppId:
      oauth.facebookAppId || String(process.env.FACEBOOK_APP_ID || '').trim() || undefined,
    facebookGraphApiVersion: FACEBOOK_GRAPH_API_VERSION,
    twitchClientId:
      oauth.twitchClientId || String(process.env.TWITCH_CLIENT_ID || '').trim() || undefined,
    tiktokClientKey:
      oauth.tiktokClientKey || String(process.env.TIKTOK_CLIENT_KEY || '').trim() || undefined,
    redirectUriBase:
      oauth.redirectUriBase ||
      String(process.env.VITE_OAUTH_REDIRECT_URI || '').trim() ||
      undefined,
  });
});

app.get('/api/public/capabilities', (_req, res) => {
  res.json(getBackendCapabilities());
});

// Diagnostic: non-secret OAuth config for debugging redirect_uri_mismatch.
//
// OAuth client IDs are public by design — they are embedded in the frontend
// bundle and in every authorization URL — so reporting them in full is safe,
// and necessary: truncating to 12 characters showed only the shared project
// number, which made two *different* clients look identical here. Client
// secrets are never included; only whether one is configured.
app.get('/api/public/oauth-debug', (req, res) => {
  const oauth = getConfig('oauth') || {};
  const envRedirectUri = String(process.env.VITE_OAUTH_REDIRECT_URI || '').trim();
  const envYtClientId = String(process.env.YOUTUBE_CLIENT_ID || '').trim();
  const { clientId: googleClientId, clientSecret: googleClientSecret } = getGoogleAuthCredentials();
  const effectiveYoutubeClientId = envYtClientId || oauth.youtubeClientId || '';

  res.json({
    storedRedirectUriBase: oauth.redirectUriBase || null,
    envRedirectUri: envRedirectUri || null,
    effectiveRedirectUri: envRedirectUri || oauth.redirectUriBase || null,
    storedYoutubeClientId: oauth.youtubeClientId || null,
    envYoutubeClientId: envYtClientId || null,
    effectiveYoutubeClientId: effectiveYoutubeClientId || null,
    // The account sign-in flow and the YouTube destination flow can resolve to
    // different OAuth clients. When they do, a redirect URI registered on one
    // is not registered on the other, which surfaces as redirect_uri_mismatch.
    accountSignInClientId: googleClientId || null,
    clientIdsMatch: Boolean(
      googleClientId && effectiveYoutubeClientId && googleClientId === effectiveYoutubeClientId,
    ),
    hasGoogleClientSecret: Boolean(googleClientSecret),
    hasYoutubeClientSecret: Boolean(String(process.env.YOUTUBE_CLIENT_SECRET || '').trim()),
    // The exact redirect URI this deployment sends, to paste into the console.
    oauthRedirectUri: `${getOAuthRedirectBaseUrl(req)}/api/auth/oauth/google/callback`,
    facebookGraphApiVersion: FACEBOOK_GRAPH_API_VERSION,
    facebookDestinationRedirectUri: getFrontendOAuthCallbackUrl(req),
  });
});

const getAnamPersonas = () => {
  if (!process.env.ANAM_API_KEY?.trim()) return {};
  return Object.fromEntries(
    [
      ['marcus-cole', process.env.ANAM_MARCUS_COLE_PERSONA_ID],
      ['hank-vance', process.env.ANAM_HANK_VANCE_PERSONA_ID],
    ].filter(([, id]) => id?.trim()),
  );
};

app.get('/api/avatar/anam/config', requireAuth, (_req, res) => {
  res.set('Cache-Control', 'no-store').json({ personas: Object.keys(getAnamPersonas()) });
});

app.post(
  '/api/avatar/anam/session',
  requireAuth,
  rateLimiter(8),
  asyncHandler(async (req, res) => {
    const personas = getAnamPersonas();
    const requested = String(req.body?.personaId || '');
    if (!Object.hasOwn(personas, requested)) {
      throw createHttpError(404, 'This AI anchor is unavailable. Ask your studio admin to configure it.');
    }
    const response = await fetch('https://api.anam.ai/v1/auth/session-token', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${process.env.ANAM_API_KEY.trim()}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ personaId: personas[requested].trim() }),
      signal: AbortSignal.timeout(10_000),
    }).catch(() => {
      throw createHttpError(502, 'Anam did not respond. Try connecting again.');
    });
    const payload = await parseJsonResponse(response);
    if (!response.ok || typeof payload?.sessionToken !== 'string' || !payload.sessionToken) {
      throw createHttpError(502, 'Anam could not create the anchor session. Check the provider settings.');
    }
    res.set('Cache-Control', 'no-store').json({ sessionToken: payload.sessionToken });
  }),
);

app.get('/api/capabilities', requireAuth, (_req, res) => {
  res.json(getBackendCapabilities());
});

app.patch(
  '/api/config/oauth',
  requireAuth,
  requireAdmin,
  auditAdminAction('config.oauth.update'),
  asyncHandler(async (req, res) => {
    await setConfig('oauth', req.body || {}, req.auth.profile.uid);
    res.json({ success: true, oauth: getConfig('oauth') });
  }),
);

app.get('/api/oauth/config/public', requireAuth, (req, res) => {
  const oauth = getConfig('oauth') || {};
  // Env vars take priority over stored admin config so Vercel env updates
  // are immediately effective without requiring an admin portal change.
  const envRedirectUri = String(
    process.env.VITE_OAUTH_REDIRECT_URI || process.env.AUTH_REDIRECT_URL || '',
  ).trim();
  res.json({
    ...oauth,
    youtubeClientId:
      String(process.env.YOUTUBE_CLIENT_ID || '').trim() || oauth.youtubeClientId || undefined,
    facebookAppId:
      String(process.env.FACEBOOK_APP_ID || '').trim() || oauth.facebookAppId || undefined,
    facebookGraphApiVersion: FACEBOOK_GRAPH_API_VERSION,
    twitchClientId:
      String(process.env.TWITCH_CLIENT_ID || '').trim() || oauth.twitchClientId || undefined,
    tiktokClientKey:
      String(process.env.TIKTOK_CLIENT_KEY || '').trim() || oauth.tiktokClientKey || undefined,
    redirectUriBase: envRedirectUri || oauth.redirectUriBase || undefined,
  });
});

app.put(
  '/api/oauth/config/public',
  requireAuth,
  requireAdmin,
  auditAdminAction('oauth.config.update'),
  asyncHandler(async (req, res) => {
    await setConfig('oauth', req.body || {}, req.auth.profile.uid);
    res.json({ success: true, oauth: getConfig('oauth') });
  }),
);

// ── Destination OAuth lifecycle routes (Assembly Bible Phase 4, item 17) ──
// These are the endpoints services/oauthService.ts and
// components/DestinationManager.tsx already call. They authenticate the
// caller and then act ONLY on that caller's own connected accounts: any
// userId in the query or body is ignored, so one user can never read or
// disconnect another user's platforms.

const readDestinationPlatform = (req) => String(req.body?.platform || '').trim().toLowerCase();

const requireDestinationOAuthPlatform = (req) => {
  const platform = readDestinationPlatform(req);
  if (!DESTINATION_OAUTH_PLATFORMS.includes(platform)) {
    throw createHttpError(
      400,
      `Unknown or unsupported OAuth platform: ${platform || '(missing)'}. Expected one of ${DESTINATION_OAUTH_PLATFORMS.join(', ')}.`,
    );
  }
  return platform;
};

app.get(
  '/api/oauth/platforms',
  requireAuth,
  asyncHandler(async (req, res) => {
    const summary = getConnectedPlatformsSummary(
      req.auth.record.profile?.connectedPlatforms || {},
    );
    res.json({
      platforms: {
        youtube: summary.youtube || null,
        facebook: summary.facebook || null,
        twitch: summary.twitch || null,
        tiktok: summary.tiktok || null,
      },
    });
  }),
);

app.post(
  '/api/oauth/exchange',
  requireAuth,
  asyncHandler(async (req, res) => {
    const platform = requireDestinationOAuthPlatform(req);
    const code = String(req.body?.code || '').trim();
    const redirectUri = String(req.body?.redirectUri || '').trim();
    const account = await exchangeDestinationCode({ platform, code, redirectUri });
    await setConnectedPlatform(req.auth.record.uid, platform, account);
    const summary = getConnectedPlatformsSummary({ [platform]: account })[platform];
    res.json({ success: true, platform, account: summary });
  }),
);

app.post(
  '/api/oauth/refresh',
  requireAuth,
  asyncHandler(async (req, res) => {
    const platform = requireDestinationOAuthPlatform(req);
    const { account } = await getConnectedPlatformAccount(req.auth.record.uid, platform);
    const refreshed = await refreshDestinationToken(req.auth.record.uid, platform, account);
    const summary = getConnectedPlatformsSummary({ [platform]: refreshed })[platform];
    res.json({ success: true, platform, account: summary });
  }),
);

/** Fetch a Twitch stream key for the caller's connected account, refreshing
 *  the access token first when it is expired or rejected. Returns
 *  `{ streamKey, serverUrl }`. Shared by GET /api/destinations/twitch
 *  /stream-key and POST /api/oauth/stream-key so both paths stay identical. */
const fetchTwitchStreamKey = async (uid) => {
  let { account } = await getConnectedPlatformAccount(uid, 'twitch');
  if (!account?.accessToken) {
    throw createHttpError(400, 'Twitch account is not connected. Connect Twitch first.');
  }
  const { clientId } = getTwitchOAuthCredentials();
  if (!clientId) {
    throw createHttpError(
      500,
      'Twitch OAuth is not configured on this server. Add TWITCH_CLIENT_ID and TWITCH_CLIENT_SECRET.',
    );
  }
  if (!account?.accountId) {
    throw createHttpError(
      400,
      'Twitch account has no channel id stored. Reconnect your Twitch account.',
    );
  }
  if (isExpiredOrNearExpiry(account.expiresAt)) {
    account = await refreshDestinationToken(uid, 'twitch', account);
  }
  const requestKey = async (accessToken) =>
    fetch(
      `https://api.twitch.tv/helix/streams/key?broadcaster_id=${encodeURIComponent(account.accountId)}`,
      {
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Client-Id': clientId,
        },
      },
    );
  let keyRes = await requestKey(account.accessToken);
  if (keyRes.status === 401 && account?.refreshToken) {
    account = await refreshDestinationToken(uid, 'twitch', account);
    keyRes = await requestKey(account.accessToken);
  }
  const keyPayload = await parseJsonResponse(keyRes);
  if (!keyRes.ok) {
    const message = keyPayload?.message || 'Failed to fetch the Twitch stream key.';
    const status = keyRes.status === 401 || keyRes.status === 403 ? 401 : 502;
    throw createHttpError(
      status,
      status === 401
        ? 'Twitch token expired or rejected. Reconnect your Twitch account.'
        : message,
    );
  }
  const streamKey = String(keyPayload?.data?.[0]?.stream_key || '').trim();
  if (!streamKey) {
    throw createHttpError(
      502,
      'Twitch did not return a stream key. Confirm the channel:read:stream_key scope was granted and try again.',
    );
  }
  return { streamKey, serverUrl: 'rtmp://live.twitch.tv/app/' };
};

app.post(
  '/api/oauth/stream-key',
  requireAuth,
  asyncHandler(async (req, res) => {
    const platform = requireDestinationOAuthPlatform(req);
    if (platform === 'twitch') {
      res.json(await fetchTwitchStreamKey(req.auth.record.uid));
      return;
    }
    if (platform !== 'youtube') {
      const pointer =
        platform === 'facebook'
          ? 'Facebook stream keys come from POST /api/destinations/facebook/create-live for a selected Page.'
          : 'TikTok stream keys are pasted manually from TikTok LIVE Center.';
      throw createHttpError(
        501,
        `Stream-key fetch is not implemented for ${platform} on this endpoint. ${pointer}`,
      );
    }
    const { streamKey, ingestUrl } = await executeWithYouTubeAccessToken(
      req.auth.record.uid,
      async (accessToken) => {
        const streams = await listYouTubeStreams(accessToken);
        const reusable = streams.find((stream) => {
          const info = parseYouTubeIngestionInfo(stream);
          return info.streamKey && info.ingestUrl;
        });
        if (reusable) return parseYouTubeIngestionInfo(reusable);
        const created = await createYouTubeStream(accessToken);
        return parseYouTubeIngestionInfo(created);
      },
    );
    if (!streamKey || !ingestUrl) {
      throw createHttpError(
        502,
        'YouTube did not return a stream key. Create or verify a reusable stream in YouTube Studio and try again.',
      );
    }
    res.json({ streamKey, ingestUrl });
  }),
);

app.post(
  '/api/oauth/channels',
  requireAuth,
  asyncHandler(async (req, res) => {
    const platform = requireDestinationOAuthPlatform(req);
    if (platform !== 'youtube') {
      throw createHttpError(
        501,
        `Channel listing is not implemented for ${platform} on this endpoint.`,
      );
    }
    const channels = await executeWithYouTubeAccessToken(req.auth.record.uid, (accessToken) =>
      listYouTubeChannels(accessToken),
    );
    res.json({ channels });
  }),
);

app.post(
  '/api/oauth/disconnect',
  requireAuth,
  asyncHandler(async (req, res) => {
    const platform = requireDestinationOAuthPlatform(req);
    await removeConnectedPlatform(req.auth.record.uid, platform);
    res.json({ success: true, platform });
  }),
);

app.post(
  '/api/oauth/revoke',
  requireAuth,
  asyncHandler(async (req, res) => {
    const platform = requireDestinationOAuthPlatform(req);
    const { account } = await getConnectedPlatformAccount(req.auth.record.uid, platform).catch(
      () => ({ account: null }),
    );
    if (account) await revokeDestinationToken(platform, account);
    await removeConnectedPlatform(req.auth.record.uid, platform);
    res.json({ success: true, platform });
  }),
);

// ── Destination management routes (Assembly Bible Phase 4, item 17) ──────

app.get(
  '/api/destinations/facebook/pages',
  requireAuth,
  asyncHandler(async (req, res) => {
    const { account } = await getConnectedPlatformAccount(req.auth.record.uid, 'facebook');
    if (!account?.accessToken) {
      throw createHttpError(400, 'Facebook account is not connected. Connect Facebook first.');
    }
    const pagesRes = await fetch(
      `${FACEBOOK_BASE_URL}/me/accounts?fields=id,name,fan_count,picture.type(small)&limit=100`,
      { headers: { Authorization: `Bearer ${account.accessToken}` } },
    );
    const pagesPayload = await parseJsonResponse(pagesRes);
    if (!pagesRes.ok) {
      const message =
        pagesPayload?.error?.message || 'Failed to list Facebook Pages.';
      const status = pagesRes.status === 401 || pagesRes.status === 403 ? 401 : 502;
      throw createHttpError(
        status,
        status === 401
          ? 'Facebook token expired or rejected. Reconnect your Facebook account.'
          : message,
      );
    }
    const pages = (Array.isArray(pagesPayload?.data) ? pagesPayload.data : []).map((page) => ({
      id: String(page?.id || '').trim(),
      name: String(page?.name || '').trim(),
      fanCount: Number(page?.fan_count || 0),
      pictureUrl: String(page?.picture?.data?.url || '').trim() || null,
    }));
    res.json({ pages });
  }),
);

app.post(
  '/api/destinations/facebook/create-live',
  requireAuth,
  asyncHandler(async (req, res) => {
    const pageId = String(req.body?.pageId || '').trim();
    if (!/^\d+$/.test(pageId)) {
      res.status(400).json({ message: 'Select a managed Facebook Page to go live.' });
      return;
    }
    const { account } = await getConnectedPlatformAccount(req.auth.record.uid, 'facebook');
    if (!account?.accessToken) {
      throw createHttpError(400, 'Facebook account is not connected. Connect Facebook first.');
    }
    // A Page access token (not the user token) creates the LiveVideo.
    const pageTokenRes = await fetch(`${FACEBOOK_BASE_URL}/${pageId}?fields=access_token`, {
      headers: { Authorization: `Bearer ${account.accessToken}` },
    });
    const pageTokenPayload = await parseJsonResponse(pageTokenRes);
    const pageAccessToken = String(pageTokenPayload?.access_token || '').trim();
    if (!pageTokenRes.ok || !pageAccessToken) {
      const message =
        pageTokenPayload?.error?.message ||
        'Could not read the selected Page. Confirm it is a Page you manage.';
      const status = pageTokenRes.status === 401 || pageTokenRes.status === 403 ? 401 : 502;
      throw createHttpError(
        status,
        status === 401
          ? 'Facebook token expired or rejected. Reconnect your Facebook account.'
          : message,
      );
    }
    const title = String(req.body?.title || '').trim() || `ChatScream Stream ${new Date().toISOString()}`;
    const liveRes = await fetch(`${FACEBOOK_BASE_URL}/${pageId}/live_videos`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${pageAccessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ title, status: 'LIVE_NOW', stop_on_delete_stream: true }),
    });
    const livePayload = await parseJsonResponse(liveRes);
    if (!liveRes.ok || !livePayload?.id) {
      const message =
        livePayload?.error?.message ||
        'Facebook did not create the live video. Confirm the Page is eligible for Facebook Live.';
      const status = liveRes.status === 401 || liveRes.status === 403 ? 401 : 502;
      throw createHttpError(
        status,
        status === 401
          ? 'Facebook token expired or rejected. Reconnect your Facebook account.'
          : message,
      );
    }
    const streamUrl = String(
      livePayload?.secure_stream_url || livePayload?.stream_url || '',
    ).trim();
    const parts = streamUrl.match(/^(rtmps?:\/\/[^/]+\/[^/]+)\/(.+)$/);
    const serverUrl = String(livePayload?.server_url || parts?.[1] || '').trim();
    const streamKey = String(parts?.[2] || '').trim();
    if (!serverUrl || !streamKey) {
      throw createHttpError(
        502,
        'Facebook did not return a usable RTMPS destination. Ensure the account is eligible for Facebook Live and try again.',
      );
    }
    res.json({
      liveVideoId: String(livePayload.id),
      streamUrl,
      serverUrl,
      streamKey,
    });
  }),
);

app.get(
  '/api/destinations/twitch/stream-key',
  requireAuth,
  asyncHandler(async (req, res) => {
    res.json(await fetchTwitchStreamKey(req.auth.record.uid));
  }),
);

app.post(
  '/api/destinations/youtube/prepare-broadcast',
  requireAuth,
  asyncHandler(async (req, res) => {
    const title = String(req.body?.title || '').trim();
    const channelId = String(req.body?.channelId || '').trim();
    const privacyStatus = ['private', 'unlisted', 'public'].includes(req.body?.privacyStatus)
      ? req.body.privacyStatus : 'unlisted';
    const result = await executeWithYouTubeAccessToken(req.auth.record.uid, async (accessToken) => {
      if (channelId && !(await listYouTubeChannels(accessToken)).some((channel) => channel.id === channelId)) {
        throw createHttpError(400, 'Reconnect YouTube and select the channel you want to stream to.');
      }
      const streams = await listYouTubeStreams(accessToken);
      let stream = streams.find((candidate) => {
        const info = parseYouTubeIngestionInfo(candidate);
        return info.streamKey && info.ingestUrl &&
          candidate?.snippet?.title?.startsWith('ChatScream Stream ') &&
          (!channelId || candidate.snippet.channelId === channelId);
      });
      if (!stream) stream = await createYouTubeStream(accessToken);
      const streamId = String(stream?.id || '').trim();
      const ingest = parseYouTubeIngestionInfo(stream);
      if (!streamId || !ingest.streamKey || !ingest.ingestUrl) {
        throw createHttpError(502, 'YouTube did not return a live stream to bind the broadcast to.');
      }
      if (channelId && stream.snippet?.channelId !== channelId) {
        throw createHttpError(400, 'Reconnect YouTube as the channel you want to stream to.');
      }
      // Reuse an upcoming broadcast already bound to this stream.
      const listed = await youtubeApiRequest({
        accessToken,
        pathName: 'liveBroadcasts',
        query: {
          part: 'id,snippet,status,contentDetails',
          broadcastStatus: 'upcoming',
          maxResults: '10',
        },
      });
      const existing = (Array.isArray(listed?.items) ? listed.items : []).find(
        (broadcast) => String(broadcast?.contentDetails?.boundStreamId || '') === streamId &&
          broadcast?.status?.privacyStatus === privacyStatus &&
          broadcast?.contentDetails?.enableAutoStart &&
          broadcast?.snippet?.title?.startsWith('ChatScream Stream '),
      );
      if (existing) {
        return {
          broadcastId: String(existing.id),
          streamId,
          status: String(existing?.status?.lifeCycleStatus || 'ready'),
          reused: true,
          ...ingest,
        };
      }
      const created = await youtubeApiRequest({
        accessToken,
        pathName: 'liveBroadcasts',
        method: 'POST',
        query: { part: 'id,snippet,status,contentDetails' },
        body: {
          snippet: {
            title: title || `ChatScream Stream ${new Date().toISOString()}`,
            scheduledStartTime: new Date().toISOString(),
          },
          status: { privacyStatus },
          contentDetails: { enableAutoStart: true, enableAutoStop: true },
        },
      });
      const broadcastId = String(created?.id || '').trim();
      if (!broadcastId) {
        throw createHttpError(502, 'YouTube did not create a live broadcast.');
      }
      await youtubeApiRequest({
        accessToken,
        pathName: 'liveBroadcasts/bind',
        method: 'POST',
        query: { part: 'id,contentDetails', id: broadcastId, streamId },
      });
      return { broadcastId, streamId, status: 'ready', reused: false, ...ingest };
    });
    res.json(result);
  }),
);

app.post(
  '/api/destinations/preflight',
  requireAuth,
  asyncHandler(async (req, res) => {
    const destinations = Array.isArray(req.body?.destinations) ? req.body.destinations : [];
    if (destinations.length === 0) {
      throw createHttpError(400, 'No destinations to preflight.');
    }
    if (destinations.length > 20) {
      throw createHttpError(400, 'Too many destinations to preflight at once.');
    }
    const results = await preflightDestinations(destinations);
    res.json({ results, ready: results.every((result) => result.ready) });
  }),
);

app.get('/api/config/access', requireAuth, requireAdmin, (_req, res) => {
  res.json(getConfig('access'));
});

app.put(
  '/api/config/access',
  requireAuth,
  requireAdmin,
  auditAdminAction('config.access.update'),
  asyncHandler(async (req, res) => {
    const admins = Array.isArray(req.body?.admins)
      ? req.body.admins.map(normalizeEmail).filter(Boolean)
      : [];
    const betaTesters = Array.isArray(req.body?.betaTesters)
      ? req.body.betaTesters.map(normalizeEmail).filter(Boolean)
      : [];
    const adminUids = Array.isArray(req.body?.adminUids)
      ? req.body.adminUids.map((value) => String(value || '').trim()).filter(Boolean)
      : [];
    const betaTesterUids = Array.isArray(req.body?.betaTesterUids)
      ? req.body.betaTesterUids.map((value) => String(value || '').trim()).filter(Boolean)
      : [];
    await setConfig(
      'access',
      {
        admins: [...new Set(admins)],
        betaTesters: [...new Set(betaTesters)],
        adminUids: [...new Set(adminUids)],
        betaTesterUids: [...new Set(betaTesterUids)],
      },
      req.auth.profile.uid,
    );
    res.json({ success: true, access: getConfig('access') });
  }),
);

app.get('/api/access/list', requireAuth, requireAdmin, (_req, res) => {
  res.json(getConfig('access'));
});

app.post(
  '/api/access/list',
  requireAuth,
  requireAdmin,
  auditAdminAction('config.access.update'),
  asyncHandler(async (req, res) => {
    const admins = Array.isArray(req.body?.admins)
      ? req.body.admins.map(normalizeEmail).filter(Boolean)
      : [];
    const betaTesters = Array.isArray(req.body?.betaTesters)
      ? req.body.betaTesters.map(normalizeEmail).filter(Boolean)
      : [];
    const adminUids = Array.isArray(req.body?.adminUids)
      ? req.body.adminUids.map((value) => String(value || '').trim()).filter(Boolean)
      : [];
    const betaTesterUids = Array.isArray(req.body?.betaTesterUids)
      ? req.body.betaTesterUids.map((value) => String(value || '').trim()).filter(Boolean)
      : [];
    await setConfig(
      'access',
      {
        admins: [...new Set(admins)],
        betaTesters: [...new Set(betaTesters)],
        adminUids: [...new Set(adminUids)],
        betaTesterUids: [...new Set(betaTesterUids)],
      },
      req.auth.profile.uid,
    );
    res.json({ success: true, access: getConfig('access') });
  }),
);

app.get(
  '/api/admin/users',
  requireAuth,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const email = normalizeEmail(req.query.email || '');
    if (!email) {
      res.json({ users: [] });
      return;
    }
    const users = (await listUsers())
      .filter((record) => normalizeEmail(record.email) === email)
      .map((record) => getPublicProfile(record));
    res.json({ users });
  }),
);

app.get(
  '/api/users/search',
  requireAuth,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const email = normalizeEmail(req.query.email || '');
    if (!email) {
      res.json({ users: [] });
      return;
    }
    const users = (await listUsers())
      .filter((record) => normalizeEmail(record.email) === email)
      .map((record) => getPublicProfile(record));
    res.json({ users });
  }),
);

app.patch(
  '/api/admin/users/:uid/access',
  requireAuth,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const record = await getUserByUid(req.params.uid);
    if (!record) {
      res.status(404).json({ message: 'User not found.' });
      return;
    }
    const patch = req.body || {};
    const profile = {
      ...record.profile,
      role: patch.role || record.profile.role,
      betaTester:
        typeof patch.betaTester === 'boolean' ? patch.betaTester : record.profile.betaTester,
      subscription: {
        ...record.profile.subscription,
        plan: patch.plan || record.profile.subscription.plan,
        status: patch.status || record.profile.subscription.status,
        betaOverride: true,
      },
    };
    await putUser({ ...record, profile });
    res.json({ success: true, profile: getPublicProfile({ ...record, profile }) });
  }),
);

app.post(
  '/api/admin/users/:uid/admin',
  requireAuth,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const targetUid = String(req.params.uid || '').trim();
    if (!targetUid) {
      res.status(400).json({ message: 'User id is required.' });
      return;
    }

    const record = await getUserByUid(targetUid);
    if (!record) {
      res.status(404).json({ message: 'User not found.' });
      return;
    }

    const makeAdmin = req.body?.isAdmin === true;
    const profile = {
      ...record.profile,
      role: makeAdmin ? 'admin' : 'user',
      betaTester: makeAdmin ? true : Boolean(record.profile?.betaTester),
      subscription: {
        ...record.profile.subscription,
        plan: makeAdmin ? 'business' : record.profile.subscription?.plan || 'free',
        status: makeAdmin ? 'active' : record.profile.subscription?.status || 'active',
        betaOverride: makeAdmin ? true : record.profile.subscription?.betaOverride,
      },
    };

    await putUser({ ...record, profile });

    const currentAccessConfig = getConfig('access') || {};
    const nextAdminUids = new Set(
      Array.isArray(currentAccessConfig.adminUids) ? currentAccessConfig.adminUids : [],
    );
    if (makeAdmin) {
      nextAdminUids.add(targetUid);
    } else {
      nextAdminUids.delete(targetUid);
    }

    await setConfig(
      'access',
      {
        ...(currentAccessConfig || {}),
        adminUids: Array.from(nextAdminUids),
      },
      req.auth.profile.uid,
    );

    res.json({ success: true, profile: getPublicProfile({ ...record, profile }) });
  }),
);

app.post(
  '/api/access/users/:uid',
  requireAuth,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const record = await getUserByUid(req.params.uid);
    if (!record) {
      res.status(404).json({ message: 'User not found.' });
      return;
    }
    const patch = req.body || {};
    const profile = {
      ...record.profile,
      role: patch.role || record.profile.role,
      betaTester:
        typeof patch.betaTester === 'boolean' ? patch.betaTester : record.profile.betaTester,
      subscription: {
        ...record.profile.subscription,
        plan: patch.plan || record.profile.subscription.plan,
        status: patch.status || record.profile.subscription.status,
        betaOverride: true,
      },
    };
    await putUser({ ...record, profile });
    res.json({ success: true, profile: getPublicProfile({ ...record, profile }) });
  }),
);

/**
 * Unified live chat config (Assembly Bible Item 19).
 *
 * The studio's chat aggregator needs per-platform credentials to read live
 * chat and to reply from inside ChatScream. Tokens never leave the server
 * except to the authenticated owner over this endpoint, and only for the
 * platforms whose destination is actually connected:
 *
 * - YouTube: the stored destination OAuth token is refreshed server-side
 *   and the active live broadcast's liveChatId is resolved here, so the
 *   client never has to guess which broadcast is live.
 * - Twitch / Facebook: honoured when a connected account with an access
 *   token is stored; otherwise reported as not connected with a reason.
 *   (No destination OAuth flow in this tree persists Twitch/Facebook chat
 *   tokens yet, so those honestly report unavailable until one does.)
 * - Facebook also needs the live video id, which the client passes from
 *   the enabled Facebook destination (`?facebookLiveVideoId=`).
 *
 * Response shape matches what App.tsx already consumes:
 *   { config: { youtube?: { accessToken, liveChatId },
 *               twitch?: { accessToken, channel, username },
 *               facebook?: { accessToken, liveVideoId, graphApiVersion } },
 *     platforms: { youtube: { connected, reason? }, twitch: {...}, facebook: {...} } }
 */
const resolveYouTubeChatConfig = async (uid) => {
  try {
    let activeAccessToken = '';
    const liveChatId = await executeWithYouTubeAccessToken(uid, async (accessToken) => {
      activeAccessToken = accessToken;
      const payload = await youtubeApiRequest({
        accessToken,
        pathName: 'liveBroadcasts',
        query: {
          part: 'snippet',
          broadcastStatus: 'active',
          mine: 'true',
          maxResults: '5',
        },
      });
      const items = Array.isArray(payload?.items) ? payload.items : [];
      return String(items[0]?.snippet?.liveChatId || '').trim();
    });

    if (!liveChatId) {
      return {
        connected: false,
        reason: 'YouTube is connected but there is no active live broadcast.',
      };
    }

    return {
      connected: true,
      config: { accessToken: activeAccessToken, liveChatId },
    };
  } catch (error) {
    const status = getHttpErrorStatus(error, 500);
    if (status === 400) {
      return {
        connected: false,
        reason: 'YouTube account is not connected. Connect it as a destination to read live chat.',
      };
    }
    return {
      connected: false,
      reason:
        status === 401
          ? 'YouTube authorization expired. Reconnect your YouTube account.'
          : `YouTube live chat is unavailable (${error.message || 'request failed'}).`,
    };
  }
};

const resolveStoredPlatformChatConfig = (record, platform, fields) => {
  const account = record?.profile?.connectedPlatforms?.[platform] || null;
  const accessToken = String(account?.accessToken || '').trim();
  if (!account || !accessToken) {
    return {
      connected: false,
      reason: `${platform === 'twitch' ? 'Twitch' : 'Facebook'} account is not connected. Connect it as a destination to read live chat.`,
    };
  }
  const config = { accessToken };
  for (const field of fields) {
    const value = String(account?.[field] || '').trim();
    if (value) config[field] = value;
  }
  return { connected: true, config };
};

app.get(
  '/api/streaming/chat-config',
  requireAuth,
  asyncHandler(async (req, res) => {
    const uid = req.auth.record.uid;
    const record = await getUserByUid(uid);
    if (!record) {
      res.status(404).json({ message: 'User not found.' });
      return;
    }

    const config = {};
    const platforms = {};

    const youtube = await resolveYouTubeChatConfig(uid);
    platforms.youtube = { connected: youtube.connected, reason: youtube.reason };
    if (youtube.config) config.youtube = youtube.config;

    const twitch = resolveStoredPlatformChatConfig(record, 'twitch', ['channel', 'username']);
    platforms.twitch = { connected: twitch.connected, reason: twitch.reason };
    if (twitch.config?.channel) {
      config.twitch = {
        accessToken: twitch.config.accessToken,
        channel: twitch.config.channel,
        username: twitch.config.username || twitch.config.channel,
      };
    } else if (twitch.connected) {
      platforms.twitch = {
        connected: false,
        reason: 'Twitch is connected but has no channel configured for chat.',
      };
    }

    const facebook = resolveStoredPlatformChatConfig(record, 'facebook', ['graphApiVersion']);
    const facebookLiveVideoId = String(req.query.facebookLiveVideoId || '').trim();
    platforms.facebook = { connected: facebook.connected, reason: facebook.reason };
    if (facebook.config && facebookLiveVideoId) {
      config.facebook = {
        accessToken: facebook.config.accessToken,
        liveVideoId: facebookLiveVideoId,
        graphApiVersion: facebook.config.graphApiVersion,
      };
    } else if (facebook.connected && !facebookLiveVideoId) {
      platforms.facebook = {
        connected: false,
        reason: 'Facebook is connected but no live video id was provided for this stream.',
      };
    }

    res.json({ config, platforms });
  }),
);

app.get('/api/chat/messages', requireAuth, (req, res) => {
  const streamId = String(req.query.streamId || '');
  const limit = Number(req.query.limit || 100);
  if (!streamId) {
    res.json({ messages: [] });
    return;
  }
  const messages = listChatMessages(streamId, limit);
  res.json({ messages });
});

app.post('/api/chat/messages', requireAuth, (req, res) => {
  const streamId = String(req.body?.streamId || '').trim();
  const userId = String(req.body?.userId || req.auth.profile.uid).trim();
  const displayName = String(
    req.body?.displayName || req.auth.profile.displayName || 'Viewer',
  ).trim();
  const content = String(req.body?.content || '')
    .trim()
    .slice(0, 500);
  if (!streamId || !content) {
    res.status(400).json({ message: 'streamId and content are required.' });
    return;
  }
  const message = {
    id: randomUUID(),
    streamId,
    userId,
    displayName,
    content,
    createdAt: nowIso(),
    isModerated: false,
  };
  addChatMessage(message);
  res.status(201).json({ id: message.id, message });
});

const cloudLimitForPlan = (plan) => PLAN_HOURS[plan] ?? 0;

app.get('/api/cloud-streaming/status', requireAuth, (req, res) => {
  const userId = String(req.query.userId || req.auth.profile.uid);
  const plan = String(req.query.plan || req.auth.profile.subscription?.plan || 'free');
  const usage = getCloudUsage(userId);
  const total = cloudLimitForPlan(plan);
  const hoursUsed = Number(usage.cloudHoursUsed || 0);
  const hoursRemaining = Math.max(0, total - hoursUsed);
  const percentUsed = total > 0 ? Math.min(100, (hoursUsed / total) * 100) : 100;
  const canStream = total > 0 && hoursRemaining > 0;
  const message =
    total === 0
      ? 'Cloud streaming is not available on the Free plan.'
      : canStream
        ? `${hoursRemaining.toFixed(1)} cloud hours remaining`
        : `You've used all ${total} cloud streaming hours this month.`;
  const activeSession = usage.activeCloudSession || null;
  const activeEstimate = activeSession
    ? estimateAwsCloudCost({
        destinationCount: activeSession.destinationCount || 1,
        quality: activeSession.quality || '1080p',
        bitrateKbps:
          activeSession.bitrateKbps ||
          AWS_COST_MODEL.bitrateKbpsByQuality[normalizeQuality(activeSession.quality)],
        instanceProfile: activeSession.instanceProfile || 'c7g.large',
        storageGb: activeSession.storageGb || 0,
      })
    : null;
  const defaultEstimate = estimateAwsCloudCost({
    destinationCount: 1,
    quality: '1080p',
    bitrateKbps: AWS_COST_MODEL.bitrateKbpsByQuality['1080p'],
    instanceProfile: 'c7g.large',
    storageGb: 0,
  });

  res.json({
    canStream,
    hoursUsed,
    hoursRemaining,
    hoursTotal: total,
    percentUsed,
    message,
    resetDate: usage.cloudHoursResetAt || nowIso(),
    activeSession,
    activeEstimate,
    defaultEstimate,
  });
});


// ── Serve the built Vite frontend (fullstack single-server deploy) ────────
// The fullstack Docker target copies the Vite build into ./dist. Without
// this the Express app has no route for / and answers 404 (the stale Dec 3
// image had no dist at all; a fullstack image would have dist but nothing
// serving it). Only non-API, non-WebSocket GETs without a file extension
// fall through to index.html (SPA client-side routing). API/WebSocket paths
// keep falling through to Express's default 404.
const distDir = path.resolve(process.cwd(), 'dist');
if (fs.existsSync(distDir)) {
  app.use(express.static(distDir));
  app.use((req, res, next) => {
    if (req.method !== 'GET') return next();
    if (req.path.startsWith('/api/') || req.path.startsWith('/ws')) return next();
    if (/\.[a-zA-Z0-9]+$/.test(req.path)) return next();
    res.sendFile(path.join(distDir, 'index.html'));
  });
}

// JSON error responses for every route (Assembly Bible Phase 4, item 17).
// Without this, Express's default handler answers thrown errors — including
// every createHttpError from the destination lifecycle — with an HTML error
// page, and clients that read `error.message` from JSON get nothing useful.
// Item 26: the Sentry error middleware runs first so the error is captured
// (when SENTRY_DSN is set) and then still answered as JSON here.
app.use(sentryErrorMiddleware);
app.use((err, _req, res, _next) => {
  const status = getHttpErrorStatus(err, 500);
  console.error(`[api] ${status} ${err?.message || err}`);
  res.status(status).json({ message: err?.message || 'Internal server error.' });
});

export default app;
