#!/usr/bin/env bash
# Build WebDriverAgent for testing, for a simulator or a real iPhone.
#   ios/wda/build.sh --sim UDID
#   ios/wda/build.sh --udid UDID --team TEAMID
# Clones appium/WebDriverAgent at a pinned tag into ios/wda/build/ (gitignored)
# and leaves derived data in ios/wda/build/dd for run.sh.
set -euo pipefail

WDA_TAG="${WDA_TAG:-v16.15.3}"
HERE="$(cd "$(dirname "$0")" && pwd)"
BUILD="$HERE/build"
SRC="$BUILD/WebDriverAgent"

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

mkdir -p "$BUILD"
if [ ! -d "$SRC/.git" ]; then
  git clone --quiet --depth 1 --branch "$WDA_TAG" https://github.com/appium/WebDriverAgent.git "$SRC"
elif [ "$(git -C "$SRC" describe --tags --exact-match 2>/dev/null)" != "$WDA_TAG" ]; then
  git -C "$SRC" fetch --quiet --depth 1 origin tag "$WDA_TAG"
  git -C "$SRC" checkout --quiet "$WDA_TAG"
fi

args=(-project "$SRC/WebDriverAgent.xcodeproj" -scheme WebDriverAgentRunner -derivedDataPath "$BUILD/dd")
if [ -n "$SIM" ]; then
  xcodebuild "${args[@]}" -destination "id=$SIM" build-for-testing
else
  # Automatic signing with the user's Apple ID team (set up once in Xcode).
  xcodebuild "${args[@]}" -destination "id=$UDID" -allowProvisioningUpdates \
    DEVELOPMENT_TEAM="$TEAM" CODE_SIGN_STYLE=Automatic build-for-testing
fi
echo "WebDriverAgent $WDA_TAG built in $BUILD/dd"
