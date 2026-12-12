# ChatScream production deployment

ChatScream uses a split production architecture:

- **Vercel:** Vite/React frontend at `https://www.chatscream.live`
- **Google Cloud Run:** Express API, WebSockets, FFmpeg, OAuth token exchange at `https://api.chatscream.live`
- **Google Secret Manager:** backend OAuth/client secrets
- **Postgres/Neon:** durable users, sessions, reset tokens, and viral-content schema
- **Redis:** optional session cache; Postgres remains the fallback
- **GitHub Actions + Google Workload Identity Federation:** keyless production administration

The frontend must never point API or WebSocket traffic at the Vercel origin. Production uses
`VITE_API_BASE_URL=https://api.chatscream.live`.

## Google Cloud production identity

No downloadable Google service-account key is required. GitHub exchanges its short-lived OIDC token
for the limited service account below:

```text
Workload Identity Provider:
projects/584450564662/locations/global/workloadIdentityPools/chatscream-github/providers/chatscream-main

Service account:
chatscream-cloud-ops@chat-scream.iam.gserviceaccount.com

Control/OAuth project:
chat-scream (584450564662)

Production Cloud Run project:
chatscream (288776423417)

Service / region:
chatscream-backend / us-central1
```

Do not recreate `GCP_SA_KEY`. The old static-key deployment path has been retired.

## Phone/manual deployment

Use **Deploy backend to Cloud Run** in GitHub Actions, type `deploy`, and run the workflow. It:

1. authenticates to Google with short-lived OIDC;
2. builds the Dockerfile `backend` target;
3. pushes the image to Artifact Registry;
4. deploys `chatscream-backend`;
5. verifies `/api/health`, `/api/ready`, and the YouTube destination callback.

## Chat-driven cloud operations

`ops/control-plane/request.json` is the command queue for the allowlisted **Cloud Ops Controller**.
A request committed to `main` authenticates to Google using OIDC, performs the approved action, and
writes a sanitized result to `ops/control-plane/result.json`. Secret values and raw Cloud Run logs
are never written to the public repository.

Supported actions:

- `status`
- `health_check`
- `oauth_verify`
- `secret_audit`
- `cost_guard`
- `restart_backend`
- `set_traffic_latest`
- `deploy_backend`

The production controller runs only from `main`; pull-request workflows must not receive
`id-token: write`.

## Database migrations

The backend runs versioned, advisory-locked migrations during startup before accepting traffic. A
failed migration prevents the Cloud Run revision from becoming ready.

For manual validation:

```bash
npm run db:migrate
npm run db:verify
```

Both commands require `POSTGRES_URL` (or `DATABASE_URL`). Set `POSTGRES_SSL=true` where required.
`npm run migrate:users` is only for importing the legacy `server/data/runtime.json` source.

## OAuth configuration

Google account sign-in and YouTube destination OAuth use separate credential pairs.

Cloud Run contains the public IDs as normal environment variables:

```text
GOOGLE_CLIENT_ID
YOUTUBE_CLIENT_ID
```

Their matching secrets are Secret Manager references:

```text
GOOGLE_CLIENT_SECRET  -> chatscream-google-client-secret
YOUTUBE_CLIENT_SECRET -> chatscream-youtube-client-secret
```

Client secrets must never be placed in Vercel `VITE_*` variables or committed to GitHub.

The YouTube destination callback is:

```text
https://api.chatscream.live/api/auth/oauth/google/callback
```

The frontend callback page is:

```text
https://www.chatscream.live/oauth/callback
```

## Production verification

After a deployment verify:

- `GET https://api.chatscream.live/api/health`
- `GET https://api.chatscream.live/api/ready`
- `GET https://api.chatscream.live/api/public/capabilities`
- Google sign-in uses the dedicated Google credential pair.
- YouTube connection uses the dedicated YouTube credential pair.
- Facebook quick-connect is enabled only when its backend credentials and permissions are valid.
- A short private stream reaches each provider before a public event.

## Where production env actually lives (verified 2026-12-11)

