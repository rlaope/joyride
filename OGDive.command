#!/bin/bash
# Finder launcher for one voice task. macOS permissions belong to Terminal.
set -euo pipefail
cd "$(dirname "$0")"
export PATH="$PWD/ios/host/build/bin:$PATH:/opt/homebrew/bin:/usr/local/bin"
for tool in node ffmpeg whisper-cli; do
  if ! command -v "$tool" >/dev/null; then
    echo "Missing $tool. Follow the Mac setup in ios/README.md."
    exit 1
  fi
done
if [[ ! -d ios/host/node_modules/werift ]]; then
  echo "Run npm ci --prefix ios/host from the repository root first."
  exit 1
fi
choice=$(osascript -e 'button returned of (display dialog "Choose a screen, then say one task in English. You can review the transcript before sharing." with title "OGDive" buttons {"Cancel", "iPhone Simulator", "This Mac"} cancel button "Cancel")') || exit 0
if [[ "$choice" == "This Mac" ]]; then
  exec node ios/host/src/cli.mjs --mac --voice
fi
[[ "$choice" == "iPhone Simulator" ]] || exit 1
udid=$(xcrun simctl list devices booted -j | node -e '
  const all = JSON.parse(require("node:fs").readFileSync(0, "utf8")).devices;
  const phones = Object.values(all).flat().filter(d => d.state === "Booted" && d.deviceTypeIdentifier?.includes(".iPhone-"));
  if (phones.length !== 1) {
    console.error("Boot exactly one iPhone simulator, or use --sim with its identifier.");
    process.exit(1);
  }
  console.log(phones[0].udid);
')
ios/wda/run.sh --sim "$udid"
exec node ios/host/src/cli.mjs --sim "$udid" --voice
