# Error monitoring

## What exists

Two lightweight, dependency-free Sentry-compatible clients (no `@sentry/*`
SDK — the repo previously had none, and adding a heavy SDK was out of
scope for this item):

- **Browser** — `services/sentry.ts`. Already wired before this item:
  global `error` / `unhandledrejection` handlers install on import
  (imported by `index.tsx`), `ErrorBoundary` reports via
  `captureException`, `RTMPSender` and `streamingPipeline` report too.
- **Server** — `server/services/sentry.js` (new in this item). Express
  error middleware in `server/app.js` (registered before the final JSON
  error handler) plus `installGlobalHandlers()` in `server/index.js`
  for uncaught exceptions / unhandled rejections.

Both are **env-gated**: with no DSN set, every call is a no-op and nothing
leaves the host. Local dev and tests never phone home.

## Configuration

No keys in code, ever. Set these in the Hermes container env /
`.env.production` (server) and the Vite build env (browser):

```text
SENTRY_DSN=https://<redacted>@o0.ingest.sentry.io/<project>   # server
VITE_SENTRY_DSN=https://<redacted>@o0.ingest.sentry.io/<project>  # browser
SENTRY_ENVIRONMENT=production          # server; default NODE_ENV
SENTRY_RELEASE=chatscream@<git sha>    # server; default chatscream@<package version>
VITE_SENTRY_RELEASE=chatscream@<sha>   # browser; default chatscream@<app version>
```

The DSN contains a public key, not a secret, but treat it as
configuration anyway: it belongs in env, not in a committed file.
`.env.example` lists the variable names with empty values.

## Release tagging

A Sentry issue is only useful if it names the build that shipped it:

- **CI** sets `VITE_SENTRY_RELEASE` / `SENTRY_RELEASE` to
  `chatscream@${{ github.sha }}` for the build job
  (`.github/workflows/ci.yml`).
- **Staging deploys** set both from the deployed SHA
  (`scripts/staging/deploy-staging.sh`).
- **Production deploys** should do the same from the deployed SHA; the
  deploy scripts that live outside this repo need the two `-e` flags
  added when they are next touched.

## Verifying it works

1. Set a DSN in staging env, deploy to staging.
2. In the staging app, trigger a handled error (or call the server's
   error path) and confirm the event appears in Sentry with
   `environment: staging` and the right `release`.
3. Confirm the no-DSN behaviour: unset the DSN, restart, trigger the same
   error — the app must behave identically, just without a report.
4. Unit coverage: `services/__tests__/sentry.test.ts` (client: disabled
   without DSN, DSN parsing, reporting URL/auth header) and
   `server/services/__tests__/sentry.test.js` (server: disabled without
   DSN, middleware passes errors onward, double-install safe).

## Gaps (honest)

- The **relay-only** mode (`server/relay.js`, `RELAY_ONLY=true`) does not
  install the global handlers — it never imports `server/index.js`.
  If the relay runs standalone, its crashes are not reported. Wiring it
  is a one-line `installGlobalHandlers()` import in `relay.js`, left for
  the relay owner because the relay entrypoint was not in this item's
  scope to change.
- No Sentry account / DSN exists yet for this project (no key was
  supplied). Until one is created and set in the Hermes env, monitoring
  is wired but silent — which is the correct state, not a bug.
- Breadcrumbs / performance tracing are not implemented; the client
  reports exceptions and messages only.