The live app is the `chatscream-app` container on Hermes (`vmi3632978`,
144.126.142.194), reached through Caddy. `www` and `api.chatscream.live`
both resolve there, so there is no Cloud Run hop in the serving path.

- Env file: `/opt/chatscream/infrastructure/hermes/.env`
  (mode 600, `hermes:hermes`). The container has **no mounts**, so its
  environment is baked in at creation from that file.
- Container: `chatscream-app`, image tagged with the deployed git SHA,
  network `apex-contabo_apexnet`, no published ports (Caddy proxies in).
- `docker restart` does **not** reload the env file. Only a recreate
  does (`docker run --env-file ...` or `docker compose up -d
  --force-recreate`). Editing the file without recreating changes
  nothing the running process can see.

Two traps worth knowing:

- `/home/hermes/studio.env` is **not** this app's env file. It belongs to
  the older `studio` container and holds a different, shorter
  `OPENROUTER_API_KEY` (23 chars, not a key). Do not copy from it.
- `docker exec` into `chatscream-app` has no `curl`. Test provider calls
  from the host, or from a throwaway `docker run --rm --env-file ...`
  using the same image.

Verify a change without disturbing the live container:

```bash
docker run --rm --env-file /opt/chatscream/infrastructure/hermes/.env \
  chatscream-app:<sha> sh -lc 'for k in OPENROUTER_API_KEY ANAM_API_KEY; do \
  v=$(printenv $k); echo "$k ${#v}"; done'
```

## Hermes broadcast worker (Assembly Bible Phase 4, item 15)

> Deviation from the split architecture above, recorded here deliberately:
> the live ChatScream deployment is Hermes-only (144.126.142.194). No Cloud
> Run, AWS, or Vercel resources are provisioned for broadcasting. The
> "cloud" in cloud production means "a server-side compositor job on
> Hermes", not a public-cloud worker. The Cloud Run / external provider
> code paths remain in the repo as fallbacks; the deployed provider is
> Hermes (`WORKER_PROVIDER=hermes`).

Three broadcast modes (see `services/broadcastModes.ts` and
`GET /api/broadcast-v1/modes`):

- **Local production** — the phone creates the program feed; the relay
  (`server/relay.js`, `RELAY_ONLY=true`) distributes it to the selected
  platforms. Unchanged from before.
- **Cloud production** — cameras and media feed a worker-hosted compositor
  on Hermes; the phone becomes a remote directing interface. The API
  starts a worker job (`POST /api/broadcast-v1/projects/:id/start`), binds
  the director room to the cloud session id, and forwards the phone's
  cloud commands (`standby`, `playlist-next`, `switch-source`) to the
  worker. Worker jobs run FFmpeg on Hermes
  (`server/commercial/hermesWorkerJobs.js`).
- **Automated broadcasting** — a schedule's playlist runs on the worker
  with no phone or computer connected. Schedules live in the durable
  broadcast store (`server/data/broadcast/broadcast-state.json`, 0600)
  and are fired by the scheduler tick loop inside the API process
  (`server/commercial/broadcastScheduler.js`).

### Disconnect fallback

The worker is a server-side process, so a director phone disconnecting
never stops playback — cloud-hosted media keeps playing. If the
disconnected phone was also the only camera (browser-ingest source), the
worker swaps the FFmpeg input to a server-generated standby slate after a
short grace period (`HERMES_INGEST_GRACE_MS`, default 3000) and swaps back
when ingest resumes.

### Running it on Hermes

Two processes, both under systemd (see `chatscream.service` and
`chatscream-worker.service`):

```bash
# 1. The API (existing service) — needs in .env.production:
#    WORKER_PROVIDER=hermes
#    HERMES_WORKER_URL=http://127.0.0.1:8788
#    HERMES_WORKER_API_TOKEN=<same token as the worker>
# 2. The worker (new service):
sudo systemctl enable --now chatscream-worker
```

Worker entrypoint: `node server/hermes-worker.js`. It refuses to start
without `HERMES_WORKER_API_TOKEN`. Health: `GET http://127.0.0.1:8788/health`.
Verify end to end before trusting a broadcast: `GET /api/broadcast-v1/worker-health`
(authenticated) must report `{ "provider": "hermes", "configured": true, "healthy": true }`,
then start a cloud broadcast from a project and confirm the worker job reaches
`running`.

