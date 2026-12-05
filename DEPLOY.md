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
