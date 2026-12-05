#!/usr/bin/env bash
# Physical-device smoke test for the ChatScream Android app (item 26).
#
# Requires: adb on PATH and one Android device attached (USB or emulator).
# There is NO Android SDK or hardware in the CI/dev VM, so this script is
# a procedure + automation for a human-run device pass, not something CI
# executes. See docs/device-testing.md.
#
#   bash scripts/device-test/adb-smoke.sh --apk path/to/app-debug.apk [--out-dir DIR] [--serial SERIAL]
#   bash scripts/device-test/adb-smoke.sh --dry-run   # validates args/env only, no device needed
#
# Outputs in the out dir: result.json (schemaVersion 1, see
# device-result.schema.json), screenshot.png, logcat.txt, dumpsys.txt.
# Exit 0 only when the device is reachable, the app installs + launches,
# and no FATAL crash line appears in logcat during the pass.
set -u

APK=""
OUT_DIR="device-test-out"
SERIAL=""
DRY_RUN=0
while [ $# -gt 0 ]; do
  case "$1" in
    --apk) APK="$2"; shift 2 ;;
    --out-dir) OUT_DIR="$2"; shift 2 ;;
    --serial) SERIAL="$2"; shift 2 ;;
    --dry-run) DRY_RUN=1; shift ;;
    *) echo "unknown arg: $1" >&2; exit 2 ;;
  esac
done

APP_ID="com.chatscream.studio"
ACTIVITY="$APP_ID/.MainActivity"

if [ "$DRY_RUN" = 1 ]; then
  echo "dry-run: arg parsing OK (apk=$APK out-dir=$OUT_DIR serial=$SERIAL)"
  command -v adb >/dev/null 2>&1 || echo "dry-run note: adb is not on PATH on this machine"
  exit 0
fi

[ -n "$APK" ] || { echo "error: --apk is required" >&2; exit 2; }
[ -f "$APK" ] || { echo "error: apk not found: $APK" >&2; exit 2; }
command -v adb >/dev/null 2>&1 || { echo "error: adb is not on PATH — install platform-tools" >&2; exit 2; }

ADB="adb"
[ -n "$SERIAL" ] && ADB="adb -s $SERIAL"
if ! $ADB get-state >/dev/null 2>&1; then
  echo "error: no Android device reachable via adb" >&2
  $ADB devices
  exit 1
fi

mkdir -p "$OUT_DIR"
RUN_ID="$(date +%Y-%m-%d)-$(hostname)-01"
VENDOR="$($ADB shell getprop ro.product.manufacturer 2>/dev/null | tr -d '\r')"
MODEL="$($ADB shell getprop ro.product.model 2>/dev/null | tr -d '\r')"
API_LEVEL="$($ADB shell getprop ro.build.version.sdk 2>/dev/null | tr -d '\r')"
ANDROID="$($ADB shell getprop ro.build.version.release 2>/dev/null | tr -d '\r')"
SERIAL_ID="$($ADB get-serialno 2>/dev/null | tr -d '\r')"
echo "device: $VENDOR $MODEL (API $API_LEVEL, Android $ANDROID, $SERIAL_ID)"

FAIL=0
check() { # check <id> <0|1> <detail>
  if [ "$2" = 0 ]; then STATUS="pass"; else STATUS="fail"; FAIL=1; fi
  echo "  [$STATUS] $1 $3"
  printf '%s' "$STATUS" > "$OUT_DIR/.check-$1"
}

$ADB logcat -c
echo "== install =="
$ADB install -r "$APK" >/dev/null 2>&1
check install $? ""
echo "== launch =="
$ADB shell am start -n "$ACTIVITY" >/dev/null 2>&1
sleep 5
FOCUSED="$($ADB shell dumpsys window windows 2>/dev/null | grep -m1 mCurrentFocus | tr -d '\r')"
case "$FOCUSED" in *"$APP_ID"*) check launch 0 "" ;; *) check launch 1 "focus: $FOCUSED" ;; esac
echo "== capture =="
$ADB shell screencap -p "/sdcard/chatscream-smoke.png" >/dev/null 2>&1
$ADB pull "/sdcard/chatscream-smoke.png" "$OUT_DIR/screenshot.png" >/dev/null 2>&1
$ADB shell dumpsys package "$APP_ID" > "$OUT_DIR/dumpsys.txt" 2>&1
$ADB logcat -d > "$OUT_DIR/logcat.txt" 2>&1
if grep -q "FATAL EXCEPTION.*$APP_ID\|AndroidRuntime.*$APP_ID" "$OUT_DIR/logcat.txt"; then
  check crash 1 "FATAL line in logcat for $APP_ID"
else
  check crash 0 ""
fi
# The remaining checklist items (camera preview, mic level, go-live, chat
# overlay, scream alert, background/foreground, rotation, battery/thermal)
# need a human driving the app; record them as not-run here.
python3 - "$OUT_DIR" "$RUN_ID" "$VENDOR" "$MODEL" "$API_LEVEL" "$ANDROID" "$SERIAL_ID" "$FAIL" <<'PYEOF'
import json, pathlib, sys, datetime
out, run_id, vendor, model, api, android, serial, failed = sys.argv[1:9]
def status(name):
    p = pathlib.Path(out) / f".check-{name}"
    return p.read_text() if p.exists() else "not-run"
checks = [
    {"id": "install", "status": status("install")},
    {"id": "launch", "status": status("launch")},
    {"id": "camera-preview", "status": "not-run", "detail": "needs a human driving the app"},
    {"id": "mic-level", "status": "not-run", "detail": "needs a human driving the app"},
    {"id": "go-live", "status": "not-run", "detail": "needs a human driving the app"},
    {"id": "chat-overlay", "status": "not-run", "detail": "needs a human driving the app"},
    {"id": "scream-alert", "status": "not-run", "detail": "needs a human driving the app"},
    {"id": "background-foreground", "status": "not-run", "detail": "needs a human driving the app"},
    {"id": "rotation", "status": "not-run", "detail": "needs a human driving the app"},
    {"id": "battery-thermal", "status": "not-run", "detail": "needs a human driving the app"},
]
crash = status("crash")
if crash == "fail":
    checks.append({"id": "no-crash", "status": "fail", "detail": "FATAL line in logcat.txt"})
result = {
    "schemaVersion": 1,
    "runId": run_id,
    "runAt": datetime.datetime.now(datetime.timezone.utc).isoformat(),
    "appVersion": "see APK versionName (record by hand)",
    "device": {"vendor": vendor, "model": model, "apiLevel": int(api), "android": android, "serial": serial},
    "checks": checks,
    "notes": "adb-smoke.sh automated pass; manual checklist items still need a human run per docs/device-testing.md",
}
pathlib.Path(out, "result.json").write_text(json.dumps(result, indent=2))
for p in pathlib.Path(out).glob(".check-*"):
    p.unlink()
print(f"wrote {out}/result.json")
sys.exit(1 if failed == "1" else 0)
PYEOF
