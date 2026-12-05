# Staging deployments

## Target

One Hermes host, one staging container, zero production traffic:

- Image: `chatscream-app:staging-<sha>` (Dockerfile `fullstack` target)
- Container: `chatscream-app-staging`
- Port: `127.0.0.1:18787` only — host-local, **not** on the Caddy
  networks (`apex-contabo_apexnet`, `hermes_internal`), so no public
  route can reach it and it can never be mistaken for production.
- Env: `SENTRY_ENVIRONMENT=staging`, `SENTRY_RELEASE=chatscream@<sha>`

Production (`chatscream-app`, port 8787 behind Caddy) is never touched by
any staging command. If a staging command ever names `chatscream-app`,
stop — that is a bug, not a shortcut.

## Deploy a branch build to staging

On Hermes, from the checkout (`/opt/chatscream` or the branch worktree):

```bash
bash scripts/staging/deploy-staging.sh [--sha <short-sha>] [--dry-run]
bash scripts/staging/smoke-staging.sh   # also run automatically by the deploy script
```

The deploy script builds the image, replaces any previous staging
container, waits for `/api/health`, then runs the smoke test. `--dry-run`
prints every command without building or starting anything.

**Environment file:** staging needs an env file with the production env
*shape* (`STAGING_ENV_FILE`, default `.env.production`). Copy it and
scrub it first: staging must NOT share production OAuth client secrets or
the Stripe live webhook secret. Use test-mode Stripe keys and a throwaway
OAuth client if one exists; if not, leave those vars empty and record
which flows staging therefore cannot exercise.

## Staging smoke test

`scripts/staging/smoke-staging.sh [base-url]` checks, against the staging
container only:

1. `/` serves app HTML (200).
2. `GET /api/health` returns `{"ok":true,...}`.
3. `GET /api/ready` answers (200 or 503 — a 503 is a real answer that
   names a degraded identity store; either way the route must respond).
4. A real WebSocket round-trip: two peers join `/ws/signal/<room>` and a
   message from one arrives at the other.

Exit 0 only when all four pass. The script needs only `curl` and Node 22
(its global WebSocket client); no docker, no repo checkout.

## Checklist before promoting staging to production

- [ ] Staging deployed from the exact SHA being promoted (not "a build
      like it").
- [ ] Smoke test green on that SHA.
- [ ] Load test green against staging at the expected scale
      (`docs/load-testing.md`).
- [ ] No new Sentry issues in the staging environment for that release.
- [ ] Device pass recorded for the release, or explicitly deferred with a
      reason (`docs/device-testing.md`).
- [ ] Rollback target confirmed: the current production image still exists
      locally (`docker images chatscream-app`) and the previous container
      is still kept (`docs/rollback.md`).

Only then deploy to production with the usual rename-swap (see
`docs/rollback.md` for the shape and the deploy notes in
`~/workspace/chatscream-deploy/` for the live history). A staging deploy
is never a production deploy.
