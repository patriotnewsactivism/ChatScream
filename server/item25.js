/**
 * ChatScream item-25 routes (Assembly Bible Phase 7, item 25):
 * account / sessions / MFA / subscription management / team access /
 * support / privacy / admin costs.
 *
 * Mounted at /api by server/app.js (lazy import, same pattern as the
 * billing router). Every route requires auth; admin routes additionally
 * require the global admin role. Team routes are workspace-owner-only:
 * every user owns their own workspace, and only the owner manages it.
 *
 * Honest limits (see also DEPLOY.md):
 * - MFA is setup/verify/disable only. The login endpoint does NOT yet
 *   challenge for a TOTP code, so enabling MFA records the intent and
 *   exposes it on the profile but does not gate sign-in. Wiring the
 *   challenge into /api/auth/login is still owed.
 * - Team invites only work for people who already have an account (the
 *   invite sets their team role immediately). There is no invite-email
 *   provider; inviting an unknown email returns 404 with that explanation.
 * - Sessions live 1h and carry no device metadata, so the session list
 *   shows a token preview + expiry, not a device name.
 */
import express from 'express';
import bcrypt from 'bcryptjs';
import { createHash } from 'node:crypto';
import { getStripeClient as getStripe } from './screamRevenue.js';
import {
  cloudHoursForPlan,
  destinationsForPlan,
  getDurableCloudUsage,
} from './commercial/cloudUsage.js';
import { maxDestinationsForPlan } from './services/planLimits.js';
import { generateTotpSecret, totpAuthUrl, verifyTotpCode } from './services/totp.js';
import { retentionDaysForPlan } from './services/recordingPolicy.js';

const nowIso = () => new Date().toISOString();
const normalizeEmail = (value = '') => String(value || '').trim().toLowerCase();
const cleanText = (value, maxLength) =>
  String(value || '')
    .trim()
    .slice(0, maxLength);

const TEAM_ROLES = ['owner', 'producer', 'director', 'guest'];
const normalizeRole = (value) => {
  const key = String(value || '').trim().toLowerCase();
  return TEAM_ROLES.includes(key) ? key : 'guest';
};

/** Stable, non-reversible id for a session (sha256 of the token, truncated). */
const sessionIdFor = (token) =>
  createHash('sha256').update(String(token || '')).digest('hex').slice(0, 16);

const sessionPreview = (token) =>
  `${String(token || '').slice(0, 8)}…${String(token || '').slice(-4)}`;

/** bcrypt or legacy sha256 password check (mirrors server/app.js verifyPassword). */
const verifyPassword = async (value, record) => {
  const hash = String(record?.passwordHash || '');
  if (!hash || !value) return false;
  if (/^\$2[aby]\$/i.test(hash)) return bcrypt.compare(value, hash);
  if (/^[a-f0-9]{64}$/i.test(hash)) {
    return createHash('sha256').update(value).digest('hex') === hash.toLowerCase();
  }
  return false;
};

/** Tiny in-memory attempt limiter for the sensitive routes (per uid). */
const createAttemptLimiter = (windowMs, max) => {
  const buckets = new Map();
  return (key) => {
    const now = Date.now();
    const entry = buckets.get(key);
    if (!entry || now - entry.start >= windowMs) {
      buckets.set(key, { start: now, count: 1 });
      return true;
    }
    entry.count += 1;
    return entry.count <= max;
  };
};


/** Usage is reporting, not auth: a metering-store failure must not 500
 *  the account pages. Returns null when usage cannot be read. */
const safeCloudUsage = async (uid) => {
  try {
    return await safeCloudUsage(uid);
  } catch {
    return null;
  }
};

