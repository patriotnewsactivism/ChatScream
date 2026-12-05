#!/usr/bin/env bash
# Staging smoke test (item 26). Hits the staging container's HTTP surface
# plus a real WebSocket signaling round-trip. No docker needed — only the
# base URL. Exit 0 when every check passes.
#
#   bash scripts/staging/smoke-staging.sh [http://127.0.0.1:18787]
set -u
BASE="${1:-http://127.0.0.1:18787}"
FAIL=0

check() { # check <name> <0|1>
  if [ "$2" = 0 ]; then echo "  [pass] $1"; else echo "  [FAIL] $1"; FAIL=1; fi
}

echo "staging smoke: $BASE"
CODE="$(curl -s -o /tmp/chatscream-staging-root.html -w '%{http_code}' --max-time 15 "$BASE/")"
[ "$CODE" = "200" ] && grep -q "ChatScream\|chatscream\|<div id=\"root\"" /tmp/chatscream-staging-root.html
check "root serves app HTML (HTTP $CODE)" $?

curl -fsS --max-time 10 "$BASE/api/health" | grep -q '"ok":true'
check "GET /api/health ok:true" $?

CODE="$(curl -s -o /dev/null -w '%{http_code}' --max-time 10 "$BASE/api/ready")"
[ "$CODE" = "200" ] || [ "$CODE" = "503" ]
check "GET /api/ready answers ($CODE)" $?

# WebSocket signaling round-trip via Node 22's global WebSocket client:
# two peers join one room; a message from peer A must arrive at peer B.
node -e '
const room = "smoke-" + Math.random().toString(36).slice(2);
const base = process.argv[1].replace(/^http/, "ws");
const a = new WebSocket(`${base}/ws/signal/${room}`);
const b = new WebSocket(`${base}/ws/signal/${room}`);
const id = "smoke-" + Date.now();
let opened = 0;
const fail = setTimeout(() => { console.error("ws timeout"); process.exit(1); }, 10000);
b.onmessage = (ev) => {
  try {
    const msg = JSON.parse(String(ev.data));
    if (msg && msg.id === id) { clearTimeout(fail); process.exit(0); }
  } catch {}
};
const maybeSend = () => { if (++opened === 2) a.send(JSON.stringify({ type: "smoke-ping", id })); };
a.onopen = maybeSend; b.onopen = maybeSend;
a.onerror = b.onerror = () => { clearTimeout(fail); process.exit(1); };
' "$BASE"
check "WS /ws/signal relay round-trip" $?

if [ "$FAIL" = 0 ]; then echo "staging smoke: PASS"; else echo "staging smoke: FAIL"; exit 1; fi
