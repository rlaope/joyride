# OGDive Mac host

Run a task on [the Mac desktop](#mac-desktop), an [iOS Simulator](#simulator-quick-start) or a [USB-connected iPhone](#real-iphone). All commands below run from the root of the repository unless a block changes directory.

## How iPhone control works

OGDive for iPhone runs a Skydive session on an iPhone or the iOS Simulator. It is driven from a Mac.

iOS has no API that lets one app see and drive another app, so this cannot be an app on the phone. The Mac does the work instead:

- [WebDriverAgent](https://github.com/appium/WebDriverAgent) (WDA) is Apple's XCTest UI automation, packaged as a small HTTP server. It runs on the phone, streams the screen as MJPEG and carries out taps, swipes and typing.
- The Node host in `ios/host` turns that MJPEG stream into H.264 with ffmpeg and sends it to Skydive over WebRTC ([werift](https://github.com/shinyoshiaki/werift-webrtc)).
- It runs the same Skydive kernel as the Android app, unmodified (`kernel/runtime/skydive/*.mjs`). The kernel's device calls (click, drag, type, key) go to WDA.

## Requirements

- A Mac with Xcode and its command-line tools. Only iPhone mode needs a simulator or USB device.
- Node 24 or later and FFmpeg on `PATH` with H.264 encoding, MJPEG input for iPhone and AVFoundation for desktop capture or dictation.
- A ChatGPT account with Skydive access
- For a real iPhone: an Apple ID added to Xcode for signing, and `iproxy` (`brew install libimobiledevice`)

Install the host once:

```sh
npm ci --prefix ios/host
```

## Sign in

If you use Codex CLI, `ogdive-ios` reads its access token from `~/.codex/auth.json`. It only reads that file. It never refreshes the token or writes to the file.

When the Codex token is missing or about to expire, sign in with your browser:

```sh
node ios/host/src/cli.mjs login
```

This stores a separate sign-in in `~/.joyride-ios/auth.json` (mode 0600).

## Mac desktop

Use a single display. Grant **Screen Recording** and **Accessibility** to the launching app under **System Settings → Privacy & Security** and relaunch it if needed. Close sensitive windows. No WDA, iPhone or simulator is needed. For a first test, open Calculator and run:

```sh
node ios/host/src/cli.mjs --mac --task "Use the Calculator buttons to calculate 17 + 25."
```

**Start on Mac** confirms that the entire display will be shared with OpenAI and that Skydive can use the mouse and keyboard. The overlay tracks agent actions. Press physical **Esc** or **Ctrl-C** to stop. Changing the display configuration stops control. Sessions can stay open after the task has finished, so stop once you see the result.

The host compiles small Swift helpers on first launch and caches them under `~/Library/Caches/OGDive`. Mac input supports clicks, right clicks, drags, scrolling, text entry and a subset of editing shortcuts. Secure fields and apps that reject synthetic input may not work. This is experimental. Stay at your Mac and watch the session.

## English dictation

```sh
brew install whisper.cpp
ios/host/setup-voice.sh
node ios/host/src/cli.mjs --mac --voice
```

Allow microphone access, wait for **Listening…**, speak one short English command and pause. The transcript can change as you speak. Review the final wording and choose **Start on Mac**, **Start on iPhone** or **Cancel**. Repeat the command to try again. Dictation stops before submission. This is one request per session, with no live voice conversation.

Whisper runs on the Mac. Audio stays in memory. The approved transcript goes to Skydive along with the target screen. The terminal prints the task. The setup script downloads and verifies `~/.cache/whisper-cpp/ggml-base.en.bin`. Set `OGDIVE_WHISPER_MODEL` to use your own model or `OGDIVE_MIC` to an AVFoundation audio index to choose the microphone. List devices with `ffmpeg -hide_banner -f avfoundation -list_devices true -i ""` (the listing ends with an input error).

After setup, double-click `OGDive.command` in Finder to choose this Mac or a single booted iPhone simulator for a spoken task. The simulator shortcut needs WDA built once. Terminal needs its own permissions. If your normal FFmpeg build stalls, you can put a symlink to a working binary at `ios/host/build/bin/ffmpeg` for the launcher.

## Simulator quick start

```sh
xcrun simctl list devices booted
UDID=YOUR_BOOTED_SIMULATOR_UDID
ios/wda/build.sh --sim "$UDID"                 # once: clones and builds WDA
ios/wda/run.sh --sim "$UDID"                   # starts WDA on 127.0.0.1:8100 (MJPEG on 9100)
node ios/host/src/cli.mjs --sim "$UDID" --preview --task "Open Settings and turn on Dark Mode"
# Or, after the dictation setup above:
node ios/host/src/cli.mjs --sim "$UDID" --voice
```

Check that the target is correct before starting. A typed iPhone task starts immediately. With `--voice`, the Mac shows a local preview while you review the request. The preview displays WDA frames and OG-chan at the agent’s coordinates. Click **Stop** or press **Ctrl-C** to end a running session. A device can finish an action after a status message, so verify the result on screen.

If FFmpeg produces no frames, check `which ffmpeg`, the WDA stream and the encoder. A full FFmpeg 9.0.1 build worked on the test Mac where a Homebrew build stalled. Put a working build first on `PATH` before launching OGDive.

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
ogdive-ios [--sim UDID | --udid UDID] [--wda URL] [--mjpeg URL] [--preview] (--task "..." | --voice)
ogdive-ios --mac (--task "..." | --voice)
ogdive-ios login
```

- For iPhone targets, the command checks WDA's `/status` and tells you how to start WDA if it is not running.
- With `--sim` or `--udid`, it starts only when it can prove that the WDA it found runs on that device, and refuses otherwise. It compares `/wda/device/info` with `xcrun simctl` for a simulator or `xcrun devicectl` for an iPhone. `--sim` needs that simulator booted, with the same name as WDA reports and running the WDA runner. No other booted simulator with that name may run a runner: shut it down first. `--udid` needs that iPhone to be connected now (devicectl reports it `connected` or `disconnected`, not `unavailable`) and to be the only one connected, because WDA does not report the UDID of an iPhone: disconnect the others. A second Ctrl-C forces the exit but first waits up to 2 s to close a WDA session that is still being created. An empty `--sim` or `--udid` is a usage error (exit `2`).
- Ctrl-C stops the session. Sessions also end after 10 minutes, like on Android.
- Exit code: `0` when Skydive finished, `2` when Skydive access was denied or `--sim`/`--udid` is empty, `1` for anything else.
- During a session the selected screen is shared with OpenAI.

## iPhone limits

- **No overlay on the phone.** The cursor appears in the Mac preview only. Use `--preview` for a typed task. Dictation includes the preview automatically.
- **Back** is a swipe from the left edge, because iOS has no system Back. Spotlight goes to the home screen; Home and End are caret keys and are reported as not done.
- **No clipboard or caret keys.** Copy, paste, select all, undo, Tab, Delete, End and the arrow keys are reported back to Skydive as not done. Return, Backspace and single letter or digit keys work.
- **Keyframes come once a second.** ffmpeg cannot insert a keyframe on demand.
- **One WDA session at a time.** Starting `ogdive-ios` ends any other WDA client session on that device.

## Develop

```sh
cd ios/host
node --test test/*.test.mjs                                  # unit tests, no device needed
npm run test:live                                            # also the live simulator tests (WDA running), one file at a time
JOYRIDE_IOS_LIVE=1 node --test test/e2e-loopback.test.mjs    # live loopback, no ChatGPT account
```

The live tests share the simulator's single WDA session and MJPEG stream, so `test:live` runs them serially (`--test-concurrency=1`).

The loopback test puts a local WebRTC peer in place of the Skydive server. That peer decodes the H.264 the host sends, then issues a kernel `move` and `click` on the Safari icon in the simulator's dock. The test then checks that Safari came to the front, which proves the click became a WDA tap.
