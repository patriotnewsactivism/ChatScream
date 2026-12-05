import { randomUUID } from 'node:crypto';

/**
 * Server-side error monitoring (Assembly Bible item 26).
 *
 * Minimal Sentry-compatible client with NO new dependency: it posts to the
 * Sentry store endpoint with the global fetch (Node 20+), exactly like the
 * existing browser client in services/sentry.ts.
 *
 * Env-gated: with no SENTRY_DSN set, everything is a no-op (local dev and
 * tests never phone home). No key is ever committed; the DSN lives in the
 * Hermes container env / .env.production only.
 *
 *   SENTRY_DSN=https://<redacted>@o0.ingest.sentry.io/<project>
 *   SENTRY_ENVIRONMENT=staging|production (default: NODE_ENV or development)
 *   SENTRY_RELEASE=chatscream@<git sha> (default: chatscream@<package version>)
 *
 * Release tagging: CI sets SENTRY_RELEASE to the commit SHA (see
 * .github/workflows/ci.yml); the staging deploy script sets it from the
 * deployed SHA too, so a Sentry issue always names the build that shipped it.
 */

const DSN = process.env.SENTRY_DSN || '';
const ENVIRONMENT = process.env.SENTRY_ENVIRONMENT || process.env.NODE_ENV || 'development';
const RELEASE =
  process.env.SENTRY_RELEASE || `chatscream@${process.env.npm_package_version || '1.1.0'}`;

function parseDsn(dsn) {
  try {
    const url = new URL(dsn);
    return {
      publicKey: url.username,
      host: url.host,
      projectId: url.pathname.replace('/', ''),
    };
  } catch {
    return null;
  }
}

const parsed = DSN ? parseDsn(DSN) : null;
export const isSentryEnabled = Boolean(parsed);
export const sentryRelease = RELEASE;
export const sentryEnvironment = ENVIRONMENT;

async function send(event) {
  if (!parsed) return;
  const endpoint = `https://${parsed.host}/api/${parsed.projectId}/store/`;
  const payload = {
    event_id: event.event_id,
    timestamp: event.timestamp,
    platform: 'node',
    level: event.level,
    logger: 'node',
    environment: ENVIRONMENT,
    release: RELEASE,
    message: event.message,
    tags: event.tags || {},
    extra: event.extra || {},
    sdk: { name: 'chatscream-sentry-node', version: '1.0.0' },
    server_name: process.env.HOSTNAME || 'chatscream-api',
  };
  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Sentry-Auth': `Sentry sentry_version=7, sentry_key=${parsed.publicKey}, sentry_client=chatscream-sentry-node/1.0.0`,
      },
      body: JSON.stringify(payload),
    });
    if (!res.ok) console.debug(`[sentry] store endpoint answered ${res.status}`);
  } catch (err) {
    // Never let error reporting break the request path.
    console.debug('[sentry] send failed:', err?.message || err);
  }
}

export function captureException(error, extra) {
  const err = error instanceof Error ? error : new Error(String(error));
  return send({
    event_id: randomUUID().replace(/-/g, ''),
    timestamp: new Date().toISOString(),
    level: 'error',
    message: err.message,
    extra: { ...extra, name: err.name, stack: err.stack },
  });
}

export function captureMessage(message, level = 'info', extra) {
  return send({
    event_id: randomUUID().replace(/-/g, ''),
    timestamp: new Date().toISOString(),
    level,
    message: String(message),
    extra,
  });
}

let globalHandlersInstalled = false;
/** Capture uncaught exceptions / unhandled rejections (best-effort, then rethrow via the default path). */
export function installGlobalHandlers() {
  if (globalHandlersInstalled) return;
  globalHandlersInstalled = true;
  process.on('uncaughtException', (error) => {
    captureException(error, { type: 'uncaughtException' });
  });
  process.on('unhandledRejection', (reason) => {
    const error = reason instanceof Error ? reason : new Error(String(reason));
    captureException(error, { type: 'unhandledRejection' });
  });
}

/**
 * Express error middleware. Register BEFORE the final JSON error handler
 * in server/app.js so the error is captured and then still answered as JSON.
 */
export function sentryErrorMiddleware(err, req, _res, next) {
  captureException(err, {
    method: req?.method,
    url: req?.originalUrl || req?.url,
  });
  next(err);
}
