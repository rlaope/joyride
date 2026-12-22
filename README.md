# <img src="docs/icon.svg" width="40" height="40" align="absmiddle" alt=""> OGDive

Ask ChatGPT to do something on your **Mac, iPhone or Android phone**. OGDive uses OpenAI Skydive to read the screen and click, type or scroll. The Mac host can take one spoken English request and show OG-chan following the agent’s pointer.

[Website](https://rlaope.github.io/ogdive/) · [Mac setup](https://rlaope.github.io/ogdive/mac/) · [iPhone setup](https://rlaope.github.io/ogdive/ios/) · [Android setup](https://rlaope.github.io/ogdive/android/) · [Watch the 14-second demo](https://rlaope.github.io/ogdive/brand/ogdive-peek.mp4)

<p align="center">
  <a href="https://rlaope.github.io/ogdive/"><img src="docs/brand/ogdive-peek.jpg" height="374" alt="Play the edited iPhone Simulator demo on the website"></a>
  <a href="https://rlaope.github.io/ogdive/mac/"><img src="docs/brand/mac-calculator.png" height="374" alt="OG-chan on the equals button in macOS Calculator. 17 plus 25 equals 42."></a>
</p>

The iPhone demo uses real Simulator footage edited for time, with narration and a cursor added in the edit. The current host shows the cursor live on the Mac. The Calculator image is a screenshot of a live Mac session.

| Target | Runs on | What you need |
| --- | --- | --- |
| [Mac](ios/README.md#mac-desktop) | Mac | One display, Screen Recording and Accessibility |
| [iPhone](ios/INSTALL.md) or [Simulator](ios/README.md#simulator-quick-start) | Mac | WebDriverAgent on the target |
| [Android](#android) | Phone | ARM64 Android 13+ and OGDive Controls |

All targets require a ChatGPT account with Skydive access. OGDive is an experimental [Joyride](https://github.com/fundotinc/joyride) fork. It is independent of OpenAI. OG-chan (오게짱) stickers by 건호, [OpenGateway Sticker Dept.](https://og-sticker2-cwut.2rami.dev/), Sionic AI.

## Start on a Mac

From the repository root, with Xcode, Node.js 24+ and FFmpeg with AVFoundation and H.264 on your PATH:

```sh
npm ci --prefix ios/host
# If you don't already have a valid Codex sign-in:
node ios/host/src/cli.mjs login
```

**Control the Mac itself.** Close private windows first. Open Calculator, then run:

```sh
node ios/host/src/cli.mjs --mac --task "Use Calculator to click 17 + 25 ="
```

Review the request and select **Start on Mac**. This shares the entire display with OpenAI and allows mouse and keyboard input. Press **Esc** or **Ctrl-C** to stop, including if the result is visible but the session stays open.

**Speak a task.** Install the optional local English model once. Wait for **Listening…**, speak, pause and check the transcript before starting. Only the confirmed instruction and screen go to Skydive. The Mac host keeps microphone audio in memory and transcribes it locally.

```sh
brew install whisper.cpp
ios/host/setup-voice.sh
node ios/host/src/cli.mjs --mac --voice
```

After setup, double-click [OGDive.command](OGDive.command) in Finder to choose **This Mac** or **iPhone Simulator** for a voice task. Build WebDriverAgent once before using the simulator shortcut.

**Control an iPhone.** With a [booted simulator and WDA running](ios/README.md#simulator-quick-start), try saying “Open Settings and turn on Dark Mode.”

```sh
node ios/host/src/cli.mjs --sim "$UDID" --voice
# Or start directly with a typed instruction:
node ios/host/src/cli.mjs --sim "$UDID" --preview --task "Open Settings and turn on Dark Mode"
```

Use [the USB guide](ios/INSTALL.md) for a physical iPhone. See [host setup and limitations](ios/README.md) for permissions, troubleshooting and tests.

## Android

Build the Android app from source using the [development instructions](#develop) below. The iOS Agent release is for iPhones only.

1. Install the Android APK and open the foil pouch by dragging the blue dot.
2. Sign in with ChatGPT.
3. Tap **Enable app access**, then turn on [**OGDive Controls**](docs/controls.jpg) (or **OGDive Controls (Dev)** in a debug build) in Android’s Accessibility settings.
4. Tap **Start**.

On Samsung Galaxy, go to **Accessibility → Installed apps → OGDive Controls** and turn on the top switch.

To launch from Quick Settings, open the **•••** menu, choose **Add to Quick Settings**, and confirm. Tap the OGDive tile to start a session. When it shows **Active**, tap it again to stop sharing.

To add a home screen widget, open the **•••** menu and choose [**Add Widget to Home**](docs/widget.png). Tap Joy in the widget to start a session. The widget stays empty until the session ends and Joy returns.

During a session, OGDive shares your screen and microphone audio with OpenAI. Return to OGDive and tap **Stop** to end sharing. Sessions end automatically after 10 minutes.

## Develop

Use JDK 21, Android SDK 37, Build Tools 37.0.0 or 36.0.0, and Node 24+. Set `JAVA_HOME` and `ANDROID_HOME`.

For a debug build, run `./gradlew assembleDebug` and install `app/build/outputs/apk/debug/app-debug.apk`.
Look for **OGDive Dev** and **OGDive Controls (Dev)** when testing alongside the release app.

```sh
./gradlew testDebugUnitTest lintRelease
node --test tests/*.test.mjs
./gradlew connectedDebugAndroidTest  # Set ANDROID_SERIAL first
```

The [device benchmark](docs/benchmark.md) runs locally without a ChatGPT account. Android prefers hardware H.264 encoding and falls back to a compatible software AVC codec when available. Run `LoopbackTest` after upgrading WebRTC because the Android software adapter depends on its package-private codec classes.

For the Mac and iPhone host tests, run `npm test --prefix ios/host`. See [live tests](ios/README.md#develop) for device coverage.

## Android release

Bump `versionCode` and `versionName` in `app/build.gradle.kts`. Point `SKYDROID_KEY_DIR` (default `~/.local/share/skydroid`) at the original `release.p12` (alias `skydroid`) and its one-line `password` file.

Run `./scripts/release.sh` to test, sign, and verify. Attach `joyride.apk` and `joyride.apk.sha256` from `app/build/outputs/apk/release/` to a private GitHub Release.

---

[MIT License](LICENSE). Originally made by [fun.inc](https://fun.inc/) as Joyride; OGDive fork by [rlaope](https://github.com/rlaope). Not affiliated with OpenAI.
