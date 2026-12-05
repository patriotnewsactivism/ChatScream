/**
 * Item-25 router tests: sessions, MFA, team permissions, support,
 * privacy (export/retention/delete), admin gating.
 *
 * The router is built with in-memory deps; requireAuth reads the test
 * uid from a header. Fake uids never exist in the real store, so the
 * durable-usage reads inside the router return null and write nothing.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import express from 'express';
import http from 'node:http';
import { createHash } from 'node:crypto';
import { createItem25Router } from '../item25.js';
import { totpCodeAt } from '../services/totp.js';

const sha256 = (value) => createHash('sha256').update(value).digest('hex');

const makeHarness = () => {
  const users = new Map();
  const sessions = new Map(); // token -> {token, uid, expiresAt}
  const support = [];
  const audits = [];

  const addUser = (uid, email, profile = {}, password = 'correct-horse') => {
    const record = {
      uid,
      email,
      passwordHash: sha256(password),
      profile: { displayName: email.split('@')[0], ...profile },
    };
    users.set(uid, record);
    return record;
  };
  const addSession = (token, uid) =>
    sessions.set(token, { token, uid, expiresAt: new Date(Date.now() + 3600e3).toISOString() });

  const deps = {
    getUserByUid: async (uid) => users.get(uid) || null,
    getUserByEmail: async (email) =>
      [...users.values()].find((u) => u.email === email) || null,
    putUser: async (record) => {
      users.set(record.uid, record);
      return record;
    },
    listUsers: async () => [...users.values()],
    deleteUser: async (uid) => {
      users.delete(uid);
      for (const [token, session] of sessions) {
        if (session.uid === uid) sessions.delete(token);
      }
    },
    listSessionsByUid: async (uid) => [...sessions.values()].filter((s) => s.uid === uid),
    removeSessionsByUidExcept: async (uid, keepToken) => {
      let removed = 0;
      for (const [token, session] of sessions) {
        if (session.uid === uid && token !== keepToken) {
          sessions.delete(token);
          removed += 1;
        }
      }
      return removed;
    },
    removeSession: async (token) => sessions.delete(token),
    addSupportRequest: (input) => {
      const record = { id: `sr_${support.length + 1}`, status: 'open', ...input };
      support.push(record);
      return record;
    },
    listSupportRequests: ({ email, limit = 100 } = {}) =>
      support.filter((r) => !email || r.email === email).slice(0, limit),
    getOwnProfile: (record) => ({
      uid: record.uid,
      email: record.email,
      displayName: record.profile?.displayName,
      mfa: { enabled: Boolean(record.profile?.mfa?.enabled) },
    }),
    getPublicProfile: (record) => ({ displayName: record.profile?.displayName || '' }),
    listSchedules: () => [],
    requireAuth: (req, res, next) => {
      const uid = req.headers['x-test-uid'];
      const record = uid ? users.get(uid) : null;
      if (!record) {
        res.status(401).json({ message: 'Unauthorized' });
        return;
      }
      req.auth = { record, profile: record.profile, token: req.headers['x-test-token'] || '' };
      next();
    },
    requireAdmin: (req, res, next) => {
      if (req.auth?.profile?.role !== 'admin') {
        res.status(403).json({ message: 'Admin access required' });
        return;
      }
      next();
    },
    audit: (event, detail) => audits.push({ event, detail }),
  };

  const app = express();
  app.use(express.json());
  app.use('/api', createItem25Router(deps));
  return { app, users, sessions, support, audits, addUser, addSession };
};

describe('item25 router', () => {
  let server;
  let base;
  let harness;

  beforeAll(async () => {
    harness = makeHarness();
    harness.addUser('test-item25-owner', 'owner@example.com', {
      subscription: { plan: 'expert', status: 'active' },
    });
    harness.addUser('test-item25-member', 'member@example.com');
    harness.addUser('test-item25-admin', 'admin@example.com', { role: 'admin' });
    harness.addSession('token-current-aaaa', 'test-item25-owner');
    harness.addSession('token-other-bbbb', 'test-item25-owner');
    server = http.createServer(harness.app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${server.address().port}/api`;
  });

  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  const call = async (method, path, { uid, token, body } = {}) => {
    const response = await fetch(`${base}${path}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(uid ? { 'x-test-uid': uid } : {}),
        ...(token ? { 'x-test-token': token } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await response.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      // export returns JSON too; anything else is a failure the test sees
    }
    return { status: response.status, json, headers: response.headers };
  };

  it('requires auth', async () => {
    const res = await call('GET', '/account/sessions');
    expect(res.status).toBe(401);
  });

  it('lists sessions with the current one marked, revokes others, protects current', async () => {
    const list = await call('GET', '/account/sessions', {
      uid: 'test-item25-owner',
      token: 'token-current-aaaa',
    });
    expect(list.status).toBe(200);
    expect(list.json.sessions).toHaveLength(2);
    const current = list.json.sessions.find((s) => s.current);
    const other = list.json.sessions.find((s) => !s.current);
    expect(current.tokenPreview).toContain('token-cu');

    const revokeCurrent = await call('DELETE', `/account/sessions/${current.id}`, {
      uid: 'test-item25-owner',
      token: 'token-current-aaaa',
    });
    expect(revokeCurrent.status).toBe(409);

    const revokeOther = await call('DELETE', `/account/sessions/${other.id}`, {
      uid: 'test-item25-owner',
      token: 'token-current-aaaa',
    });
    expect(revokeOther.status).toBe(200);
    expect(harness.sessions.has('token-other-bbbb')).toBe(false);
  });

  it('MFA setup -> verify -> disable round trip', async () => {
    const setup = await call('POST', '/account/mfa/setup', { uid: 'test-item25-owner' });
    expect(setup.status).toBe(200);
    expect(setup.json.secret).toMatch(/^[A-Z2-7]{32}$/);
    expect(setup.json.otpauthUrl).toContain('otpauth://totp/');

    const bad = await call('POST', '/account/mfa/verify', {
      uid: 'test-item25-owner',
      body: { code: '000000' },
    });
    expect(bad.status).toBe(400);

    const good = await call('POST', '/account/mfa/verify', {
      uid: 'test-item25-owner',
      body: { code: totpCodeAt(setup.json.secret, Date.now()) },
    });
    expect(good.status).toBe(200);
    expect(good.json.enabled).toBe(true);

    const again = await call('POST', '/account/mfa/setup', { uid: 'test-item25-owner' });
    expect(again.status).toBe(409);

    const disableBad = await call('POST', '/account/mfa/disable', {
      uid: 'test-item25-owner',
      body: { password: 'wrong' },
    });
    expect(disableBad.status).toBe(400);

    const disable = await call('POST', '/account/mfa/disable', {
      uid: 'test-item25-owner',
      body: { password: 'correct-horse' },
    });
    expect(disable.status).toBe(200);
    expect(disable.json.enabled).toBe(false);
    expect(harness.users.get('test-item25-owner').profile.mfa.secret).toBeUndefined();
  });

  it('team invite/role/remove with owner-only management', async () => {
    const unknown = await call('POST', '/team/invite', {
      uid: 'test-item25-owner',
      body: { email: 'nobody@example.com', role: 'producer' },
    });
    expect(unknown.status).toBe(404);

    const ownerRole = await call('POST', '/team/invite', {
      uid: 'test-item25-owner',
      body: { email: 'member@example.com', role: 'owner' },
    });
    expect(ownerRole.status).toBe(400);

    const invite = await call('POST', '/team/invite', {
      uid: 'test-item25-owner',
      body: { email: 'member@example.com', role: 'director' },
    });
    expect(invite.status).toBe(200);
    expect(invite.json.member.role).toBe('director');

    const dupe = await call('POST', '/team/invite', {
      uid: 'test-item25-owner',
      body: { email: 'member@example.com', role: 'guest' },
    });
    expect(dupe.status).toBe(409);

    // Member sees the workspace they belong to.
    const memberView = await call('GET', '/team', { uid: 'test-item25-member' });
    expect(memberView.json.ownerUid).toBe('test-item25-owner');
    expect(memberView.json.members.map((m) => m.role).sort()).toEqual(['director', 'owner']);

    // Member cannot manage: role change targets someone outside their workspace.
    const memberManages = await call('PATCH', '/team/test-item25-owner/role', {
      uid: 'test-item25-member',
      body: { role: 'guest' },
    });
    expect(memberManages.status).toBe(404);

    const roleChange = await call('PATCH', '/team/test-item25-member/role', {
      uid: 'test-item25-owner',
      body: { role: 'producer' },
    });
    expect(roleChange.status).toBe(200);

    const selfRemove = await call('DELETE', '/team/test-item25-owner', {
      uid: 'test-item25-owner',
    });
    expect(selfRemove.status).toBe(400);

    const remove = await call('DELETE', '/team/test-item25-member', {
      uid: 'test-item25-owner',
    });
    expect(remove.status).toBe(200);
    expect(harness.users.get('test-item25-member').profile.teamOwnerUid).toBeUndefined();
  });

  it('support requests are scoped to the owner, admins see all', async () => {
    const created = await call('POST', '/support/requests', {
      uid: 'test-item25-owner',
      body: { subject: 'Stream dropped', message: 'It froze at minute 3', category: 'broadcast' },
    });
    expect(created.status).toBe(201);

    const invalid = await call('POST', '/support/requests', {
      uid: 'test-item25-owner',
      body: { subject: '', message: '' },
    });
    expect(invalid.status).toBe(400);

    const mine = await call('GET', '/support/requests', { uid: 'test-item25-owner' });
    expect(mine.json.requests).toHaveLength(1);
    const theirs = await call('GET', '/support/requests', { uid: 'test-item25-member' });
    expect(theirs.json.requests).toHaveLength(0);
    const admin = await call('GET', '/support/requests', { uid: 'test-item25-admin' });
    expect(admin.json.requests).toHaveLength(1);
  });

  it('retention can shorten but never extend past the plan default', async () => {
    const before = await call('GET', '/users/me/retention', { uid: 'test-item25-owner' });
    expect(before.status).toBe(200);
    const planDefault = before.json.planDefaultDays;
    expect(planDefault).toBeGreaterThan(1);

    const extend = await call('PUT', '/users/me/retention', {
      uid: 'test-item25-owner',
      body: { recordingsDays: planDefault + 365 },
    });
    expect(extend.json.recordingsDays).toBe(planDefault);

    const shorten = await call('PUT', '/users/me/retention', {
      uid: 'test-item25-owner',
      body: { recordingsDays: 2 },
    });
    expect(shorten.json.recordingsDays).toBe(2);

    const invalid = await call('PUT', '/users/me/retention', {
      uid: 'test-item25-owner',
      body: { recordingsDays: 0 },
    });
    expect(invalid.status).toBe(400);
  });

  it('export contains no secrets', async () => {
    const res = await call('GET', '/users/me/export', {
      uid: 'test-item25-owner',
      token: 'token-current-aaaa',
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-disposition')).toContain('attachment');
    const serialized = JSON.stringify(res.json);
    expect(serialized).not.toContain('passwordHash');
    expect(serialized).not.toContain('token-current-aaaa');
    expect(res.json.user.email).toBe('owner@example.com');
  });

  it('billing usage reports plan quotas', async () => {
    const res = await call('GET', '/billing/usage', { uid: 'test-item25-owner' });
    expect(res.status).toBe(200);
    expect(res.json.plan).toBe('expert');
    expect(res.json.quotas.maxDestinations).toBeGreaterThan(0);
    expect(res.json.quotas.retentionDays).toBe(2); // shortened override applies
  });

  it('admin routes reject non-admins and serve admins', async () => {
    const denied = await call('GET', '/admin/costs', { uid: 'test-item25-owner' });
    expect(denied.status).toBe(403);
    const deniedUsers = await call('GET', '/admin/users/list', { uid: 'test-item25-owner' });
    expect(deniedUsers.status).toBe(403);

    const costs = await call('GET', '/admin/costs', { uid: 'test-item25-admin' });
    expect(costs.status).toBe(200);
    expect(costs.json.totals.users).toBe(3);

    const users = await call('GET', '/admin/users/list?limit=2&offset=0', {
      uid: 'test-item25-admin',
    });
    expect(users.json.total).toBe(3);
    expect(users.json.users).toHaveLength(2);
    expect(JSON.stringify(users.json)).not.toContain('passwordHash');
  });

  it('account deletion needs DELETE + password', async () => {
    harness.addUser('test-item25-delete-me', 'delete@example.com');
    const noConfirm = await call('POST', '/users/me/delete', {
      uid: 'test-item25-delete-me',
      body: { password: 'correct-horse', confirm: 'yes' },
    });
    expect(noConfirm.status).toBe(400);
    const wrongPassword = await call('POST', '/users/me/delete', {
      uid: 'test-item25-delete-me',
      body: { password: 'nope', confirm: 'DELETE' },
    });
    expect(wrongPassword.status).toBe(400);
    const deleted = await call('POST', '/users/me/delete', {
      uid: 'test-item25-delete-me',
      body: { password: 'correct-horse', confirm: 'DELETE' },
    });
    expect(deleted.status).toBe(200);
    expect(harness.users.has('test-item25-delete-me')).toBe(false);
  });
});
