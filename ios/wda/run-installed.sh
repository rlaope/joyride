#!/usr/bin/env bash
# Start the Joyride agent (WebDriverAgent) that was installed on an iPhone from
# the QR/SideStore source, without Xcode. Uses go-ios.
#   ios/wda/run-installed.sh [--udid UDID]
# Picks the only connected iPhone when --udid is not given. Finds the installed
# agent by matching WebDriverAgentRunner in `ios apps` (SideStore with a free
# Apple ID adds a team suffix to the bundle id), runs it with `ios runwda` and
# forwards WDA HTTP to 127.0.0.1:8100 and MJPEG to 127.0.0.1:9100.
# go-ios: $GO_IOS, else a go-ios `ios` on PATH, else go-ios 1.3.2 from npm into
# ios/wda/build/go-ios (gitignored). Logs and pids are in ios/wda/build/.
# iOS 17+: go-ios needs a tunnel. Unless ENABLE_GO_IOS_AGENT is already set this
# script sets it to "user", so go-ios starts its userspace tunnel agent itself
# (no sudo). `sudo ios tunnel start` in another terminal works too.
set -euo pipefail

GO_IOS_VERSION="1.3.2"
HERE="$(cd "$(dirname "$0")" && pwd)"
BUILD="$HERE/build"
WDA_URL="${WDA_URL:-http://127.0.0.1:8100}"
TIMEOUT="${WDA_TIMEOUT:-120}"
export ENABLE_GO_IOS_AGENT="${ENABLE_GO_IOS_AGENT:-user}"

usage() { echo "usage: $0 [--udid UDID]" >&2; exit 2; }
UDID=""
while [ $# -gt 0 ]; do
  case "$1" in
    --udid) [ -n "${2:-}" ] || usage; UDID="$2"; shift 2 ;;
    *) usage ;;
  esac
done

ready() { curl -fs -m 2 "$WDA_URL/status" | grep -q '"ready" *: *true'; }
if ready; then echo "Joyride agent already ready at $WDA_URL"; exit 0; fi

go_ios() {
  if [ -n "${GO_IOS:-}" ]; then echo "$GO_IOS"; return; fi
  if command -v ios >/dev/null 2>&1 && ios version 2>/dev/null | grep -q '"version"'; then
    command -v ios; return
  fi
  local arch dir bin
  case "$(uname -s)-$(uname -m)" in
    Darwin-arm64) arch=darwin-arm64_darwin_arm64 ;;
    Darwin-x86_64) arch=darwin-amd64_darwin_amd64 ;;
    Linux-x86_64) arch=linux-amd64_linux_amd64 ;;
    Linux-aarch64) arch=linux-arm64_linux_arm64 ;;
    *) echo "go-ios has no binary for $(uname -sm); set GO_IOS" >&2; exit 1 ;;
  esac
  dir="$BUILD/go-ios"
  bin="$dir/node_modules/go-ios/dist/go-ios-$arch/ios"
  if [ ! -x "$bin" ]; then
    echo "Fetching go-ios $GO_IOS_VERSION from npm into $dir" >&2
    mkdir -p "$dir"
    npm install --silent --no-save --ignore-scripts --prefix "$dir" "go-ios@$GO_IOS_VERSION" >&2
  fi
  [ -x "$bin" ] || { echo "go-ios binary missing at $bin" >&2; exit 1; }
  echo "$bin"
}
IOS="$(go_ios)"
mkdir -p "$BUILD"

# Device: the one given, or the only one connected.
devices="$("$IOS" list --nojson 2>/dev/null | grep -v '^ *$' || true)"
if [ -z "$UDID" ]; then
  count="$(printf '%s\n' "$devices" | grep -c . || true)"
  if [ "$count" -eq 0 ]; then
    echo "No iPhone found. Connect it by USB, unlock it, tap Trust This Computer, then run this again." >&2
    exit 1
  fi
  if [ "$count" -gt 1 ]; then
    echo "More than one iPhone is connected; pick one with --udid:" >&2
    printf '  %s\n' $devices >&2
    exit 2
  fi
  UDID="$devices"
elif ! printf '%s\n' "$devices" | grep -qx "$UDID"; then
  echo "iPhone $UDID is not connected. Connected: ${devices:-none}" >&2
  exit 1
fi

# Installed agent: com.facebook.WebDriverAgentRunner.xctrunner, maybe with a team suffix.
BUNDLE="$("$IOS" apps --list --udid="$UDID" 2>/dev/null | awk '$1 ~ /WebDriverAgentRunner/ { print $1; exit }')"
if [ -z "$BUNDLE" ]; then
  echo "Joyride Agent is not installed on $UDID. Install it from the QR page (docs/ios, see ios/INSTALL.md)." >&2
  exit 1
fi
echo "Agent bundle id: $BUNDLE"

# Developer disk image (needed for XCTest); harmless when already mounted.
"$IOS" image auto --udid="$UDID" --basedir="$BUILD/go-ios-images" >/dev/null 2>&1 ||
  echo "warning: could not mount the developer disk image; is Developer Mode on?" >&2

LOG="$BUILD/wda-$UDID.log"
nohup "$IOS" runwda --udid="$UDID" --bundleid="$BUNDLE" --testrunnerbundleid="$BUNDLE" \
  --xctestconfig=WebDriverAgentRunner.xctest >"$LOG" 2>&1 &
echo $! >"$BUILD/wda-$UDID.pid"
echo "Joyride agent starting (pid $!, log $LOG)"

nohup "$IOS" forward --udid="$UDID" --port=8100:8100 --port=9100:9100 >"$BUILD/forward-$UDID.log" 2>&1 &
echo $! >"$BUILD/forward-$UDID.pid"

for _ in $(seq "$TIMEOUT"); do
  if ready; then echo "Joyride agent ready at $WDA_URL (MJPEG on 127.0.0.1:9100)"; exit 0; fi
  if ! kill -0 "$(cat "$BUILD/wda-$UDID.pid")" 2>/dev/null; then
    echo "Joyride agent exited; see $LOG" >&2; tail -n 20 "$LOG" >&2; exit 1
  fi
  sleep 1
done
echo "Joyride agent not ready after ${TIMEOUT}s; see $LOG" >&2
exit 1
