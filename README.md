<img src="docs/brand/peek.png" align="right" width="78" alt="OG-chan peeking over the cursor">

# OGDive

Give ChatGPT a task and watch OG-chan follow each click on your **Mac**, **iPhone** or **Android** screen.

[Watch the 14-second demo](https://rlaope.github.io/ogdive/brand/ogdive-peek.mp4) · [Website](https://rlaope.github.io/ogdive/) · [한국어](README.ko.md)

You need a ChatGPT account with **Skydive access**. Choose the screen you want to control.

| Screen | Where OGDive runs | Get started |
| --- | --- | --- |
| **Mac** | On your Mac, with one display | [Try Calculator](#mac) |
| **iPhone** | On a Mac connected to the phone or Simulator | [Set up an iPhone](#iphone) |
| **Android** | On the phone itself, ARM64 Android 13+ | [Install the app](#android) |

## Mac

<details>
<summary><strong>First run · Install the Mac host and voice model</strong></summary>

Install Xcode, Node.js 24+ and [FFmpeg with AVFoundation and H.264](ios/README.md#requirements). In Terminal, clone the repo or start at `npm ci` in your existing checkout.

```sh
git clone https://github.com/rlaope/ogdive.git
cd ogdive
npm ci --prefix ios/host
brew install whisper.cpp
ios/host/setup-voice.sh
```

If you need to [sign in](ios/README.md#sign-in), run `node ios/host/src/cli.mjs login`.

In **System Settings → Privacy & Security**, allow Terminal to record the screen, use Accessibility and access the microphone. Reopen Terminal if prompted.

If the video stalls, see [how to select a working FFmpeg build](ios/README.md#english-dictation).

</details>

1. Open **Calculator** and close private windows. Double-click **OGDive.command** in Finder and choose **This Mac**.
2. Wait for **Listening…** and say “Use Calculator to add seventeen and twenty-five.”
3. Check the transcript. Select **Start on Mac** to share the entire display with OpenAI and allow mouse and keyboard control.
4. Watch for **42**. Press **Esc** to stop, even if the session stays open. [See the result](docs/brand/mac-calculator.png)

Your Mac transcribes one English request locally per session. [Voice settings](ios/README.md#english-dictation) · [Mac permissions and limits](ios/README.md#mac-desktop)

<details>
<summary>Prefer typing? Run a task from Terminal</summary>

After installing the host, open Calculator and run this from the repository root. You can skip Whisper and microphone access.

```sh
node ios/host/src/cli.mjs --mac --task "Use Calculator to add 17 and 25."
```

Review the task and choose **Start on Mac**. Press **Esc** or **Ctrl-C** to stop.

</details>

## iPhone

The Mac sends taps and swipes through WebDriverAgent. Pick your setup first.

- **Simulator** · [Build WebDriverAgent](ios/README.md#simulator-quick-start), boot one iPhone and choose **iPhone Simulator** in **OGDive.command** after voice setup.
- **Physical iPhone** · [Connect over USB with Xcode](ios/README.md#real-iphone) or [install the agent with SideStore](ios/INSTALL.md).

Try “Open Settings and turn on Dark Mode.” For voice, review the transcript and select **Start on iPhone**. Typed tasks start immediately. Both share the iPhone screen with OpenAI. Click **Stop** or press **Ctrl-C** to finish.

[Watch the iPhone demo](https://rlaope.github.io/ogdive/ios/) · Recorded in Simulator, trimmed for time, with narration and cursor added in editing.

## Android

1. [Build and install the APK](DEVELOPMENT.md#android-build). Drag the blue dot to open the pouch and sign in with ChatGPT.
2. Tap **Enable app access**. In Accessibility, enable **OGDive Controls** or **OGDive Controls (Dev)**. On Galaxy, look under **Installed apps**.
3. Tap **Start** to share your screen and microphone with OpenAI. Say your task when **Listening** appears.
4. Return to OGDive and tap **Stop**. Sessions end automatically after 10 minutes.

[Android walkthrough](https://rlaope.github.io/ogdive/android/) · [Accessibility settings](docs/controls.jpg)

<details>
<summary>Start from Quick Settings or the home screen</summary>

- **Quick Settings** · Open **••• → Add to Quick Settings** and confirm. Tap the tile to start. Tap it again while **Active** to stop.
- **[Home screen widget](docs/widget.png)** · Choose **••• → Add Widget to Home** and tap Joy to start. Joy returns to the widget when the session ends.

</details>

---

[Development and tests](DEVELOPMENT.md) · [MIT license](LICENSE) · [OG-chan artwork by 건호, Sionic AI](https://og-sticker2-cwut.2rami.dev/)

OGDive is an experimental fork of [Joyride by fun.inc](https://github.com/fundotinc/joyride) maintained by [rlaope](https://github.com/rlaope). Independent of OpenAI.
