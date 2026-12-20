#!/usr/bin/env node
// Write the AltStore/SideStore source (source.json) for the Joyride iPhone agent.
//   node ios/dist/make-source.mjs --ipa JoyrideAgent.ipa --version 0.1.0 \
//     [--info-plist Info.json] [--date 2026-12-20] [--out source.json]
// --info-plist is the agent's Info.plist converted to JSON (plutil -convert json);
// its *UsageDescription keys and MinimumOSVersion go into the source, because
// AltStore refuses an app whose listed permissions do not match the IPA.
// No dependencies. Never add marketplaceID: SideStore refuses such a source.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const REPO = 'rlaope/joyride';
export const IPA_NAME = 'JoyrideAgent.ipa';
export const BUNDLE_ID = 'com.facebook.WebDriverAgentRunner.xctrunner';
export const SOURCE_URL = `https://github.com/${REPO}/releases/latest/download/source.json`;
export const LATEST_IPA_URL = `https://github.com/${REPO}/releases/latest/download/${IPA_NAME}`;
export const ICON_URL = `https://raw.githubusercontent.com/${REPO}/main/docs/ios/icon.png`;
export const PAGE_URL = `https://${REPO.split('/')[0]}.github.io/${REPO.split('/')[1]}/ios/`;

export const tagFor = (version) => `ios-agent-v${version}`;
export const ipaUrl = (version) => `https://github.com/${REPO}/releases/download/${tagFor(version)}/${IPA_NAME}`;

export function privacyFrom(infoPlist = {}) {
  const privacy = {};
  for (const [key, value] of Object.entries(infoPlist)) {
    if (key.endsWith('UsageDescription') && typeof value === 'string') privacy[key] = value;
  }
  return privacy;
}

export function buildSource({ version, date, size, sha256, infoPlist = {} }) {
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`version must be X.Y.Z, got ${version}`);
  if (!Number.isInteger(size) || size <= 0) throw new Error(`size must be a positive integer, got ${size}`);
  if (!/^[0-9a-f]{64}$/.test(sha256)) throw new Error('sha256 must be 64 lowercase hex characters');
  const appVersion = {
    version,
    buildVersion: version,
    date,
    localizedDescription: `Joyride agent ${version}, WebDriverAgent built unsigned by GitHub Actions from ${REPO}.`,
    downloadURL: ipaUrl(version),
    size,
    sha256,
  };
  if (infoPlist.MinimumOSVersion) appVersion.minOSVersion = String(infoPlist.MinimumOSVersion);
  return {
    name: 'Joyride',
    identifier: 'inc.fun.joyride.ios',
    sourceURL: SOURCE_URL,
    subtitle: 'The iPhone agent for Joyride, driven by your Mac.',
    description: 'Joyride Agent is the on-phone half of Joyride for iPhone. Install it here, then run the Joyride host on your Mac.',
    iconURL: ICON_URL,
    website: `https://github.com/${REPO}`,
    tintColor: '#206df3',
    apps: [{
      name: 'Joyride Agent',
      bundleIdentifier: BUNDLE_ID,
      developerName: 'Joyride contributors',
      subtitle: 'The agent the Joyride Mac host drives.',
      localizedDescription: [
        'Joyride Agent is WebDriverAgent (Apple XCTest UI automation as a small HTTP server), built from source by this repo\'s CI.',
        'It is not a standalone app: opening it does nothing useful. The Joyride host on your Mac starts it over USB, reads the screen and sends taps, swipes and typing for a Skydive session.',
        'It needs Developer Mode on the iPhone and a Mac running ios/wda/run-installed.sh and the joyride-ios host.',
      ].join('\n\n'),
      iconURL: ICON_URL,
      tintColor: '#206df3',
      category: 'developer',
      versions: [appVersion],
      appPermissions: { entitlements: [], privacy: privacyFrom(infoPlist) },
    }],
    news: [],
  };
}

function parseArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i += 2) {
    const key = argv[i];
    const value = argv[i + 1];
    if (!key?.startsWith('--') || value === undefined || value.startsWith('--')) {
      throw new Error(`bad argument near ${key ?? '(end)'}`);
    }
    opts[key.slice(2)] = value;
  }
  return opts;
}

export function main(argv) {
  const opts = parseArgs(argv);
  if (!opts.ipa || !opts.version) {
    throw new Error('usage: make-source.mjs --ipa FILE --version X.Y.Z [--info-plist JSON] [--date YYYY-MM-DD] [--out FILE]');
  }
  const ipa = readFileSync(opts.ipa);
  const source = buildSource({
    version: opts.version,
    date: opts.date ?? new Date().toISOString().slice(0, 10),
    size: ipa.length,
    sha256: createHash('sha256').update(ipa).digest('hex'),
    infoPlist: opts['info-plist'] ? JSON.parse(readFileSync(opts['info-plist'], 'utf8')) : {},
  });
  const json = `${JSON.stringify(source, null, 2)}\n`;
  if (opts.out) writeFileSync(opts.out, json);
  else process.stdout.write(json);
  return source;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    main(process.argv.slice(2));
  } catch (err) {
    console.error(err.message);
    process.exit(2);
  }
}
