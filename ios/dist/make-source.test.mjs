import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { BUNDLE_ID, SOURCE_URL, buildSource, main, privacyFrom } from './make-source.mjs';

const sha = 'a'.repeat(64);

test('source has the fields AltStore and SideStore read, and no marketplaceID', () => {
  const source = buildSource({ version: '0.1.0', date: '2026-12-20', size: 1234, sha256: sha });
  assert.equal(source.name, 'Joyride');
  assert.equal(source.identifier, 'inc.fun.joyride.ios');
  assert.equal(source.sourceURL, SOURCE_URL);
  assert.equal(source.sourceURL, 'https://github.com/rlaope/joyride/releases/latest/download/source.json');
  assert.equal(source.apps.length, 1);
  const [app] = source.apps;
  assert.equal(app.bundleIdentifier, BUNDLE_ID);
  assert.match(app.localizedDescription, /Mac host drives|host on your Mac/);
  assert.deepEqual(app.versions[0], {
    version: '0.1.0',
    buildVersion: '0.1.0',
    date: '2026-12-20',
    localizedDescription: app.versions[0].localizedDescription,
    downloadURL: 'https://github.com/rlaope/joyride/releases/download/ios-agent-v0.1.0/JoyrideAgent.ipa',
    size: 1234,
    sha256: sha,
  });
  assert.ok(!JSON.stringify(source).includes('marketplaceID'));
});

test('privacy keeps only UsageDescription strings; minOSVersion comes from Info.plist', () => {
  const infoPlist = {
    NSCameraUsageDescription: 'Access is necessary for automated testing.',
    NSSensorKitUsageDetail: { x: 1 },
    CFBundleIdentifier: BUNDLE_ID,
    MinimumOSVersion: '15.0',
  };
  assert.deepEqual(privacyFrom(infoPlist), { NSCameraUsageDescription: 'Access is necessary for automated testing.' });
  const source = buildSource({ version: '1.2.3', date: 'd', size: 1, sha256: sha, infoPlist });
  assert.equal(source.apps[0].versions[0].minOSVersion, '15.0');
  assert.deepEqual(source.apps[0].appPermissions.entitlements, []);
});

test('bad inputs are rejected', () => {
  assert.throws(() => buildSource({ version: 'v0.1', date: 'd', size: 1, sha256: sha }), /version/);
  assert.throws(() => buildSource({ version: '0.1.0', date: 'd', size: 0, sha256: sha }), /size/);
  assert.throws(() => buildSource({ version: '0.1.0', date: 'd', size: 1, sha256: 'xyz' }), /sha256/);
  assert.throws(() => main(['--version', '0.1.0']), /usage/);
});

test('CLI measures size and sha256 of the IPA it is given', () => {
  const dir = mkdtempSync(join(tmpdir(), 'make-source-'));
  try {
    const ipa = join(dir, 'JoyrideAgent.ipa');
    const plist = join(dir, 'Info.json');
    const out = join(dir, 'source.json');
    const bytes = Buffer.from('PK\u0003\u0004 not really a zip');
    writeFileSync(ipa, bytes);
    writeFileSync(plist, JSON.stringify({ NSMicrophoneUsageDescription: 'mic', MinimumOSVersion: '15.0' }));
    main(['--ipa', ipa, '--version', '0.1.0', '--info-plist', plist, '--date', '2026-12-20', '--out', out]);
    const written = JSON.parse(readFileSync(out, 'utf8'));
    const version = written.apps[0].versions[0];
    assert.equal(version.size, bytes.length);
    assert.equal(version.sha256, createHash('sha256').update(bytes).digest('hex'));
    assert.deepEqual(written.apps[0].appPermissions.privacy, { NSMicrophoneUsageDescription: 'mic' });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
