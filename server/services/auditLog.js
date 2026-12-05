/**
 * auditLog — append-only audit trail for security-relevant events
 * (Assembly Bible Phase 5, item 18).
 *
 * Events: relay session create/attach failures, SSRF-blocked
 * destinations, rate-limit rejections, Stripe webhook processing
 * (including duplicates), and admin mutations. Each line is one JSON
 * object: timestamp, event, actor (uid or ip), and details — with
 * credential-shaped fields redacted before writing, so the audit log
 * itself can never become a secret leak.
 *
 * Destination: AUDIT_LOG_PATH (default server/data/audit.log, relative
 * to the process cwd — the relay and API both run from the repo root).
 * Writes are best-effort and synchronous (audit lines must not be lost
 * to a pending flush on crash); a failure to open the file warns once
 * and disables further writes for the process lifetime. In-memory ring
 * keeps the last 200 entries for tests / introspection.
 */

import fs from 'node:fs';
import path from 'node:path';

const SECRET_KEY_PATTERN = /(token|secret|password|streamkey|apikey|api_key|authorization|cookie)/i;

export const redactForAudit = (value, depth = 0) => {
  if (depth > 4) return '[redacted]';
  if (Array.isArray(value)) return value.map((item) => redactForAudit(item, depth + 1));
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        SECRET_KEY_PATTERN.test(key) ? '[redacted]' : redactForAudit(item, depth + 1),
      ]),
    );
  }
  return value;
};

export const createAuditLog = ({ filePath, now = () => new Date().toISOString() } = {}) => {
  // The file target resolves lazily at write time so tests can point
  // AUDIT_LOG_PATH at a temp file (or AUDIT_LOG_DISABLED=1 to skip
  // file writes) before any audit event fires.
  const resolvePath = () =>
    filePath || process.env.AUDIT_LOG_PATH || path.join('server', 'data', 'audit.log');
  const ring = [];
  let disabled = false;
  let warned = false;

  const audit = (event, details = {}) => {
    const entry = {
      ts: now(),
      event,
      ...redactForAudit(details),
    };
    ring.push(entry);
    if (ring.length > 200) ring.shift();
    if (disabled || process.env.AUDIT_LOG_DISABLED === '1') return entry;
    const resolvedPath = resolvePath();
    try {
      fs.mkdirSync(path.dirname(resolvedPath), { recursive: true });
      fs.appendFileSync(resolvedPath, `${JSON.stringify(entry)}\n`, 'utf8');
    } catch (error) {
      disabled = true;
      if (!warned) {
        warned = true;
        console.warn(`[audit] Could not write audit log to ${resolvedPath}:`, error.message);
      }
    }
    return entry;
  };

  return { audit, entries: () => [...ring], path: resolvePath() };
};

/** Process-wide default logger (lazy file target). */
export const auditLog = createAuditLog();
export const audit = (event, details) => auditLog.audit(event, details);
