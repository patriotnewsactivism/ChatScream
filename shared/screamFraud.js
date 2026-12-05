/**
 * Chat Screamer fraud detection + message screening (shared, isomorphic).
 *
 * Pure functions, no I/O, no dependencies — imported by both the Node API
 * server (`server/screamQueue.js`, the Stripe webhook) and the browser studio
 * (`services/screamQueue.ts`), so the same rules decide on both sides.
 * Single source of truth: do not re-implement these rules elsewhere.
 *
 * Nothing here calls Stripe or any external service. All decisions are
 * heuristics over the donation itself plus the streamer's recent donation
 * history supplied by the caller.
 */

/** Words masked in on-air messages. Kept in sync with `filterProfanity` in services/chatScreamer.ts. */
export const SCREENED_WORDS = ['fuck', 'shit', 'ass', 'bitch', 'damn', 'crap'];

/** Donor display names that impersonate the platform or staff. */
export const IMPERSONATING_DONOR_NAMES = new Set([
  'admin',
  'administrator',
  'chatscream',
  'moderator',
  'support',
  'system',
  'wtp',
  'we the people',
]);

export const FRAUD_WINDOWS = Object.freeze({
  /** Same-donor burst window for the velocity rules. */
  velocityMs: 60_000,
  /** Window for the small-amount card-testing pattern. */
  cardTestMs: 5 * 60_000,
  /** Window in which an identical message from the same donor repeats. */
  repeatMessageMs: 10 * 60_000,
  /** Donations at or below this amount count as "small" for card testing. */
  cardTestMaxCents: 500,
  /** Donations at or above this amount always get a human look. */
  largeAmountCents: 50_000,
});

/** Counts that trip each velocity action (same donor inside the window). */
export const FRAUD_THRESHOLDS = Object.freeze({
  velocityReviewCount: 3,
  velocityBlockCount: 5,
  cardTestBlockCount: 5,
});

/**
 * Mask screened words in a message, preserving the rest verbatim.
 * Returns the cleaned text plus whether anything was masked.
 */
export function screenMessage(message) {
  const text = String(message || '');
  let flagged = false;
  const matchedWords = [];
  let cleaned = text;
  for (const word of SCREENED_WORDS) {
    const regex = new RegExp(word, 'gi');
    if (regex.test(cleaned)) {
      flagged = true;
      matchedWords.push(word);
    }
    cleaned = cleaned.replace(new RegExp(word, 'gi'), '*'.repeat(word.length));
  }
  return { text: cleaned, flagged, matchedWords };
}

/**
 * Assess a single donation for fraud / abuse.
 *
 * @param {object} donation
 * @param {string} donation.donorName
 * @param {number} donation.amountCents
 * @param {string} donation.message
 * @param {Array<{donorName: string, amountCents: number, message: string, createdAtMs: number}>} donation.recentDonations
 *   Donations already received for this streamer, newest last. Only the
 *   windows in FRAUD_WINDOWS are consulted.
 * @param {number} [donation.now] Epoch ms; defaults to Date.now().
 * @returns {{ riskScore: number, flags: string[], action: 'allow' | 'review' | 'block' }}
 *   riskScore is 0-100. action is 'block' at >= 70, 'review' at >= 40.
 */
export function assessDonationRisk(donation) {
  const now = Number(donation?.now) || Date.now();
  const donorName = String(donation?.donorName || 'Anonymous').trim();
  const amountCents = Math.round(Number(donation?.amountCents) || 0);
  const message = String(donation?.message || '');
  const recent = Array.isArray(donation?.recentDonations) ? donation.recentDonations : [];

  const flags = [];
  let riskScore = 0;

  const donorKey = donorName.toLowerCase();
  const sameDonor = recent.filter(
    (d) => String(d?.donorName || '').trim().toLowerCase() === donorKey,
  );

  // ── Velocity: many donations from one donor in a burst ──────────────
  const burst = sameDonor.filter(
    (d) => now - Number(d?.createdAtMs || 0) <= FRAUD_WINDOWS.velocityMs,
  );
  if (burst.length >= FRAUD_THRESHOLDS.velocityBlockCount) {
    flags.push('velocity_block');
    riskScore += 70;
  } else if (burst.length >= FRAUD_THRESHOLDS.velocityReviewCount) {
    flags.push('velocity_review');
    riskScore += 40;
  }

  // ── Card testing: many minimum-amount donations in a short window ───
  const smallRecent = sameDonor.filter(
    (d) =>
      Number(d?.amountCents || 0) <= FRAUD_WINDOWS.cardTestMaxCents &&
      now - Number(d?.createdAtMs || 0) <= FRAUD_WINDOWS.cardTestMs,
  );
  if (smallRecent.length >= FRAUD_THRESHOLDS.cardTestBlockCount) {
    flags.push('card_testing');
    riskScore += 70;
  }

  // ── Repeated identical message from the same donor ───────────────────
  const normalizedMessage = message.trim().toLowerCase();
  if (normalizedMessage) {
    const repeats = sameDonor.filter(
      (d) =>
        String(d?.message || '').trim().toLowerCase() === normalizedMessage &&
        now - Number(d?.createdAtMs || 0) <= FRAUD_WINDOWS.repeatMessageMs,
    );
    if (repeats.length > 0) {
      flags.push('repeated_message');
      riskScore += 25;
    }
  }

  // ── Message content ──────────────────────────────────────────────────
  const screened = screenMessage(message);
  if (screened.flagged) {
    flags.push('profanity');
    riskScore += 40;
  }
  if (/https?:\/\/|www\./i.test(message)) {
    flags.push('link_in_message');
    riskScore += 25;
  }
  if (message.length > 200) {
    flags.push('message_too_long');
    riskScore += 10;
  }

  // ── Amount / identity ────────────────────────────────────────────────
  if (amountCents >= FRAUD_WINDOWS.largeAmountCents) {
    flags.push('large_amount');
    riskScore += 20;
  }
  if (IMPERSONATING_DONOR_NAMES.has(donorKey)) {
    flags.push('impersonating_name');
    riskScore += 40;
  }

  riskScore = Math.min(100, riskScore);
  const action = riskScore >= 70 ? 'block' : riskScore >= 40 ? 'review' : 'allow';
  return { riskScore, flags, action };
}