### Limits (known, not yet proven live)

- No live RTMP delivery proof: no platform stream key was available in the
  build environment, so worker output was validated to local files only
  (`file:` destinations, validation mode). The first real RTMP broadcast
  from Hermes is still owed.
- No live phone/camera proof: browser ingest was validated with a WebSocket
  client feeding bytes, not a real phone MediaRecorder stream.
- A worker restart loses running jobs (in-memory job state). The durable
  project/schedule state survives; the API reconciles finished cloud
  sessions via `/api/cloud-v2/status`.
- Automated schedules store destination stream keys at rest on Hermes
  (required — no client is connected at fire time). The schedule file is
  0600 in a 0700 directory, the same trust boundary as
  `server/data/runtime.json`.

## Item 25 — UX completion + backend administration (Phase 7)

New pages: `/account` (password recovery, sessions, MFA), `/subscription`
(plan, quotas, invoices, cancel), `/team` (owner/producer/director/guest),
`/support` (diagnostics + support requests), `/privacy` (data export,
retention, account deletion), `/docs` (tutorials, troubleshooting, keyboard
shortcuts, developer API). The studio onboarding tour is mounted in the
studio and replayable from the dashboard. `App.tsx` was split into
`components/studio/*` (header, stage, workspace, tabs, modals) with no
behavior change. All of it runs on the existing Hermes API process
(`server/item25.js`, mounted at `/api`); no new Cloud Run/AWS/GCP paths.

Honest limits / deviations:

- MFA is TOTP setup/verify/disable only. The login endpoint does **not**
  yet challenge for a code, so enabling MFA does not gate sign-in. Wiring
  the challenge into `POST /api/auth/login` is still owed; the Account
  page says this plainly.
- Team invites only work for people who already have an account; there is
  no invite-email provider, so inviting an unknown email returns an error
  explaining that instead of pretending an invite was sent.
- Sessions live 1 hour and carry no device metadata, so the session list
  shows a token preview + expiry, not a device name.
- Localization is scaffolding: English is the only complete locale and the
  only one the switcher offers. No machine-translated copy ships as a
  locale.
- Support requests persist to `server/data/support-requests.json` on
  Hermes (same trust boundary as other `server/data` files).
- Recording retention override can only shorten retention below the plan
  default, never extend it; enforced at prune time in
  `api/recordings.js` via `server/services/recordingPolicy.js`.
- Password-recovery and MFA flows are unit/integration tested in-process
  but untested against a live mail provider; no real multi-user team has
  been exercised live.
## Subscription pricing (Assembly Bible Phase 5, item 21)

Single source of truth: `shared/planCatalog.js` (plain ESM JS, imported
by the Node server and the Vite client). The pricing page (`/pricing`),
the landing-page pricing section, checkout, the webhook and the quota
endpoint all read it; tier copy is not duplicated anywhere.

Purchasable tiers (PROPOSED launch prices — not a validated
profitability forecast): Free $0, Creator $9.99, Professional $19.99,
Broadcast $59.99. Cloud hours and storage are finite on every tier;
nothing promises unlimited cloud resources. Allowances reuse the only
cost-grounded numbers in the repo (the PRICING_MIGRATION_NOTES.md
ladder: 3/5/8 destinations, 2/8/20 cloud hours, 25/100/250 GB storage).

### Spec deviations — read before merging

- The item 21 board spec's four tiers REPLACE the previously approved
  five-tier catalog (Free/Starter $19/Creator $39/Pro $79/Business $149
  in PRICING_MIGRATION_NOTES.md). The old tiers are kept as
  grandfathered, non-purchasable entries in the catalog so existing
  subscribers keep their exact entitlements and the webhook keeps
  resolving their price IDs — but new signups can no longer buy them.
  If Matthew wants the $19/$39/$79/$149 ladder to stay on sale, this
  item must be reworked, not just reverted.
