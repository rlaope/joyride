import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, chmodSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AccessUnitSplitter, ffmpegArgs, startVideo } from '../src/video.mjs';

const hex = (s) => Buffer.from(s.replace(/\s+/g, ''), 'hex');
const SPS = '00000001 6742c01e';
const PPS = '00000001 68ce3c80';
const IDR = '00000001 65 88 8401';       // first_mb_in_slice 0 (ue "1")
const IDR_2ND = '00000001 65 4c 8401';   // first_mb_in_slice 1: second slice of the same picture
const P = '00000001 41 9a 1234';
// Shaped like ffmpeg -f h264 output: SPS/PPS/SEI before each IDR, 3-byte start codes on later slices.
const STREAM = hex(`${SPS} ${PPS} 00000001 0605ff80 ${IDR} 000001 65 4c 8401 ${P} 000001 41 9a 5678 ${SPS} ${PPS} ${IDR}`);

function split(chunks) {
  const out = [];
  const s = new AccessUnitSplitter((data, keyframe) => out.push({ data, keyframe }));
  for (const c of chunks) s.push(c);
  s.flush();
  return out;
}

test('splitter cuts access units at first slices and parameter sets', () => {
  const units = split([STREAM]);
  assert.equal(units.length, 4);
  assert.deepEqual(units.map((u) => u.keyframe), [true, false, false, true]);
  assert.deepEqual(units[0].data, hex(`${SPS} ${PPS} 00000001 0605ff80 ${IDR} ${IDR_2ND}`));
  assert.deepEqual(units[1].data, hex(P));
  assert.deepEqual(units[2].data, hex('00000001 41 9a 5678'));
  assert.deepEqual(units[3].data, hex(`${SPS} ${PPS} ${IDR}`));
});

test('splitter gives the same units for any chunking and cuts at AUD', () => {
  const whole = split([STREAM]);
  for (const size of [1, 2, 3, 5, 7]) {
    const chunks = [];
    for (let i = 0; i < STREAM.length; i += size) chunks.push(STREAM.subarray(i, i + size));
    assert.deepEqual(split(chunks), whole, `chunk ${size}`);
  }
  const aud = split([hex(`00000001 0910 ${P} 00000001 0910 ${P}`)]);
  assert.deepEqual(aud.map((u) => u.data), [hex(`00000001 0910 ${P}`), hex(`00000001 0910 ${P}`)]);
});

test('splitter holds a unit back until it is complete', () => {
  const out = [];
  const s = new AccessUnitSplitter((data) => out.push(data));
  s.push(hex(`${SPS} ${PPS} ${IDR}`));
  assert.equal(out.length, 0);
  s.push(hex(P)); // the trailing NAL stays open until the next start code or flush()
  assert.equal(out.length, 0);
  s.push(hex('00000001 41 9a'));
  assert.equal(out.length, 1);
  assert.deepEqual(out[0], hex(`${SPS} ${PPS} ${IDR}`));
  s.flush();
  assert.equal(out.length, 3);
  s.flush();
  assert.equal(out.length, 3);
});

test('splitter puts SPS/PPS in front of an IDR that arrives without them', () => {
  const units = split([hex(`${SPS} ${PPS} ${IDR} ${P} 00000001 0910 ${IDR}`)]);
  assert.equal(units.length, 3);
  assert.deepEqual(units[2], { data: hex(`00000001 0910 ${SPS} ${PPS} ${IDR}`), keyframe: true });
});

test('ffmpeg arguments: exact size, fps, baseline, 1.5 Mbps, Annex-B on stdout', () => {
  const args = ffmpegArgs({ mjpegUrl: 'http://127.0.0.1:9100', width: 540, height: 1174, fps: 30, encoder: 'libx264' });
  const at = (k) => args[args.indexOf(k) + 1];
  assert.equal(at('-i'), 'http://127.0.0.1:9100');
  assert.equal(at('-vf'), 'scale=540:1174,fps=30');
  assert.equal(at('-profile:v'), 'baseline');
  assert.equal(at('-b:v'), '1.5M');
  assert.equal(at('-g'), '30');
  assert.equal(at('-bf'), '0');
  assert.equal(at('-f'), 'mjpeg');
  assert.equal(args.at(-1), 'pipe:1');
  assert.equal(args.at(-2), 'h264');
  assert.ok(ffmpegArgs({ mjpegUrl: 'u', width: 2, height: 2, fps: 30, encoder: 'h264_videotoolbox' }).includes('h264_videotoolbox'));
});

// A stand-in ffmpeg: writes canned Annex-B then waits to be killed (or fails for videotoolbox).
function fakeFfmpeg(dir, { failVideotoolbox }) {
  const file = join(dir, 'ffmpeg');
  writeFileSync(file, `#!/usr/bin/env node
if (${failVideotoolbox} && process.argv.includes('h264_videotoolbox')) { console.error('no encoder'); process.exit(1); }
process.stdout.write(Buffer.from('${STREAM.toString('hex')}', 'hex'));
setInterval(() => {}, 1000);
`);
  chmodSync(file, 0o755);
  return file;
}

test('startVideo stamps each unit, falls back to libx264, and stop() ends ffmpeg', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'joyride-video-'));
  try {
    const units = [];
    const errors = [];
    const v = startVideo({
      mjpegUrl: 'http://127.0.0.1:1', width: 540, height: 1174,
      ffmpeg: fakeFfmpeg(dir, { failVideotoolbox: true }),
      onAccessUnit: (u) => units.push(u), onError: (e) => errors.push(e),
    });
    const deadline = Date.now() + 5000;
    while (units.length < 4 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20));
    assert.equal(v.requestKeyFrame(), false);
    await v.stop();
    assert.deepEqual(errors, []);
    assert.equal(units.length, 4);
    assert.deepEqual(units.map((u) => u.keyframe), [true, false, false, true]);
    for (let i = 0; i < units.length; i++) {
      const u = units[i];
      assert.equal(u.width, 540);
      assert.equal(u.height, 1174);
      const sei = u.data.indexOf(hex('00000001 06 0528768bb58b6d65473fa68d5354494d4503'));
      assert.ok(sei >= 0, 'STIME SEI present');
      const sec = u.data.readUInt32BE(sei + 5 + 18);
      const frac = u.data.readUInt32BE(sei + 5 + 22);
      assert.equal(sec, Math.floor(u.ntpMs / 1000));
      assert.equal(Number((BigInt(frac) * 1000n) >> 32n), u.ntpMs % 1000);
      if (i) assert.ok(u.ntpMs > units[i - 1].ntpMs, 'NTP ms strictly increasing');
    }
    assert.ok(Math.abs(units[0].ntpMs - (Date.now() + 2_208_988_800_000)) < 5000);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
