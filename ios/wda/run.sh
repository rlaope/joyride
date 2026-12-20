#!/usr/bin/env bash
# Start WebDriverAgent (built by build.sh) and wait until it is ready.
#   ios/wda/run.sh --sim UDID
#   ios/wda/run.sh --udid UDID --team TEAMID
# WDA HTTP ends up on 127.0.0.1:8100 and MJPEG on 127.0.0.1:9100. A simulator
# shares the Mac's loopback; a real iPhone is forwarded over USB with iproxy.
# The runner keeps going in the background; its log and pids are in ios/wda/build/.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
BUILD="$HERE/build"
SRC="$BUILD/WebDriverAgent"
WDA_URL="${WDA_URL:-http://127.0.0.1:8100}"
TIMEOUT="${WDA_TIMEOUT:-180}"
IPROXY="${IPROXY:-$(command -v iproxy || echo /opt/homebrew/bin/iproxy)}"

usage() { echo "usage: $0 --sim UDID | --udid UDID --team TEAMID" >&2; exit 2; }
# An option's value: present, and not the next option.
value() { [ $# -ge 2 ] && [ -n "$2" ] && [ "${2#-}" = "$2" ] || usage; }
SIM="" UDID="" TEAM=""
while [ $# -gt 0 ]; do
  case "$1" in
    --sim) value "$@"; SIM="$2"; shift 2 ;;
    --udid) value "$@"; UDID="$2"; shift 2 ;;
    --team) value "$@"; TEAM="$2"; shift 2 ;;
    -h|--help) usage ;;
    *) usage ;;
  esac
done
if [ -n "$SIM" ]; then [ -z "$UDID$TEAM" ] || usage
elif [ -z "$UDID" ] || [ -z "$TEAM" ]; then usage; fi
DEVICE="${SIM:-$UDID}"

ready() { curl -fs -m 2 "$WDA_URL/status" | grep -q '"ready" *: *true'; }
if ready; then echo "WebDriverAgent already ready at $WDA_URL"; exit 0; fi
[ -d "$BUILD/dd" ] || { echo "run ios/wda/build.sh first" >&2; exit 1; }

LOG="$BUILD/wda-$DEVICE.log"
args=(-project "$SRC/WebDriverAgent.xcodeproj" -scheme WebDriverAgentRunner -derivedDataPath "$BUILD/dd"
  -destination "id=$DEVICE")
[ -n "$TEAM" ] && args+=(DEVELOPMENT_TEAM="$TEAM" CODE_SIGN_STYLE=Automatic)
nohup xcodebuild "${args[@]}" test-without-building >"$LOG" 2>&1 &
echo $! >"$BUILD/wda-$DEVICE.pid"
echo "WebDriverAgent starting (pid $!, log $LOG)"

if [ -n "$UDID" ]; then
  # Recent libusbmuxd takes LOCAL:DEVICE pairs; forward HTTP and MJPEG.
  nohup "$IPROXY" -u "$UDID" 8100:8100 9100:9100 >"$BUILD/iproxy-$UDID.log" 2>&1 &
  echo $! >"$BUILD/iproxy-$UDID.pid"
fi

for _ in $(seq "$TIMEOUT"); do
  if ready; then echo "WebDriverAgent ready at $WDA_URL"; exit 0; fi
  if ! kill -0 "$(cat "$BUILD/wda-$DEVICE.pid")" 2>/dev/null; then
    echo "WebDriverAgent exited; see $LOG" >&2; tail -n 20 "$LOG" >&2; exit 1
  fi
  sleep 1
done
echo "WebDriverAgent not ready after ${TIMEOUT}s; see $LOG" >&2
exit 1
