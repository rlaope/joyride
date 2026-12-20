// Live check against the shared simulator's WDA MJPEG server (no WDA session needed).
// Run: JOYRIDE_IOS_LIVE=1 node --test test/video.live.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startVideo } from '../src/video.mjs';
import { captureSize } from '../src/h264.mjs';

const live = process.env.JOYRIDE_IOS_LIVE === '1';
const mjpegUrl = process.env.JOYRIDE_IOS_MJPEG ?? 'http://127.0.0.1:9100';
const STIME = Buffer.from('000000010605' + '28768bb58b6d65473fa68d5354494d4503', 'hex');

test('live: WDA MJPEG -> H.264 baseline access units with STIME SEI', { skip: !live && 'set JOYRIDE_IOS_LIVE=1', timeout: 30000 }, async () => {
  const { width, height } = captureSize(402, 874);
  const units = [];
  const errors = [];
  const t0 = Date.now();
  let firstAt = 0;
  const video = startVideo({ mjpegUrl, width, height, onError: (e) => errors.push(e),
    onAccessUnit: (u) => { if (!firstAt) firstAt = Date.now(); units.push(u); } });
  // ffmpeg + WDA usually produce the first picture in ~0.6 s but have stalled for up
  // to ~4 s; the 3 s window counts from the first access unit.
  while (!firstAt && Date.now() - t0 < 10000) await new Promise((r) => setTimeout(r, 20));
  const startupMs = firstAt - t0;
  await new Promise((r) => setTimeout(r, Math.max(0, firstAt + 3000 - Date.now())));
  await video.stop();
  const count = units.length;
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(units.length, count, 'no access units after stop()');
  assert.deepEqual(errors, []);

  const ntp = units.map((u) => u.ntpMs);
  assert.ok(firstAt, 'first access unit within 10 s');
  console.log(`# first unit after ${startupMs} ms; ${count} access units in the next 3 s, keyframes ${units.filter((u) => u.keyframe).length}, ` +
    `first ntp ${ntp[0]}, last ntp ${ntp.at(-1)}, bytes ${units.reduce((n, u) => n + u.data.length, 0)}`);
  assert.ok(count >= 20, `>= 20 access units in 3 s (got ${count})`);
  assert.equal(units[0].keyframe, true, 'first unit is a keyframe');
  for (let i = 0; i < count; i++) {
    const u = units[i];
    assert.equal(u.width, width);
    assert.equal(u.height, height);
    const at = u.data.indexOf(STIME);
    assert.ok(at >= 0, `unit ${i} carries the STIME SEI`);
    assert.equal(u.data.readUInt32BE(at + 5 + 18), Math.floor(u.ntpMs / 1000));
    if (i) assert.ok(u.ntpMs > ntp[i - 1], `NTP increases at unit ${i}`);
  }

  const dir = mkdtempSync(join(tmpdir(), 'joyride-video-live-'));
  try {
    const file = join(dir, 'capture.h264');
    writeFileSync(file, Buffer.concat(units.map((u) => u.data)));
    const probe = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-count_frames', '-select_streams', 'v:0',
      '-show_entries', 'stream=codec_name,profile,width,height,nb_read_frames', '-of', 'json', file]).toString()).streams[0];
    console.log(`# ffprobe ${JSON.stringify(probe)}`);
    assert.equal(probe.codec_name, 'h264');
    assert.match(probe.profile, /Baseline/);
    assert.equal(probe.width, width);
    assert.equal(probe.height, height);
    assert.equal(Number(probe.nb_read_frames), count);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