- Free drops from 2 simultaneous destinations (previous code) to 1
  (spec: "Single destination"). Existing free users lose a destination
  when this ships — confirm that is intended before merging.
- The legacy $39 tier and the new $9.99 tier are both called "Creator".
  Legacy entries are labelled "Creator (legacy)" etc. in the catalog so
  a dashboard never shows two different plans under one name.
- No Stripe price IDs exist yet for the new tiers. Create the products
  in the existing Stripe account (create nothing new on Stripe) and set
  `STRIPE_PRICE_CREATOR_999`, `STRIPE_PRICE_PROFESSIONAL`,
  `STRIPE_PRICE_BROADCAST` (server) plus the `VITE_STRIPE_*` mirrors
  (client). Until then the pricing page shows "Not on sale yet" and
  checkout refuses the tier with 400. No live Stripe proof exists for
  this item: no real price IDs, no live checkout, no live webhook
  delivery for the new tiers.
- Overages: there is no overage billing yet (PRICING_MIGRATION_NOTES.md
  already lists it as follow-up work). Hitting the included cloud-hour
  allowance blocks further cloud use with an upgrade prompt.

### Enforcement notes

- Server-side checks live in `server/services/planLimits.js`
  (`checkLimit`, `requireLimit`, `requireFeature`, `planLimitError`
  with code `UPGRADE_REQUIRED`, HTTP 402). Wired call sites: the RTMP
  relay (destinations, via the catalog), the cloud-hours ledger
  (`server/commercial/cloudUsage.js`), DVR quotas/retention
  (`server/services/recordingPolicy.js`), and the cloud-streaming
  status endpoint (`server/app.js`).
- Saved scenes, remote cameras and team seats have server check
  functions but no server route persists them yet (scenes live in the
  client; guest invites are stateless HMAC tokens), so there is no
  server-side counter to enforce against. The quota endpoint
  (`GET /api/billing/usage`) reports those counts from client-supplied
  query params as display data only. When a server scene/team route
  lands, it must call `requireLimit` before writing.
- `GET /api/billing/plans` (public) returns the purchasable catalog
  with server-resolved `checkoutReady`; `GET /api/billing/usage`
  (authed) returns the quota snapshot the dashboard renders (item 25
  owns the quota display UI).
- Hermes only. No Cloud Run / AWS / GCP paths were added or changed
  by this item.
## AI broadcast producer (Assembly Bible Phase 6, item 22)

> Deviation from the split architecture above, recorded here deliberately:
> the AI producer is client-side only and Hermes-only. It makes no Cloud
> Run, AWS, or Vercel calls and wires no live LLM provider. The heuristic
> detectors run locally in the browser; model suggestions and translation
> go through the provider seam (`services/aiProducer/providers.ts`),
> which ships with only two providers: `none` (default — model features
> report disabled, heuristics keep working) and `mock` (deterministic,
> offline, for tests and development). A real provider must be added
> server-side (keys never in a client bundle; see `server/ai.js` and
> `services/aiClient.ts` for the existing server-side AI routes) — that
> wiring is live work still owed, as is the App.tsx integration of
> `useAIProducer` + `AIProducerPanel` (the hook and panel are built and
> tested; the coordinator places them in the studio UI).

Safety properties, enforced in `services/aiProducer/engine.ts` and
covered by tests: every AI action is declared in the registry with a
permission scope and a sensitivity flag; sensitive (on-air) actions never
execute automatically and need a manual approval of that specific queued
item every time; an approval is one-shot and expires after 5 minutes;
non-sensitive actions auto-execute only when the capability holds the
`act` permission and has auto-execute on. Co-host feeds are proposed
only when authorised; the avatar feed itself is item 23's work, which
registers into `services/aiProducer/coHost.ts`.
## Virtual anchors / AI avatars (Assembly Bible Phase 6, item 23)

> Hermes-only, as above: no Cloud Run / AWS / GCP path is added or used
> for avatars. Anam and LiveKit are external media services reached
> from the Hermes API server-side (session/token minting), never from a
> public-cloud worker, and no provider credentials ever enter the client
> bundle.

