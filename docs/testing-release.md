# Testing and release infrastructure (Assembly Bible item 26)

What this item established, where it lives, and what is still unproven.

## Automated media tests

- **In-memory harness** — `tests/media/fixtures.ts`: synthesised PCM tones
  (sine / silence / deterministic noise), WAV encoding, raw RGBA frames
  (solid / gradient / checkerboard / color bars), frame diff + alpha-blend
  math matching the 2D compositor path. No binary media is committed.
- **Tests** — `tests/media/media-harness.test.ts` (tone frequency recovery,
  RMS/peak/silence/clipping, WAV round-trip, frame patterns, compositing).
- **Real containers** — `scripts/generate-media-fixtures.mjs` uses a local
  ffmpeg to write tone/silence/testsrc/color-bars into a scratch dir
  (default `/tmp/chatscream-media-fixtures`, never into git) plus a
  manifest; `tests/media/ffmpeg-fixtures.test.ts` probes them with ffprobe
  and decodes the tone back through the harness analysis. Skipped when
  ffmpeg is absent.
- **Not covered:** full canvas compositor rendering (needs a real canvas;
  the blend math is pinned, the pixels are not), RTMP ingest / FFmpeg
  encode throughput (see load testing).

## Physical-device testing

- `docs/device-testing.md` — 5-device matrix (Pixel 7/8, Galaxy S23/A54,
  OnePlus 11; API 33–35), 10-step manual checklist, result format.
- `scripts/device-test/adb-smoke.sh` — install/launch/crash-check via adb,
  writes `result.json` + screenshot + logcat + dumpsys.
- `scripts/device-test/validate-result.mjs` +
  `device-result.schema.json` — the result record format, with
  `record-result.mjs` as the CLI validator.
- `tests/device/device-matrix.test.ts` — matrix coverage + validator rules.
- **Status: NOT executed.** No Android SDK or hardware in this environment.
  The first real pass is owed on a machine with a device attached.

## Continuous integration

`.github/workflows/ci.yml` now runs, on push/PR to `main`:

1. Lint, explicit typecheck, full Vitest suite (including the new media,
   device, load, and Sentry tests).
2. Production build with `SENTRY_RELEASE=chatscream@${{ github.sha }}`.
3. Playwright e2e — `chromium` + `Mobile Chrome` (Pixel 5 emulation)
   projects, against the preview server.

**Push constraint:** the GitHub push-files connector cannot push workflow
files (no workflow scope — any batch containing `.github/workflows/ci.yml`
403s). The workflow change is committed locally on the item branch and
**held back from the push**; it must be pushed via real git by the
coordinator/parent. Do not treat CI as updated until that file lands.

## Staging deployments

- `scripts/staging/deploy-staging.sh` — builds `chatscream-app:staging-<sha>`
  and runs it as `chatscream-app-staging` on `127.0.0.1:18787` only
  (host-local, never on Caddy networks, never touches production).
- `scripts/staging/smoke-staging.sh` — root HTML + `/api/health` +
  `/api/ready` + a real WebSocket signaling round-trip.
- `docs/staging.md` — procedure, env-scrub rule, promotion checklist.
- **Status: NOT executed.** No staging container has been deployed yet.

## Error monitoring

- `docs/error-monitoring.md` — full write-up.
- Browser client (`services/sentry.ts`) verified wired; release tagging via
  `VITE_SENTRY_RELEASE` added, with `isSentryEnabled()` /
  `getSentryRelease()` exports.
- Server client (`server/services/sentry.js`) added: Express error
  middleware in `server/app.js`, global handlers in `server/index.js`.
  Env-gated, no keys in code.
- Tests: `services/__tests__/sentry.test.ts`,
  `server/services/__tests__/sentry.test.js`.
- **Gap:** no Sentry DSN exists yet for this project, and relay-only mode
  (`server/relay.js`) doesn't install the handlers. Both recorded in
  `docs/error-monitoring.md`.

## Load testing

- `scripts/load/ws-load.mjs` — N concurrent `/ws/signal` connections,
  connect latency + relayed round-trip, threshold-gated exit code.
- `scripts/load/http-load.mjs` — concurrent `/api/health` load.
- `scripts/load/load-config.mjs` — thresholds (connect p95 < 2000 ms,
  round-trip p95 < 500 ms, HTTP p95 < 500 ms, failure rate < 1%).
- `tests/load/load-thresholds.test.ts` — evaluation boundaries.
- `docs/load-testing.md` — staging-only rule, scale table.
- **Status: NOT executed at scale.** No run against staging yet.

## Rollback

- `scripts/rollback/rollback.sh` — stops the bad container (kept as
  `chatscream-app-bad-<ts>`), restarts the kept previous container/image
  as `chatscream-app`, verifies container-local + public health.
- `docs/rollback.md` — when to roll back, the live Hermes deploy shape,
  failure branches, post-rollback steps. Records the deviation that
  `DEPLOY.md` still describes the retired Vercel/Cloud Run split while the
  site actually runs on Hermes Docker.

## Scripts

```bash
npm run test:media        # vitest run tests/media
npm run test:device       # vitest run tests/device tests/load
npm run load:ws           # node scripts/load/ws-load.mjs (staging default)
npm run load:http         # node scripts/load/http-load.mjs (staging default)
npm run staging:smoke     # bash scripts/staging/smoke-staging.sh
node scripts/generate-media-fixtures.mjs [--out-dir DIR]
bash scripts/device-test/adb-smoke.sh --apk <apk> [--dry-run]
bash scripts/rollback/rollback.sh [--dry-run]
```

New shell scripts are syntax-checked by
`tests/ops/scripts-syntax.test.ts` (`bash -n` + `node --check`).
