# ChatScream production deployment

Hermes serves the React app, Express API, and WebSockets behind Caddy. The
studio opens at `https://www.chatscream.live` and the API and WebSocket
origin is `https://api.chatscream.live`.

Run the full API through `server/entrypoint.js`. It applies database
migrations on startup. For OAuth callback registration and studio smoke
checks, see [OAuth Setup Guide](ADMIN_OAUTH_SETUP_GUIDE.md).

Before moving traffic to a new app container, check `/api/health`,
`/api/ready`, and `/api/public/capabilities` on the deployed service.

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
## Virtual anchors

Hermes mints a short-lived session token with the Anam API key in its
backend environment. The browser attaches the Anam WebRTC video and audio.
The studio places the video in the program canvas and routes the voice
through the program audio mix. The AI Anchor reads operator-entered scripts.

Choose a scene, open **AI talent → AI Anchor**, and select an available
persona. **Corner** keeps the scene visible and **Solo anchor** fills the
frame. Enter a line and select **Read script aloud**. To speak with the
anchor, select **Turn anchor mic on**. Enable **Share live chat** to send
recent visible viewer comments to Anam as context. Ask the anchor about
those comments aloud. Use **Live Monitor**
in the audio mixer to hear the program audio locally. The studio
uses the same program feed for the preview, local recording and livestream.
Select **Remove** to take the anchor out of the program and release the
Anam session. **AI Co-Host** controls the chat assistant.

The live host already has `ANAM_API_KEY`. Optional overrides use
`ANAM_PERSONA_MARCUS_COLE`, `ANAM_PERSONA_HANK_VANCE`,
`ANAM_PERSONA_VICTORIA_HAYES`, and `ANAM_PERSONA_WTP_REPORTER`.

## Stripe monthly prices

The public monthly tiers are Free, Starter, Creator, Broadcaster,
Professional, and Enterprise. The catalog proposes $0, $5.99, $9.99,
$14.99, $19.99, and $59.99. Set the recurring price IDs on Hermes
after approving the amounts and allowances. Creator and Professional use
the existing `STRIPE_PRICE_CREATOR_999` and `STRIPE_PRICE_PROFESSIONAL`
settings. The other public tiers use `STRIPE_PRICE_STARTER_599`,
`STRIPE_PRICE_BROADCASTER`, and `STRIPE_PRICE_ENTERPRISE_STUDIO`. Keep
the legacy `STRIPE_PRICE_BROADCAST` binding for existing subscribers.
Add the public prices to the Stripe customer portal for plan changes.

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

### ChatScream monthly price rollout

| Tier | USD/month | Billing-server variable |
| --- | ---: | --- |
| Starter | 8 | `STRIPE_PRICE_STARTER_800` |
| Creator | 20 | `STRIPE_PRICE_CREATOR_2000` |
| Broadcaster | 45 | `STRIPE_PRICE_BROADCASTER_4500` |
| Professional | 80 | `STRIPE_PRICE_PROFESSIONAL_8000` |
| Enterprise | Contact us | No self-serve price |

Free remains available. Create four new recurring monthly USD prices in Stripe; do not change existing subscriptions, archive old prices, or remove previous bindings. Deploy the UI and billing server together. Verify the public catalog, the amount and interval on each Stripe Checkout preview (do not pay), the portal's existing subscription options, and the Enterprise contact route. Missing or mismatched prices must not generate new Checkout sessions.
