# Install the OGDive agent on an iPhone (QR, no App Store)

OGDive for iPhone has two halves:

- **OGDive Agent** on the phone. It is [WebDriverAgent](https://github.com/appium/WebDriverAgent), Apple's XCTest UI automation packaged as a small HTTP server. It shows the screen and carries out taps, swipes and typing.
- **The host** on the Mac (`ios/host`, the `ogdive-ios` command). It runs the Skydive session and drives the agent.

The phone is the hands and eyes. The Mac still runs the Skydive host, so a Mac is required. This guide covers installing the agent without Xcode and starting it from the Mac.

## What gets installed

GitHub Actions (`.github/workflows/ios-agent.yml`) builds WebDriverAgent from source, at a pinned tag, without signing it. The workflow names the app "OGDive Agent" and attaches three files to the GitHub Release `ios-agent-vX.Y.Z`:

- `OGDiveAgent.ipa`: the unsigned agent
- `OGDiveAgent.ipa.sha256`
- `source.json`: an AltStore/SideStore source that lists the IPA with its size and sha256

[SideStore](https://sidestore.io) (or AltStore) signs the IPA on the phone with your own Apple ID.

## 1. Install SideStore

Follow https://sidestore.io once. SideStore uses a computer only for its first install. After that it re-signs apps on the phone.

## 2. Add the OGDive source and install the agent

Open the install page, `docs/ios/index.html` (on GitHub Pages: https://rlaope.github.io/ogdive/ios/). Scan its QR code with the iPhone camera, or tap its link on the iPhone:

- SideStore: `sidestore://source?url=https://github.com/rlaope/ogdive/releases/latest/download/source.json`
- AltStore: `altstore://source?url=https://github.com/rlaope/ogdive/releases/latest/download/source.json`

In SideStore, open **Sources → OGDive** and install **OGDive Agent**. To install it once without adding the source, use `sidestore://install?url=https://github.com/rlaope/ogdive/releases/latest/download/OGDiveAgent.ipa`, or download `OGDiveAgent.ipa` and open it in SideStore.

With a free Apple ID, SideStore changes the bundle id to `com.facebook.WebDriverAgentRunner.xctrunner.<TEAMID>`. `run-installed.sh` handles this: it finds the agent by name.

## 3. Turn on Developer Mode

Go to **Settings → Privacy & Security → Developer Mode**, turn it on and restart when asked. iOS starts XCTest runners like the agent only in Developer Mode.

## 4. Start the agent from the Mac

Connect the iPhone by USB, unlock it and tap **Trust This Computer**. Then run:

```sh
ios/wda/run-installed.sh            # the only connected iPhone
ios/wda/run-installed.sh --udid <UDID>
```

The script uses [go-ios](https://github.com/danielpaulus/go-ios). It runs `ios` from `PATH`, or `$GO_IOS`, or else downloads go-ios 1.3.2 from npm into `ios/wda/build/go-ios`. It then:

1. picks the device with `ios list` (or uses `--udid`)
2. finds the installed agent with `ios apps --list`
3. mounts the developer disk image with `ios image auto`
4. starts the agent with `ios runwda --bundleid=<id> --testrunnerbundleid=<id> --xctestconfig=WebDriverAgentRunner.xctest`
5. forwards ports with `ios forward --port=8100:8100 --port=9100:9100`
6. waits until `http://127.0.0.1:8100/status` reports ready

On iOS 17 and later, go-ios needs a tunnel to the device. The script sets `ENABLE_GO_IOS_AGENT=user`, so go-ios starts its own userspace tunnel agent without sudo. Running `sudo ios tunnel start` in another terminal also works.

If no iPhone is attached, it stops with `No iPhone found. Connect it by USB, unlock it, tap Trust This Computer, then run this again.` and exit code 1. Bad arguments exit with code 2. Logs and pids are in `ios/wda/build/`.

## 5. Run a task

```sh
npm ci --prefix ios/host  # once, from the repository root
node ios/host/src/cli.mjs --udid YOUR_UDID --preview --task "Open Settings and turn on Dark Mode"
```

Replace `YOUR_UDID` with the connected iPhone’s identifier. A typed task starts screen sharing with OpenAI immediately. OG-chan tracks the agent in the Mac preview. Choose **Stop** or press **Ctrl-C** to end the session.

For [local English dictation](README.md#english-dictation), install the optional voice tools and run `node ios/host/src/cli.mjs --udid YOUR_UDID --voice`. Check the transcript and click **Start on iPhone**. See [the host guide](README.md) for sign-in and limits.

## Every 7 days: refresh

An app signed with a free Apple ID expires after 7 days. Open SideStore and tap **Refresh All** (SideStore can also refresh in the background). If the agent expires, refresh it in SideStore. You do not need to install it again. A paid developer account signs for a year.

## Limits

- The Mac is required. The agent only exposes the screen and input, and the Skydive host runs on the Mac.
- OGDive has not tested the phone-side install and the `runwda` start on a physical iPhone in this repo's CI. CI has no device and builds the IPA only.
- Only USB has been described here. go-ios can also reach a device over Wi-Fi once it is paired, but this guide does not cover that.

## Make a release (maintainers)

Push a tag `ios-agent-vX.Y.Z`, or run the **iOS agent** workflow by hand. It builds the IPA, writes `source.json` with `ios/dist/make-source.mjs` and attaches both to the release. Regenerate the QR codes with `cd ios/dist && npm i && node make-qr.mjs`. They point at `releases/latest`, so they only change if the repo moves.
