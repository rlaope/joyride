// Live loopback: the real host (WDA session, WDA MJPEG -> ffmpeg -> werift
// H.264) against an in-process stand-in for /realtime/sd. The fake server
// names a picture by the STIME time it decoded from the RTP, sends a kernel
// `move` + `click` on the Safari dock icon, and hangs up. Passing means a
// kernel command became a WDA tap on the simulator.
// Run: JOYRIDE_IOS_LIVE=1 node --test test/e2e-loopback.test.mjs
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {WdaDevice} from '../src/device.mjs';
import {runSession} from '../src/peer.mjs';
import {click, fakeServer, hangup, move} from './peer-server.mjs';

const live = process.env.JOYRIDE_IOS_LIVE === '1';
const baseUrl = process.env.JOYRIDE_IOS_WDA ?? 'http://127.0.0.1:8100';
const mjpegUrl = process.env.JOYRIDE_IOS_MJPEG ?? 'http://127.0.0.1:9100';
// Safari in the dock of the simulator's home screen, in 540x1174 picture px.
const SAFARI = [211, 1082];

const ffmpegs = () => {
  try { return execFileSync('pgrep', ['-f', 'ffmpeg.*' + new URL(mjpegUrl).port], {encoding:'utf8'}).trim(); }
  catch { return ''; }
};

test('live loopback: a kernel click lands as a WDA tap and opens Safari', {skip:!live && 'set JOYRIDE_IOS_LIVE=1', timeout:90000}, async t => {
  const probe = new WdaDevice({baseUrl});  // never opens a session: status and activeApp only
  const status = await probe.request('GET', '/status');
  assert.ok(status.value?.ready !== false, 'WDA not ready');
  assert.equal(ffmpegs(), '', 'another ffmpeg is already reading the MJPEG stream');

  const device = new WdaDevice({baseUrl}), taps = [];
  const tap = device.tap.bind(device);
  device.tap = (x, y) => { taps.push([x, y]); return tap(x, y); };
  const server = fakeServer({log:line => t.diagnostic(line)});
  const t0 = Date.now(), lines = [];
  const ended = runSession({task:'Open Safari', device, video:{mjpegUrl}, signal:server,
    log:line => lines.push(line)});
  try {
    const text = await server.accept();
    assert.equal(text.text, 'Open Safari');
    t.diagnostic(`accepted after ${Date.now() - t0} ms`);
    // Home was pressed during setup; the picture is the home screen once video flows.
    await server.until(() => server.frames.count >= 15, 20000, '15 frames');
    t.diagnostic(`frames ${server.frames.count}, keyframes ${server.frames.keyframes} after ${Date.now() - t0} ms`);
    assert.equal(await probe.activeApp(), 'com.apple.springboard');

    const {stamp, results} = await server.commands(0, [['move', move(...SAFARI)], ['click', click]]);
    t.diagnostic(`results on picture ${stamp}: ${JSON.stringify(results)}`);
    assert.deepEqual(results.map(r => r.status), ['succeeded', 'succeeded']);
    assert.equal(taps.length, 1);
    assert.ok(Math.abs(taps[0][0] - SAFARI[0] * device.size.width / 540) < 0.01, String(taps[0]));
    assert.ok(Math.abs(taps[0][1] - SAFARI[1] * device.size.height / 1174) < 0.01, String(taps[0]));

    let app;
    for (const deadline = Date.now() + 8000; Date.now() < deadline; await new Promise(r => setTimeout(r, 250)))
      if ((app = await probe.activeApp()) === 'com.apple.mobilesafari') break;
    t.diagnostic(`active app after tap: ${app}`);
    assert.equal(app, 'com.apple.mobilesafari');

    const mark = server.received.length;
    await server.commands(1, [['hangup', hangup]]);
    await server.next('session.close', mark);
    const outcome = await ended;
    t.diagnostic(`outcome ${JSON.stringify(outcome)}; host log ${JSON.stringify(lines)}`);
    assert.deepEqual(outcome, {ok:true, reason:null, accessDenied:false, timedOut:false});
  } finally {
    await Promise.race([ended, new Promise(r => setTimeout(r, 15000))]);
    await server.close();
    // Leave the shared simulator on its home screen.
    await probe.home().catch(() => {});
  }
  const after = await probe.request('GET', '/status');
  t.diagnostic(`WDA sessionId after: ${after.sessionId ?? null}; ffmpeg after: '${ffmpegs()}'`);
  assert.equal(after.sessionId ?? null, null);
  assert.equal(ffmpegs(), '');
});
