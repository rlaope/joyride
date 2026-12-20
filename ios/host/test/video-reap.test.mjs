// fix5: a forced process.exit() while video.stop() waits on a stalled ffmpeg
// must still kill ffmpeg (the exit reaper stays until ffmpeg really exits).
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtempSync, writeFileSync, chmodSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const video = fileURLToPath(new URL('../src/video.mjs', import.meta.url));

test('fix5: process.exit during stop() still kills a stalled ffmpeg', {timeout:15000}, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'joyride-reap-'));
  try {
    const pidFile = join(dir, 'pid');
    // Stand-in ffmpeg: writes one IDR, then ignores SIGTERM and stays alive.
    const ff = join(dir, 'ffmpeg-stuck');
    writeFileSync(ff, `#!/usr/bin/env node
require('fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
process.on('SIGTERM', () => {});
process.stdout.write(Buffer.from('00000001674200' + '0000000168ce3c80' + '0000000165888401' + '00000001419a1234', 'hex'));
setInterval(() => {}, 1000);
`);
    chmodSync(ff, 0o755);
    const host = join(dir, 'host.mjs');
    writeFileSync(host, `import {startVideo} from ${JSON.stringify(video)};
import {existsSync} from 'node:fs';
const v = startVideo({mjpegUrl:'u', width:2, height:2, ffmpeg:${JSON.stringify(ff)}, onAccessUnit:() => {}, onError:() => {}});
// Wait until the stand-in is really running (node start-up is slow under load).
const t = Date.now();
while (!existsSync(${JSON.stringify(pidFile)}) && Date.now() - t < 8000) await new Promise(r => setTimeout(r, 20));
await new Promise(r => setTimeout(r, 200));
v.stop();                       // SIGTERM is ignored; stop() now waits up to 1 s
setTimeout(() => process.exit(130), 50);  // the forced exit lands mid-stop
`);
    const child = spawn(process.execPath, [host], {stdio:'ignore'});
    const [code] = await new Promise(r => child.on('close', (...a) => r(a)));
    assert.equal(code, 130);
    const pid = Number(readFileSync(pidFile, 'utf8'));
    await new Promise(r => setTimeout(r, 200));
    let alive = true;
    try { process.kill(pid, 0); } catch { alive = false; }
    if (alive) process.kill(pid, 'SIGKILL');
    assert.equal(alive, false, 'ffmpeg outlived the forced exit');
  } finally {
    rmSync(dir, {recursive:true, force:true});
  }
});