export const createItem25Router = (deps) => {
  const {
    getUserByUid,
    getUserByEmail,
    putUser,
    listUsers,
    deleteUser,
    listSessionsByUid,
    removeSessionsByUidExcept,
    addSupportRequest,
    listSupportRequests,
    getOwnProfile,
    getPublicProfile,
    listSchedules,
    removeSession,
    requireAuth,
    requireAdmin,
    audit,
  } = deps;

  const router = express.Router();
  const mfaAttempts = createAttemptLimiter(60 * 1000, 10);
  const deleteAttempts = createAttemptLimiter(60 * 1000, 5);
  const supportAttempts = createAttemptLimiter(60 * 1000, 5);

  const asyncHandler = (handler) => (req, res, next) =>
    Promise.resolve(handler(req, res, next)).catch(next);

  const publicSession = (session, currentToken) => ({
    id: sessionIdFor(session.token),
    tokenPreview: sessionPreview(session.token),
    expiresAt: session.expiresAt,
    createdAt: new Date(new Date(session.expiresAt).getTime() - 60 * 60 * 1000).toISOString(),
    current: session.token === currentToken,
  });

  // ── Sessions ───────────────────────────────────────────────────────────────
  router.get(
    '/account/sessions',
    requireAuth,
    asyncHandler(async (req, res) => {
      const sessions = await listSessionsByUid(req.auth.record.uid);
      res.json({
        sessions: sessions
          .filter((s) => s?.token)
          .map((s) => publicSession(s, req.auth.token))
          .sort((a, b) => new Date(b.expiresAt).getTime() - new Date(a.expiresAt).getTime()),
      });
    }),
  );

  router.delete(
    '/account/sessions/:id',
    requireAuth,
    asyncHandler(async (req, res) => {
      const sessions = await listSessionsByUid(req.auth.record.uid);
      const target = sessions.find((s) => s?.token && sessionIdFor(s.token) === req.params.id);
      if (!target) {
        res.status(404).json({ message: 'Session not found.' });
        return;
      }
      if (target.token === req.auth.token) {
        res.status(409).json({
          message: 'Use sign out to end the current session, or revoke all other sessions.',
        });
        return;
      }
      await removeSession(target.token);
      audit('item25.session.revoke', { uid: req.auth.record.uid, sessionId: req.params.id });
      res.json({ success: true, revoked: req.params.id });
    }),
  );

  router.post(
    '/account/sessions/revoke-others',
    requireAuth,
    asyncHandler(async (req, res) => {
      const removed = await removeSessionsByUidExcept(req.auth.record.uid, req.auth.token);
      audit('item25.session.revokeOthers', { uid: req.auth.record.uid, removed });
      res.json({ success: true, removed });
    }),
  );

  // ── MFA (TOTP) ─────────────────────────────────────────────────────────────
  router.post(
    '/account/mfa/setup',
    requireAuth,
    asyncHandler(async (req, res) => {
      const record = req.auth.record;
      if (record.profile?.mfa?.enabled) {
        res.status(409).json({ message: 'Two-factor authentication is already enabled.' });
        return;
      }
      const secret = generateTotpSecret();
      const profile = {
        ...record.profile,
        mfa: { enabled: false, secret, setupAt: nowIso() },
      };
      await putUser({ ...record, profile });
      // Shown once: the secret + otpauth URL. The profile endpoints never
      // return the secret again.
      res.json({ otpauthUrl: totpAuthUrl(secret, record.email), secret });
    }),
  );

  router.post(
    '/account/mfa/verify',
    requireAuth,
    asyncHandler(async (req, res) => {
      if (!mfaAttempts(req.auth.record.uid)) {
        res.status(429).json({ message: 'Too many attempts. Try again in a minute.' });
        return;
      }
      const secret = req.auth.record.profile?.mfa?.secret;
      if (!secret) {
        res.status(400).json({ message: 'Set up two-factor authentication first.' });
        return;
      }
      if (!verifyTotpCode(secret, req.body?.code)) {
        res.status(400).json({ message: 'That code did not match. Check your authenticator app.' });
        return;
      }
      const record = await getUserByUid(req.auth.record.uid);
      const profile = {
        ...record.profile,
        mfa: { enabled: true, secret, verifiedAt: nowIso() },
      };
      await putUser({ ...record, profile });
      audit('item25.mfa.enable', { uid: record.uid });
      res.json({ enabled: true });
    }),
  );

  router.post(
    '/account/mfa/disable',
    requireAuth,
    asyncHandler(async (req, res) => {
      const record = await getUserByUid(req.auth.record.uid);
      const mfa = record.profile?.mfa;
      if (!mfa?.enabled) {
        res.status(400).json({ message: 'Two-factor authentication is not enabled.' });
        return;
      }
      const codeOk = mfa.secret ? verifyTotpCode(mfa.secret, req.body?.code) : false;
      const passwordOk = await verifyPassword(req.body?.password, record);
      if (!codeOk && !passwordOk) {
        res
          .status(400)
          .json({ message: 'Enter a current authenticator code or your password to disable.' });
        return;
      }
      const profile = { ...record.profile, mfa: { enabled: false, disabledAt: nowIso() } };
      await putUser({ ...record, profile });
      audit('item25.mfa.disable', { uid: record.uid });
      res.json({ enabled: false });
    }),
  );

  // ── Subscription management ────────────────────────────────────────────────
  router.get(
    '/billing/usage',
    requireAuth,
    asyncHandler(async (req, res) => {
      const profile = req.auth.profile;
      const plan = String(profile?.subscription?.plan || 'free');
      const usage = await safeCloudUsage(req.auth.record.uid);
      const retentionDays = retentionDaysForPlan(
        plan,
        profile?.retention?.recordingsDays,
      );
      res.json({
        plan,
        status: profile?.subscription?.status || 'active',
        currentPeriodEnd: profile?.subscription?.currentPeriodEnd || null,
        stripeCustomerId: profile?.subscription?.stripeCustomerId || null,
        stripeSubscriptionId: profile?.subscription?.stripeSubscriptionId || null,
        quotas: {
          maxDestinations: maxDestinationsForPlan(plan),
          cloudHoursIncluded: cloudHoursForPlan(plan),
          destinationsIncluded: destinationsForPlan(plan),
          retentionDays,
        },
        usage: usage
          ? {
              periodKey: usage.periodKey,
              cloudHoursUsed: usage.cloudHoursUsed,
              includedHoursUsed: usage.includedHoursUsed,
              overageHours: usage.overageHours,
              overageAmountCents: usage.overageAmountCents,
              relaySessionsCount: usage.relaySessionsCount,
              relayEgressBytes: usage.relayEgressBytes,
              relayEncodeSeconds: usage.relayEncodeSeconds,
              relayEstimatedCostUsd: usage.relayEstimatedCostUsd,
            }
          : null,
      });
    }),
  );

  router.get(
    '/billing/invoices',
    requireAuth,
    asyncHandler(async (req, res) => {
      const stripe = await getStripe();
      if (!stripe) {
        res.json({ invoices: [], stripeConfigured: false });
        return;
      }
      const customerId = req.auth.profile?.subscription?.stripeCustomerId;
      if (!customerId) {
        res.json({ invoices: [], stripeConfigured: true });
        return;
      }
      const list = await stripe.invoices.list({ customer: customerId, limit: 12 });
      res.json({
        stripeConfigured: true,
        invoices: (list.data || []).map((invoice) => ({
          id: invoice.id,
          number: invoice.number || null,
          amountDue: invoice.amount_due,
          amountPaid: invoice.amount_paid,
          currency: invoice.currency,
          status: invoice.status,
          created: invoice.created
            ? new Date(invoice.created * 1000).toISOString()
            : null,
          hostedInvoiceUrl: invoice.hosted_invoice_url || null,
          pdfUrl: invoice.invoice_pdf || null,
        })),
      });
    }),
  );

  router.post(
    '/billing/cancel',
    requireAuth,
    asyncHandler(async (req, res) => {
      const stripe = await getStripe();
      const subscriptionId = req.auth.profile?.subscription?.stripeSubscriptionId;
      if (!stripe || !subscriptionId) {
        res.status(404).json({
          message:
            'No active Stripe subscription found for this account. Use the billing portal to manage it.',
        });
        return;
      }
      const updated = await stripe.subscriptions.update(subscriptionId, {
        cancel_at_period_end: true,
      });
      audit('item25.billing.cancel', {
        uid: req.auth.record.uid,
        subscriptionId,
      });
      res.json({
        cancelAtPeriodEnd: Boolean(updated.cancel_at_period_end),
        currentPeriodEnd: updated.current_period_end
          ? new Date(updated.current_period_end * 1000).toISOString()
          : req.auth.profile?.subscription?.currentPeriodEnd || null,
      });
    }),
  );

  // ── Team access ────────────────────────────────────────────────────────────
  const teamMembersFor = async (ownerUid) => {
    const users = await listUsers();
    return users
      .filter((u) => u.uid === ownerUid || u.profile?.teamOwnerUid === ownerUid)
      .map((u) => ({
        uid: u.uid,
        email: u.email,
        displayName: getPublicProfile(u).displayName,
        role: u.uid === ownerUid ? 'owner' : normalizeRole(u.profile?.teamRole),
        joinedAt: u.profile?.createdAt || null,
      }));
  };

  router.get(
    '/team',
    requireAuth,
    asyncHandler(async (req, res) => {
      // Members see the workspace they belong to; owners see their own.
      const ownerUid = req.auth.record.profile?.teamOwnerUid || req.auth.record.uid;
      res.json({ members: await teamMembersFor(ownerUid), ownerUid });
    }),
  );

  router.post(
    '/team/invite',
    requireAuth,
    asyncHandler(async (req, res) => {
      const email = normalizeEmail(req.body?.email);
      const role = normalizeRole(req.body?.role);
      if (!email || !email.includes('@')) {
        res.status(400).json({ message: 'A valid email address is required.' });
        return;
      }
      if (role === 'owner') {
        res.status(400).json({ message: 'A workspace has exactly one owner: you.' });
        return;
      }
      if (email === normalizeEmail(req.auth.record.email)) {
        res.status(400).json({ message: 'You are already the owner of this workspace.' });
        return;
      }
      const target = await getUserByEmail(email);
      if (!target) {
        // No invite-email provider exists, so an invite to a stranger would
        // be a dead letter. Say so plainly instead of pretending it sent.
        res.status(404).json({
          message:
            'No ChatScream account exists for that email yet. Ask them to sign up first, then invite them.',
        });
        return;
      }
      if (target.profile?.teamOwnerUid === req.auth.record.uid) {
        res.status(409).json({ message: 'That person is already on your team.' });
        return;
      }
      if (target.profile?.teamOwnerUid && target.profile.teamOwnerUid !== req.auth.record.uid) {
        res.status(409).json({ message: 'That person already belongs to another workspace.' });
        return;
      }
      const profile = {
        ...target.profile,
        teamRole: role,
        teamOwnerUid: req.auth.record.uid,
      };
      await putUser({ ...target, profile });
      audit('item25.team.invite', { uid: req.auth.record.uid, memberUid: target.uid, role });
      res.json({
        member: {
          uid: target.uid,
          email: target.email,
          displayName: getPublicProfile(target).displayName,
          role,
        },
      });
    }),
  );

  router.patch(
    '/team/:uid/role',
    requireAuth,
    asyncHandler(async (req, res) => {
      const role = normalizeRole(req.body?.role);
      if (role === 'owner') {
        res.status(400).json({ message: 'A workspace has exactly one owner: you.' });
        return;
      }
      if (req.params.uid === req.auth.record.uid) {
        res.status(400).json({ message: 'You cannot change your own role.' });
        return;
      }
      const target = await getUserByUid(req.params.uid);
      if (!target || target.profile?.teamOwnerUid !== req.auth.record.uid) {
        res.status(404).json({ message: 'Team member not found.' });
        return;
      }
      await putUser({ ...target, profile: { ...target.profile, teamRole: role } });
      audit('item25.team.role', { uid: req.auth.record.uid, memberUid: target.uid, role });
      res.json({ success: true, role });
    }),
  );

  router.delete(
    '/team/:uid',
    requireAuth,
    asyncHandler(async (req, res) => {
      if (req.params.uid === req.auth.record.uid) {
        res.status(400).json({ message: 'You cannot remove yourself from your own workspace.' });
        return;
      }
      const target = await getUserByUid(req.params.uid);
      if (!target || target.profile?.teamOwnerUid !== req.auth.record.uid) {
        res.status(404).json({ message: 'Team member not found.' });
        return;
      }
      const profile = { ...target.profile };
      delete profile.teamRole;
      delete profile.teamOwnerUid;
      await putUser({ ...target, profile });
      audit('item25.team.remove', { uid: req.auth.record.uid, memberUid: target.uid });
      res.json({ success: true });
    }),
  );

  // ── Support ────────────────────────────────────────────────────────────────
  router.post(
    '/support/requests',
    requireAuth,
    asyncHandler(async (req, res) => {
      if (!supportAttempts(req.auth.record.uid)) {
        res.status(429).json({ message: 'Too many requests. Try again in a minute.' });
        return;
      }
      const subject = cleanText(req.body?.subject, 140);
      const message = cleanText(req.body?.message, 5000);
      const category = cleanText(req.body?.category, 40) || 'general';
      if (!subject || !message) {
        res.status(400).json({ message: 'A subject and a message are required.' });
        return;
      }
      const diagnostics = req.body?.diagnostics;
      const record = addSupportRequest({
        uid: req.auth.record.uid,
        email: req.auth.record.email,
        subject,
        message,
        category,
        diagnostics:
          diagnostics && typeof diagnostics === 'object' ? diagnostics : undefined,
      });
      res.status(201).json({ request: record });
    }),
  );

  router.get(
    '/support/requests',
    requireAuth,
    asyncHandler(async (req, res) => {
      const isAdmin = req.auth.profile?.role === 'admin';
      const requests = listSupportRequests({
        email: isAdmin ? undefined : req.auth.record.email,
        limit: 100,
      });
      res.json({ requests });
    }),
  );

  router.get(
    '/diagnostics',
    requireAuth,
    asyncHandler(async (_req, res) => {
      const memory = process.memoryUsage();
      res.json({
        service: 'chatscream-api',
        time: nowIso(),
        node: process.version,
        uptimeSeconds: Math.round(process.uptime()),
        memoryMb: Math.round(memory.rss / 1024 / 1024),
      });
    }),
  );

  // ── Privacy ────────────────────────────────────────────────────────────────
  router.get(
    '/users/me/export',
    requireAuth,
    asyncHandler(async (req, res) => {
      const record = await getUserByUid(req.auth.record.uid);
      const usage = await safeCloudUsage(record.uid);
      const schedules = listSchedules ? listSchedules(record.uid) : [];
      const sessions = (await listSessionsByUid(record.uid)).map((s) => ({
        expiresAt: s.expiresAt,
        current: s.token === req.auth.token,
      }));
      const supportRequests = listSupportRequests({ email: record.email, limit: 100 });
      res.setHeader('Content-Type', 'application/json');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="chatscream-export-${record.uid}.json"`,
      );
      res.json({
        exportedAt: nowIso(),
        user: getOwnProfile(record),
        usage,
        schedules,
        sessions,
        supportRequests,
      });
    }),
  );

  router.get(
    '/users/me/retention',
    requireAuth,
    asyncHandler(async (req, res) => {
      const plan = String(req.auth.profile?.subscription?.plan || 'free');
      const stored = Number(req.auth.profile?.retention?.recordingsDays);
      res.json({
        plan,
        planDefaultDays: retentionDaysForPlan(plan),
        recordingsDays: retentionDaysForPlan(plan, stored),
        storedOverrideDays: Number.isFinite(stored) && stored > 0 ? stored : null,
      });
    }),
  );

  router.put(
    '/users/me/retention',
    requireAuth,
    asyncHandler(async (req, res) => {
      const plan = String(req.auth.profile?.subscription?.plan || 'free');
      const planDefault = retentionDaysForPlan(plan);
      const requested = Number(req.body?.recordingsDays);
      if (!Number.isFinite(requested) || requested < 1) {
        res.status(400).json({ message: 'Recordings retention must be at least 1 day.' });
        return;
      }
      // Retention is a privacy control: you may shorten it, never extend it
      // past the plan default (longer retention is more storage, not less).
      const recordingsDays = Math.min(Math.floor(requested), planDefault);
      const record = await getUserByUid(req.auth.record.uid);
      const profile = {
        ...record.profile,
        retention: { ...(record.profile?.retention || {}), recordingsDays },
      };
      await putUser({ ...record, profile });
      audit('item25.retention.set', { uid: record.uid, recordingsDays });
      res.json({ recordingsDays, planDefaultDays: planDefault });
    }),
  );

  router.post(
    '/users/me/delete',
    requireAuth,
    asyncHandler(async (req, res) => {
      if (!deleteAttempts(req.auth.record.uid)) {
        res.status(429).json({ message: 'Too many attempts. Try again in a minute.' });
        return;
      }
      const record = await getUserByUid(req.auth.record.uid);
      if (String(req.body?.confirm || '') !== 'DELETE') {
        res.status(400).json({ message: 'Type DELETE to confirm account deletion.' });
        return;
      }
      if (!(await verifyPassword(req.body?.password, record))) {
        res.status(400).json({ message: 'Your password did not match.' });
        return;
      }
      audit('item25.account.delete', { uid: record.uid, email: record.email });
      await deleteUser(record.uid);
      res.json({ deleted: true });
    }),
  );

  // ── Admin ──────────────────────────────────────────────────────────────────
  router.get(
    '/admin/costs',
    requireAuth,
    requireAdmin,
    asyncHandler(async (_req, res) => {
      const users = await listUsers();
      const perUser = [];
      let totals = {
        users: users.length,
        relaySessionsCount: 0,
        relayEgressBytes: 0,
        relayEncodeSeconds: 0,
        relayEstimatedCostUsd: 0,
        overageAmountCents: 0,
        cloudHoursUsed: 0,
      };
      for (const user of users) {
        const usage = await safeCloudUsage(user.uid);
        if (!usage) continue;
        totals = {
          ...totals,
          relaySessionsCount: totals.relaySessionsCount + (usage.relaySessionsCount || 0),
          relayEgressBytes: totals.relayEgressBytes + (usage.relayEgressBytes || 0),
          relayEncodeSeconds: totals.relayEncodeSeconds + (usage.relayEncodeSeconds || 0),
          relayEstimatedCostUsd:
            totals.relayEstimatedCostUsd + (usage.relayEstimatedCostUsd || 0),
          overageAmountCents: totals.overageAmountCents + (usage.overageAmountCents || 0),
          cloudHoursUsed: totals.cloudHoursUsed + (usage.cloudHoursUsed || 0),
        };
        perUser.push({
          uid: user.uid,
          email: user.email,
          plan: user.profile?.subscription?.plan || 'free',
          relaySessionsCount: usage.relaySessionsCount || 0,
          relayEgressBytes: usage.relayEgressBytes || 0,
          relayEstimatedCostUsd: usage.relayEstimatedCostUsd || 0,
          overageAmountCents: usage.overageAmountCents || 0,
        });
      }
      perUser.sort((a, b) => b.relayEstimatedCostUsd - a.relayEstimatedCostUsd);
      res.json({
        periodKey: new Date().toISOString().slice(0, 7),
        totals: {
          ...totals,
          relayEstimatedCostUsd: Math.round(totals.relayEstimatedCostUsd * 100) / 100,
          cloudHoursUsed: Math.round(totals.cloudHoursUsed * 100) / 100,
        },
        topUsers: perUser.slice(0, 10),
      });
    }),
  );

  router.get(
    '/admin/users/list',
    requireAuth,
    requireAdmin,
    asyncHandler(async (req, res) => {
      const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 50));
      const offset = Math.max(0, Number(req.query.offset) || 0);
      const users = await listUsers();
      const mapped = users.map((u) => ({
        uid: u.uid,
        email: u.email,
        displayName: getPublicProfile(u).displayName,
        role: u.profile?.role || 'user',
        plan: u.profile?.subscription?.plan || 'free',
        status: u.profile?.subscription?.status || 'active',
        createdAt: u.profile?.createdAt || null,
        mfaEnabled: Boolean(u.profile?.mfa?.enabled),
        teamRole: u.profile?.teamRole || null,
      }));
      res.json({ total: mapped.length, users: mapped.slice(offset, offset + limit) });
    }),
  );

  return router;
};