What shipped: a generic `avatar` source type in the registry
(`avatar:<personaId>`, deterministic like `guest:<guestId>`), a provider
adapter interface with a mock provider and an Anam stub, built-in
personas Hank Vance and Marcus Cole, virtual-studio layouts (solo / duo /
interview / grid), script feed into the teleprompter, per-avatar mixer
channels (`avatar:<personaId>`), and `AvatarStudioPanel`. Avatar sources
flow through the compositor like guest cameras and degrade to nothing
(rather than a dead frame) when their feed is absent.

Deviations / still owed (honest, not hidden):

- No live Anam feed: the Anam adapter mints a session token only once a
  server-side endpoint exists (`ANAM_SESSION_ENDPOINT`, see
  `.env.example`); no such route exists yet, so Anam reports
  not-configured and the studio runs the mock feed. The Anam API key
  stays server-side; there is no client-side key handling at all.
- No LiveKit media attach: there is no `livekit-client` dependency and
  no room-token endpoint. `validateLiveKitFeedDescriptor` fails closed
  on a bad descriptor; a real LiveKit adapter is owed work.
- No TURN provisioned (pre-existing, item 9): WebRTC avatar feeds share
  the guest-camera STUN-only fallback until TURN is configured.
- App.tsx wiring is owed to the integrator: `AvatarStudioPanel` is built
  and tested, and `CanvasCompositor` (`avatarStreams` prop) plus
  `useAudioPipeline` (`avatarStreams`, `setAvatarVolume/Muted/Solo`)
  already accept avatar feeds — but no avatar state or panel mount
  exists in App.tsx yet, so no avatar is on air from this change alone.
- No real avatar has been on air: the mock feed is a canvas placeholder
  in a browser and a connected-but-mediatess session in tests.

## Journalism workspace (Assembly Bible Phase 6, item 24)

Hermes-only. The journalism package adds no cloud provider paths: source
documents, the unedited archive, redacted exports and research notes all
live on the Hermes host disk, under `server/data/`:

- `server/data/journalism-docs/<caseId>/` — uploaded source documents
  (never served from the public `/uploads` static mount; owner-only via
  `GET /api/journalism/cases/:id/documents/:docId/content`).
- `server/data/journalism-archive/<recordingId>/` — preserved originals
  (read-only `original.<ext>` + `manifest.json` with the SHA-256 hash).
- `server/data/journalism-exports/` — clips and redacted exports (new
  files; the preserved original is never modified).
- `server/data/runtime.json` → `journalism` — cases, documents,
  highlights, markers, timeline events, transcript chunks, protected
  notes and redaction records. Local-first, the same pattern as the
  media library / schedules / scenes: Postgres holds identity only.

API: `/api/journalism/*` behind `requireAuth` (mounted in
`server/app.js`). Redaction requires ffmpeg on PATH (the Hermes host
already runs FFmpeg for the RTMP relay); when ffmpeg is missing the
redact endpoint returns 501 rather than shipping an unredacted file.
Every redaction writes an `journalism.redaction` audit entry (actor,
recording, region labels, timestamp) to the item 18 audit log.

### Deviations / limits (honest record)

- No Drizzle/Postgres tables were added for journalism records: the
  codebase persists only identity in Postgres; everything else
  (media, schedules, scenes) is runtime.json. Adding unread tables
  would be dead code. If journalism data must survive a host-disk
  loss, back up `server/data/` — same as the media library today.
- PDF source documents are stored and viewable but cannot be
  highlighted: the codebase has no PDF text extractor. Highlighting
  is text-document only; the UI says so.
- Transcripts come from live captions only (item 13's limitation
  stands): there is no background retention sweep and no speech
  recognition over archived recordings.
- Redacted exports are MP4/H.264/AAC via ffmpeg drawbox; the visual
  region editor works in fractional frame coordinates, not on a live
  video preview.
- No live end-to-end proof: no real document set, no real recording
  file and no live broadcast were exercised against this package in
  the build environment. The flows are covered by unit + router
  tests with a fake ffmpeg runner.
