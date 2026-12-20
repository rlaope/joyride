# Joyride for iPhone (experimental, Mac-hosted)

Joyride for iPhone runs a Skydive session on an iPhone or the iOS Simulator. It is driven from a Mac.

iOS has no API that lets one app see and drive another app, so this cannot be an app on the phone. The Mac does the work instead:

- [WebDriverAgent](https://github.com/appium/WebDriverAgent) (WDA) is Apple's XCTest UI automation, packaged as a small HTTP server. It runs on the phone, streams the screen as MJPEG and carries out taps, swipes and typing.
- The Node host in `ios/host` turns that MJPEG stream into H.264 with ffmpeg and sends it to Skydive over WebRTC ([werift](https://github.com/shinyoshiaki/werift-webrtc)).
- It runs the same Skydive kernel as the Android app, unmodified (`kernel/runtime/skydive/*.mjs`). The kernel's device calls (click, drag, type, key) go to WDA.

## Requirements

- A Mac with Xcode (for WDA) and the iOS Simulator or a USB-connected iPhone
- Node 24 or later, and `ffmpeg` on `PATH` (`brew install ffmpeg`)
- A ChatGPT account with Skydive access (ChatGPT Pro, supported regions, as for Android)
- For a real iPhone: an Apple ID added to Xcode for signing, and `iproxy` (`brew install libimobiledevice`)

Install the host once:

```sh
cd ios/host && npm i
```

## Sign in

If you use Codex CLI, `joyride-ios` reads its access token from `~/.codex/auth.json`. It only reads that file. It never refreshes the token or writes to the file.

When the Codex token is missing or about to expire, sign in with your browser:

```sh
node ios/host/src/cli.mjs login
```

This stores a separate sign-in in `~/.joyride-ios/auth.json` (mode 0600).

## Simulator quick start

```sh
xcrun simctl list devices booted              # pick a booted simulator UDID
ios/wda/build.sh --sim <UDID>                 # once: clones and builds WDA
ios/wda/run.sh --sim <UDID>                   # starts WDA on 127.0.0.1:8100 (MJPEG on 9100)
node ios/host/src/cli.mjs --sim <UDID> --task "Open Settings and turn on Dark Mode"
```

The command prints `[Skydive] ...` status lines and ends with either `Skydive finished.` or `Skydive ended: <reason>`.

## Real iPhone

1. On the iPhone, turn on **Settings → Privacy & Security → Developer Mode** and restart when asked.
2. Connect the iPhone by USB, unlock it and tap **Trust This Computer**.
3. In Xcode, go to **Settings → Accounts** and add your Apple ID. A free personal team works. Note the team ID.
4. Build and install WDA: `ios/wda/build.sh --udid <UDID> --team <TEAMID>`. The UDID is listed by `xcrun xctrace list devices`. The first time, approve the developer certificate on the phone under **Settings → General → VPN & Device Management**.
5. Start WDA and the USB port forwarding: `ios/wda/run.sh --udid <UDID> --team <TEAMID>`. It runs `iproxy -u <UDID> 8100:8100 9100:9100`, which forwards both ports to 127.0.0.1 on the Mac.
6. Run a task: `node ios/host/src/cli.mjs --udid <UDID> --task "..."`.

## Usage

```
joyride-ios [--sim UDID | --udid UDID] [--wda http://127.0.0.1:8100] [--mjpeg URL] --task "..."
joyride-ios login
```

- Before starting, the command checks WDA's `/status` and tells you how to start WDA if it is not running.
- With `--sim` or `--udid`, it starts only when it can prove that the WDA it found runs on that device, and refuses otherwise. It compares `/wda/device/info` with `xcrun simctl` for a simulator or `xcrun devicectl` for an iPhone. `--sim` needs that simulator booted, with the same name as WDA reports and running the WDA runner. No other booted simulator with that name may run a runner: shut it down first. `--udid` needs that iPhone to be connected now (devicectl reports it `connected` or `disconnected`, not `unavailable`) and to be the only one connected, because WDA does not report the UDID of an iPhone: disconnect the others. A second Ctrl-C forces the exit but first waits up to 2 s to close a WDA session that is still being created. An empty `--sim` or `--udid` is a usage error (exit `2`).
- Ctrl-C stops the session. Sessions also end after 10 minutes, like on Android.
- Exit code: `0` when Skydive finished, `2` when Skydive access was denied or `--sim`/`--udid` is empty, `1` for anything else.
- During a session the iPhone screen is shared with OpenAI.

## Limits

- **Typed tasks only.** There is no live voice.
- **No overlay on the phone.** You don't see a cursor, ink or announcement bubble on the iPhone. Status lines appear in the terminal instead.
- **Back** is a swipe from the left edge, because iOS has no system Back. Spotlight goes to the home screen; Home and End are caret keys and are reported as not done.
- **No clipboard or caret keys.** Copy, paste, select all, undo, Tab, Delete, End and the arrow keys are reported back to Skydive as not done. Return, Backspace and single letter or digit keys work.
- **Keyframes come once a second.** ffmpeg cannot insert a keyframe on demand.
- **One WDA session at a time.** Starting `joyride-ios` ends any other WDA client session on that device.

## Develop

```sh
cd ios/host
node --test test/*.test.mjs                                  # unit tests, no device needed
npm run test:live                                            # also the live simulator tests (WDA running), one file at a time
JOYRIDE_IOS_LIVE=1 node --test test/e2e-loopback.test.mjs    # live loopback, no ChatGPT account
```

The live tests share the simulator's single WDA session and MJPEG stream, so `test:live` runs them serially (`--test-concurrency=1`).

The loopback test puts a local WebRTC peer in place of the Skydive server. That peer decodes the H.264 the host sends, then issues a kernel `move` and `click` on the Safari icon in the simulator's dock. The test then checks that Safari came to the front, which proves the click became a WDA tap.
