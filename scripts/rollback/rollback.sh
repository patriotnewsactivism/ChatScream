#!/usr/bin/env bash
# Roll back the live Hermes container to the previous image (item 26).
#
# Live deploy shape (see docs/rollback.md and the deploy notes in
# ~/workspace/chatscream-deploy/): Docker on Hermes, image tagged by commit
# SHA (chatscream-app:<sha>), container chatscream-app on the apexnet +
# hermes_internal networks behind Caddy. A deploy keeps the old container
# renamed as chatscream-app-<sha>-v1, so rollback is: stop the bad one,
# start the kept one, verify health, confirm Caddy still resolves it.
#
#   bash scripts/rollback/rollback.sh [--previous <container-or-image>] [--dry-run]
#
# With no --previous, the script picks the most recently stopped
# chatscream-app-*-v1 container. It REFUSES to run when no previous
# image/container exists — a rollback with nothing to roll back to is a
# redeploy decision, not a script run.
set -u

PREVIOUS="${1:-}"
DRY_RUN=0
PREVIOUS_ARG=""
while [ $# -gt 0 ]; do
  case "$1" in
    --previous) PREVIOUS="$2"; shift 2 ;;
    --dry-run) DRY_RUN=1; shift ;;
    *) echo "unknown arg: $1" >&2; exit 2 ;;
  esac
done

run() {
  if [ "$DRY_RUN" = 1 ]; then echo "[dry-run] $*"; else "$@"; fi
}

LIVE="chatscream-app"
if [ -z "$PREVIOUS" ]; then
  PREVIOUS="$(docker ps -a --filter "name=$LIVE-" --format '{{.Names}} {{.CreatedAt}}' 2>/dev/null | sort -k2 | tail -1 | awk '{print $1}')"
  [ -n "$PREVIOUS" ] || { echo "error: no previous $LIVE-* container found; nothing to roll back to" >&2; exit 1; }
fi
echo "rollback: live=$LIVE previous=$PREVIOUS"

# Resolve what we are starting: a stopped container, or an image tag.
IS_CONTAINER=0
if [ "$DRY_RUN" = 0 ]; then
  docker inspect "$PREVIOUS" >/dev/null 2>&1 && IS_CONTAINER=1
  if [ "$IS_CONTAINER" = 0 ]; then
    docker image inspect "$PREVIOUS" >/dev/null 2>&1 || {
      echo "error: $PREVIOUS is neither a container nor a local image" >&2; exit 1; }
  fi
  docker inspect "$LIVE" >/dev/null 2>&1 || { echo "error: live container $LIVE not found" >&2; exit 1; }
fi

TS="$(date +%Y%m%d-%H%M%S)"
BAD="$LIVE-bad-$TS"
echo "step 1: stop live container, keep it as $BAD for forensics"
run docker stop "$LIVE"
run docker rename "$LIVE" "$BAD"
echo "step 2: start previous"
if [ "$IS_CONTAINER" = 1 ] || [ "$DRY_RUN" = 1 ]; then
  run docker rename "$PREVIOUS" "$LIVE"
  run docker start "$LIVE"
else
  # Previous image only (container was deleted): recreate from the live
  # container's env/networks the same way the deploy scripts do.
  run docker inspect "$BAD" --format '{{range .Config.Env}}{{println .}}{{end}}' > /tmp/chatscream-rollback.env
  run docker create --name "$LIVE" --restart unless-stopped \
    --network apex-contabo_apexnet --env-file /tmp/chatscream-rollback.env "$PREVIOUS"
  run docker network connect hermes_internal "$LIVE"
  run docker start "$LIVE"
fi
echo "step 3: verify health (container-local, then public)"
run sleep 10
if [ "$DRY_RUN" = 0 ]; then
  APEXIP="$(docker inspect "$LIVE" --format '{{index .NetworkSettings.Networks "apex-contabo_apexnet" "IPAddress"}}')"
  curl -fsS --max-time 15 "http://$APEXIP:8787/api/health" || { echo "error: rolled-back container unhealthy — see docs/rollback.md" >&2; exit 1; }
  curl -fsS --max-time 15 "http://$APEXIP:8787/api/ready" || echo "warning: /api/ready not 200 (identity storage may be degraded)"
  curl -fsS --max-time 15 "https://chatscream.live/api/health" | grep -q '"ok":true' \
    && echo "public check: https://chatscream.live/api/health ok" \
    || echo "warning: public health check failed — check Caddy (docs/rollback.md)"
  docker ps --filter "name=$LIVE" --format '{{.Names}} {{.Status}}'
  echo "rollback complete: $LIVE now runs the previous build; bad build kept as $BAD"
  echo "Do NOT delete $BAD for 24h. File the incident note per docs/rollback.md."
fi
