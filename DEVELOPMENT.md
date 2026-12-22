# Developing OGDive

Run commands from the repository root. For a first session, see the [quick start](README.md).

## Android build

Use JDK 21, Node.js 24+, Android SDK 37 and Android Build Tools 37.0.0 or 36.0.0. Set `JAVA_HOME` and `ANDROID_HOME`, then add the SDK’s `platform-tools` directory to your `PATH`.

Build the debug APK with the Gradle wrapper.

```sh
./gradlew assembleDebug
```

Connect an ARM64 device or emulator running Android 13 or later. Run `adb devices` and set `ANDROID_SERIAL` to the target serial before installing.

```sh
adb install -r app/build/outputs/apk/debug/app-debug.apk
```

The debug app can coexist with the release app. Open **OGDive Dev** and enable **OGDive Controls (Dev)** in Accessibility.

## Tests

| Scope | Command |
| --- | --- |
| Shared Skydive code | `node --test tests/*.test.mjs` |
| Android unit tests and lint | `./gradlew testDebugUnitTest lintRelease` |
| Android device or emulator | `./gradlew connectedDebugAndroidTest` |
| Mac and iPhone host | `npm test --prefix ios/host` |

**Android video.** Run `LoopbackTest` after a WebRTC upgrade. Android prefers hardware H.264 encoding. The software AVC fallback uses package-private WebRTC classes. The [local video benchmark](docs/benchmark.md) measures frame rate and latency without a ChatGPT account.

**Mac and iPhone.** Run `npm ci --prefix ios/host` once before testing. The [live simulator tests](ios/README.md#develop) require a running WebDriverAgent and run one at a time.

## Android release

1. Update `versionCode` and `versionName` in [app/build.gradle.kts](app/build.gradle.kts).
2. Set `SKYDROID_KEY_DIR` to the directory containing the original `release.p12` keystore with alias `skydroid` and its one-line `password` file. The default directory is `~/.local/share/skydroid`.
3. Run [`./scripts/release.sh`](scripts/release.sh) to run tests and lint, sign the APK, and verify its alignment, signature and checksum.
4. Attach `joyride.apk` and `joyride.apk.sha256` from `app/build/outputs/apk/release/` to a draft GitHub Release. Keep the draft unpublished until the files are ready to share.
