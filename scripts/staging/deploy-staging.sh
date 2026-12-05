#!/usr/bin/env bash
# Deploy a branch build to the Hermes STAGING container (item 26).
#
#   bash scripts/staging/deploy-staging.sh [--sha <sha>] [--dry-run]
#
# Builds image chatscream-app:staging-<sha> (fullstack target) from the
# current checkout and runs it as container chatscream-app-staging on
# 127.0.0.1:18787 only — host-local, NOT on the Caddy networks, so it can
# never receive production traffic. Production (chatscream-app) is never
# touched. Run from /opt/chatscream on Hermes, or any checkout with the
# Dockerfile and a docker daemon.
#
# After deploy, run: bash scripts/staging/smoke-staging.sh
set -u

SHA="$(git rev-parse --short HEAD 2>/dev/null || echo unknown)"
DRY_RUN=0
while [ $# -gt 0 ]; do
  case "$1" in
    --sha) SHA="$2"; shift 2 ;;
    --dry-run) DRY_RUN=1; shift ;;
    *) echo "unknown arg: $1" >&2; exit 2 ;;
  esac
done

IMAGE="chatscream-app:staging-$SHA"
CONTAINER="chatscream-app-staging"
PORT="18787"
ENV_FILE="${STAGING_ENV_FILE:-.env.production}"

run() {
  if [ "$DRY_RUN" = 1 ]; then echo "[dry-run] $*"; else "$@"; fi
}

echo "staging deploy: image $IMAGE container $CONTAINER port $PORT (sha $SHA)"
if [ ! -f Dockerfile ]; then echo "error: run from the repo root (Dockerfile not found)" >&2; exit 2; fi
if [ "$DRY_RUN" = 0 ] && [ ! -f "$ENV_FILE" ]; then
  echo "error: env file not found: $ENV_FILE (set STAGING_ENV_FILE to override)" >&2
  echo "Staging must reuse the production env shape but MUST NOT share" >&2
  echo "production secrets for OAuth/Stripe webhooks; copy and scrub first." >&2
  exit 2
fi

run docker build --target fullstack -t "$IMAGE" \
  --build-arg "VITE_SENTRY_RELEASE=chatscream@$SHA" .
if [ "$DRY_RUN" = 1 ]; then
  run docker rm -f "$CONTAINER"
  run docker run -d --name "$CONTAINER" --restart unless-stopped \
    -p "127.0.0.1:$PORT:8787" --env-file "$ENV_FILE" \
    -e "SENTRY_RELEASE=chatscream@$SHA" -e "SENTRY_ENVIRONMENT=staging" "$IMAGE"
  run bash scripts/staging/smoke-staging.sh "http://127.0.0.1:$PORT"
  echo "[dry-run] staging deploy plan printed; nothing built or started."
  exit 0
fi

docker rm -f "$CONTAINER" >/dev/null 2>&1 || true
docker run -d --name "$CONTAINER" --restart unless-stopped \
  -p "127.0.0.1:$PORT:8787" --env-file "$ENV_FILE" \
  -e "SENTRY_RELEASE=chatscream@$SHA" -e "SENTRY_ENVIRONMENT=staging" "$IMAGE"

echo "waiting for health on 127.0.0.1:$PORT ..."
for i in $(seq 1 30); do
  if curl -fsS --max-time 5 "http://127.0.0.1:$PORT/api/health" >/dev/null 2>&1; then
    echo "staging healthy after ${i}0s-ish checks"
    break
  fi
  sleep 2
  if [ "$i" = 30 ]; then
    echo "error: staging did not become healthy; logs:" >&2
    docker logs --tail 50 "$CONTAINER" >&2
    exit 1
  fi
done
bash scripts/staging/smoke-staging.sh "http://127.0.0.1:$PORT"
