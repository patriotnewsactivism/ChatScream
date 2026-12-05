/**
 * Chat Screamer director routes — /api/scream/*
 *
 * The studio's control surface for the alert queue: list pending alerts,
 * approve/reject them, switch moderation mode, and hit the emergency mute.
 * Every route is authenticated and owner-only: the streamerUid in the path
 * or body must match the authenticated profile, so one creator cannot
 * moderate (or mute) another creator's show.
 *
 * Approving an alert broadcasts it to the streamer's scream WebSocket room
 * via the same broadcaster the Stripe webhook uses.
 */

import express from 'express';
import { getSharedScreamQueue } from './screamQueue.js';

const cleanUid = (value) => String(value || '').trim();

export const createScreamRouter = ({ requireAuth, getUserByUid, putUser, broadcastAlert }) => {
  const router = express.Router();
  const queue = getSharedScreamQueue();

  const ownUid = (req, streamerUid) => {
    const uid = req.auth?.profile?.uid;
    return !!uid && uid === streamerUid;
  };

  // ── Queue state + pending alerts ─────────────────────────────────────
  router.get('/queue', requireAuth, async (req, res) => {
    const streamerUid = cleanUid(req.query.streamerUid);
    if (!streamerUid || !ownUid(req, streamerUid)) {
      return res.status(403).json({ message: 'Can only view your own scream queue.' });
    }
    const state = queue.getState(streamerUid);
    res.json({
      ...state,
      items: queue.list(streamerUid),
    });
  });

  // ── Approve a held alert: it goes on air now ─────────────────────────
  router.post('/queue/:id/approve', requireAuth, async (req, res) => {
    const streamerUid = cleanUid(req.body?.streamerUid);
    if (!streamerUid || !ownUid(req, streamerUid)) {
      return res.status(403).json({ message: 'Can only moderate your own scream queue.' });
    }
    const item = queue.approve(streamerUid, req.params.id);
    if (!item) return res.status(404).json({ message: 'Alert not found or not pending.' });
    if (!queue.isMuted(streamerUid) && typeof broadcastAlert === 'function') {
      broadcastAlert(streamerUid, {
        id: item.id,
        donorName: item.donorName,
        amount: item.amount,
        message: item.screenedMessage,
        tier: item.tier,
        streamerId: streamerUid,
        timestamp: new Date(item.createdAt).toISOString(),
      });
      queue.markAired(streamerUid, item.id);
    }
    res.json({ item });
  });

  // ── Reject a held alert: it never airs ───────────────────────────────
  router.post('/queue/:id/reject', requireAuth, async (req, res) => {
    const streamerUid = cleanUid(req.body?.streamerUid);
    if (!streamerUid || !ownUid(req, streamerUid)) {
      return res.status(403).json({ message: 'Can only moderate your own scream queue.' });
    }
    const reason = String(req.body?.reason || 'director').slice(0, 120);
    const item = queue.reject(streamerUid, req.params.id, reason);
    if (!item) return res.status(404).json({ message: 'Alert not found or already aired.' });
    res.json({ item });
  });

  // ── Moderation mode: auto (air on payment) vs review (hold for director)
  router.post('/mode', requireAuth, async (req, res) => {
    const streamerUid = cleanUid(req.body?.streamerUid);
    if (!streamerUid || !ownUid(req, streamerUid)) {
      return res.status(403).json({ message: 'Can only change your own moderation mode.' });
    }
    const mode = req.body?.mode === 'review' ? 'review' : 'auto';
    queue.setMode(streamerUid, mode);
    // Persist the preference on the profile so it survives restarts.
    try {
      const record = await getUserByUid(streamerUid);
      if (record && typeof putUser === 'function') {
        await putUser({
          ...record,
          profile: {
            ...record.profile,
            screamModerationMode: mode,
          },
        });
      }
    } catch {
      // Preference persistence is best-effort; the live queue already has it.
    }
    res.json({ mode });
  });

  // ── Emergency mute: nothing airs while muted, even approved alerts ───
  router.post('/mute', requireAuth, async (req, res) => {
    const streamerUid = cleanUid(req.body?.streamerUid);
    if (!streamerUid || !ownUid(req, streamerUid)) {
      return res.status(403).json({ message: 'Can only mute your own scream alerts.' });
    }
    const muted = queue.setMuted(streamerUid, req.body?.muted === true);
    res.json({ muted });
  });

  router.get('/mute', requireAuth, async (req, res) => {
    const streamerUid = cleanUid(req.query.streamerUid);
    if (!streamerUid || !ownUid(req, streamerUid)) {
      return res.status(403).json({ message: 'Can only view your own mute state.' });
    }
    res.json({ muted: queue.isMuted(streamerUid), mode: queue.getMode(streamerUid) });
  });

  return router;
};
