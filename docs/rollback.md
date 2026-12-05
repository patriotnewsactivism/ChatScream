# Rollback runbook

## When to roll back

- `/api/health` or `/` fails after a deploy and does not recover within
  5 minutes.
- A new Sentry release shows a crash spike (error rate clearly above the
  previous release's baseline).
- A deploy breaks sign-in, go-live, or payments and there is no forward
  fix within the hour.

Rollback is the default when in doubt. A forward fix can ship after the
site is healthy again; debugging on a broken production site is not a plan.

## How production actually deploys (so the rollback matches it)

Hermes-only Docker, matching the live history (deploy notes in
`~/workspace/chatscream-deploy/`, latest `DEPLOYED-fe5495d-NOTE.md`):

- Image tagged by commit SHA: `chatscream-app:<sha>`, Dockerfile
  `fullstack` target, container `chatscream-app`.
- Networks `apex-contabo_apexnet` + `hermes_internal`; Caddy
  (`apex-contabo-caddy-1`) reverse-proxies `chatscream-app:8787`.
- A deploy keeps the old container, renamed
  `chatscream-app-<sha>-v1` (e.g. `chatscream-app-b07da90-v1`), and the old
  image stays local. That kept container + image **is** the rollback target.

**Spec deviation, recorded honestly:** the repo's `DEPLOY.md` still
describes the old split architecture (Vercel frontend + Google Cloud Run
backend + Secret Manager). That is not how the site runs anymore — it runs
on Hermes as above — and this runbook follows the live Hermes shape, not
`DEPLOY.md`. Updating `DEPLOY.md` to the Hermes reality is a separate
cleanup; do not follow its Cloud Run steps for a rollback.

## Procedure

```bash
# On Hermes. Dry-run first to see the plan:
bash scripts/rollback/rollback.sh --dry-run
# Then run it (no --previous = most recent kept chatscream-app-*-v1):
bash scripts/rollback/rollback.sh
# Or name the target explicitly:
bash scripts/rollback/rollback.sh --previous chatscream-app-b07da90-v1
# or: bash scripts/rollback/rollback.sh --previous chatscream-app:b07da90
```

The script: stops the bad container (renamed `chatscream-app-bad-<ts>`
and kept for forensics), starts the previous container/image as
`chatscream-app`, then verifies container-local `/api/health` and
`/api/ready` plus public `https://chatscream.live/api/health`.

## If the script refuses

- **"no previous container found"** — nothing was kept (or it was
  deleted). Do not improvise: redeploy the last known-good SHA with the
  normal deploy path instead, and treat the missing kept container as a
  process failure to fix.
- **"rolled-back container unhealthy"** — the previous build does not
  come up either. Check `docker logs chatscream-app`, check Postgres/Redis
  reachability from the container, and check whether the failure is in
  shared state (database, env) rather than the image. Rolling back again
  to an older image is the next step, not editing the live container.
- **Public health fails but container-local passes** — Caddy, not the app.
  Check `docker exec apex-contabo-caddy-1 getent hosts chatscream-app`
  resolves, and `docker logs apex-contabo-caddy-1`.

## After a rollback

1. Keep the bad container (`chatscream-app-bad-<ts>`) for 24 hours. Do not
   delete it the same night.
2. Verify in a browser: `https://chatscream.live/` loads, sign-in works.
3. Write the incident note: what broke, which SHA went out, which SHA came
   back, what the trigger was. Link it from the release notes.
4. The bad SHA does not go out again until the fix is staged and green
   (`docs/staging.md`).
5. Fix the retention gap if the rollback target was missing: every deploy
   must keep the previous container + image.
