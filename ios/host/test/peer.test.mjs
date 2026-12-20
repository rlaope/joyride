// runSession against the in-process fake Skydive server, with a fake WDA
// device and synthetic H.264. No simulator, ffmpeg or network needed.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {RTCPeerConnection} from 'werift';
import {peerConfig, runSession} from '../src/peer.mjs';
import {WdaDevice} from '../src/device.mjs';
import {SignalingError} from '../src/signal.mjs';
import {timedSample} from '../src/h264.mjs';
import {click, fakeServer, hangup, move} from './peer-server.mjs';

const nal = (type, n) => Buffer.concat([Buffer.from([0, 0, 0, 1, type]), Buffer.alloc(n, 0x55)]);

function fakeDevice() {
  const calls = [];
  return {
    calls, size:undefined,
    async open() { calls.push('open'); this.size = {width:402, height:874}; return this.size; },
    async home() { calls.push('home'); },
    async request(method, path) { calls.push(method + ' ' + path); return {value:{scale:3}}; },
    async configureStream(settings) { calls.push(['stream', settings]); },
    async tap(x, y) { calls.push(['tap', x, y]); },
    async close() { calls.push('close'); },
  };
}

// 30 fps synthetic access units, an IDR every 10th; records stop().
function fakeVideo() {
  const state = {started:undefined, starts:[], stopped:false};
  state.start = ({width, height, onAccessUnit}) => {
    state.started = {width, height};
    state.starts.push({width, height});
    // One clock across restarts, as startVideo stamps from Date.now().
    let n = 0;
    state.ntp ??= 3_900_000_000_000;
    const timer = setInterval(() => {
      const keyframe = n++ % 10 === 0;
      const au = keyframe ? Buffer.concat([nal(7, 8), nal(8, 4), nal(5, 3000)]) : nal(1, 600);
      const ntp = state.ntp += 33;
      onAccessUnit({data:timedSample(au, ntp, n * 33000), ntpMs:ntp, keyframe, width, height});
    }, 33);
    return {requestKeyFrame:() => false, async stop() { clearInterval(timer); state.stopped = true; }};
  };
  return state;
}

test('offer carries only H.264 and Opus, max-bundle, and no STUN candidates', async () => {
  const pc = new RTCPeerConnection(peerConfig);
  try {
    pc.addTransceiver('audio', {direction:'sendonly'});
    pc.addTransceiver('video', {direction:'sendonly'});
    pc.createDataChannel('', {negotiated:true, id:0});
    await pc.setLocalDescription(await pc.createOffer());
    if (pc.iceGatheringState !== 'complete') await pc.iceGatheringStateChange.watch(s => s === 'complete', 5000);
    const sdp = pc.localDescription.sdp;
    const rtpmaps = sdp.match(/a=rtpmap:\d+ \S+/g).map(l => l.split(' ')[1]);
    assert.deepEqual(rtpmaps, ['opus/48000/2', 'H264/90000']);
    assert.match(sdp, /packetization-mode=1;profile-level-id=42e01f/);
    assert.match(sdp, /a=group:BUNDLE 0 1 2/);
    assert.doesNotMatch(sdp, /typ srflx|typ relay/);
  } finally { await pc.close(); }
});

test('a kernel click reaches the device as a mapped tap, hangup ends and tears down', async () => {
  const server = fakeServer(), device = fakeDevice(), video = fakeVideo(), labels = [];
  const ended = runSession({task:'Open Safari', device, video, signal:server, credentials:{token:'unused'},
    log:line => labels.push(line)});
  try {
    const text = await server.accept();
    assert.equal(text.text, 'Open Safari');
    assert.equal(text.source, 'typed');
    assert.deepEqual(video.started, {width:540, height:1174});
    const {results} = await server.commands(0, [['m', move(211, 1082)], ['c', click]]);
    assert.deepEqual(results, [{command_id:'m', status:'succeeded'}, {command_id:'c', status:'succeeded'}]);
    const tap = device.calls.find(c => c[0] === 'tap');
    assert.ok(Math.abs(tap[1] - 211 * 402 / 540) < 1e-9 && Math.abs(tap[2] - 1082 * 874 / 1174) < 1e-9, String(tap));
    const mark = server.received.length;
    await server.commands(1, [['h', hangup]]);
    await server.next('session.close', mark);
    const outcome = await ended;
    assert.deepEqual(outcome, {ok:true, reason:null, accessDenied:false, timedOut:false});
    assert.equal(server.offers, 1);
    assert.equal(device.calls[0], 'open');
    assert.equal(device.calls[1], 'home');
    assert.equal(device.calls.at(-1), 'close');
    assert.ok(video.stopped);
    assert.deepEqual(labels, ['Connecting to Skydive', 'Connected']);
  } finally { await server.close(); }
});

test('a pre-creation access refusal ends with accessDenied and still tears down', async () => {
  const server = fakeServer(), device = fakeDevice(), video = fakeVideo();
  const ended = runSession({task:'Open Safari', device, video, signal:server, log() {}});
  try {
    await server.open;
    server.send({type:'error', error:{code:'access_denied', message:'skydive access required'}});
    const outcome = await ended;
    assert.equal(outcome.accessDenied, true);
    assert.equal(outcome.reason, 'Skydive access denied');
    assert.equal(device.calls.at(-1), 'close');
    assert.ok(video.stopped);
  } finally { await server.close(); }
});

test('a signaling refusal maps to the HTTP category; abort stops; both release WDA and ffmpeg', async () => {
  for (const [signal, abort, expect] of [
    [{exchange:async () => { throw new SignalingError(403, 'forbidden'); }}, undefined,
      {ok:false, reason:'Skydive HTTP 403 forbidden', accessDenied:true, timedOut:false}],
    [{exchange:() => new Promise(() => {})}, AbortSignal.timeout(1500),
      {ok:false, reason:'Stopped', accessDenied:false, timedOut:false}],
  ]) {
    const device = fakeDevice(), video = fakeVideo();
    const outcome = await runSession({task:'x', device, video, signal, abort, log() {}});
    assert.deepEqual(outcome, expect);
    assert.equal(device.calls.at(-1), 'close');
    assert.ok(video.stopped);
  }
});

test('WDA failure before video ends the session without starting ffmpeg', async () => {
  const device = fakeDevice(), video = fakeVideo();
  device.open = async () => { throw Error('connect ECONNREFUSED'); };
  const outcome = await runSession({task:'x', device, video, signal:{exchange() { throw Error('no'); }}, log() {}});
  assert.equal(outcome.reason, 'WDA failed');
  assert.equal(video.started, undefined);
  assert.equal(device.calls.at(-1), 'close');
});

test('item 6: a rotation restarts video at the new size, remaps points and retires the old window', {timeout:20_000}, async () => {
  const server = fakeServer(), device = fakeDevice(), video = fakeVideo();
  device.window = {width:402, height:874};
  device.windowSize = async function () { this.calls.push('size'); return {...this.window}; };
  const ended = runSession({task:'Rotate', device, video, signal:server, log() {}});
  try {
    await server.accept();
    assert.deepEqual(video.starts, [{width:540, height:1174}]);
    await server.until(() => server.frames.count > 2, 15000, 'portrait frames');
    const portrait = server.frames.latest;  // a picture of the old window
    device.window = {width:874, height:402};  // the app turns to landscape
    await server.until(() => video.starts.length === 2, 5000, 'video restart');
    assert.deepEqual(video.starts[1], {width:1174, height:540});
    assert.deepEqual(device.size, {width:874, height:402});
    // A command aimed at the portrait picture is refused: no tap.
    const mark = server.received.length;
    server.send({type:'computer.commands', batch_seq:0, updates:[
      {op:'ready', command_id:'old', input_video_capture_ntp_ms:portrait, command:move(270, 587)},
      {op:'ready', command_id:'oldc', input_video_capture_ntp_ms:portrait, command:click}]});
    const stale = await server.until(() => {
      const all = server.received.slice(mark).filter(e => e.type === 'computer.command.results').flatMap(e => e.results);
      return all.length >= 2 && all;
    }, 15000, 'stale results');
    assert.ok(stale.every(r => r.status !== 'succeeded'), JSON.stringify(stale));
    assert.equal(device.calls.filter(c => c[0] === 'tap').length, 0);
    // The centre of the new picture lands on the centre of the new window.
    const {results} = await server.commands(1, [['m', move(587, 270)], ['c', click]]);
    assert.deepEqual(results.map(r => r.status), ['succeeded', 'succeeded']);
    const taps = device.calls.filter(c => c[0] === 'tap');
    assert.equal(taps.length, 1);
    assert.ok(Math.abs(taps[0][1] - 437) < 1e-9 && Math.abs(taps[0][2] - 201) < 1e-9, String(taps[0]));
    await server.commands(2, [['h', hangup]]);
    assert.equal((await ended).ok, true);
    assert.equal(device.calls.at(-1), 'close');
  } finally { await server.close(); }
});

test('item 4: runSession hands signaling an AbortSignal and aborts it on teardown', {timeout:10_000}, async () => {
  const device = fakeDevice(), video = fakeVideo();
  let passed;
  const outcome = await runSession({task:'x', device, video, log() {}, abort:AbortSignal.timeout(300),
    signal:{exchange:(sdp, options) => { passed = options.signal; return new Promise(() => {}); }}});
  assert.equal(outcome.reason, 'Stopped');
  assert.ok(passed instanceof AbortSignal, 'exchange got a signal');
  assert.equal(passed.aborted, true);
});

// A real WdaDevice on a fake WDA whose chosen route never answers and whose
// fetch ignores the abort signal: the worst case for teardown.
function hungWda(hangOn) {
  const calls = [];
  const fetch = (url, {method}) => {
    const path = new URL(url).pathname;
    calls.push(method + ' ' + path);
    const reply = obj => Promise.resolve({ok:true, status:200, text:async () => JSON.stringify(obj)});
    if (hangOn(method, path)) return new Promise(() => {});
    if (method === 'POST' && path === '/session') return reply({sessionId:'S1'});
    if (path.endsWith('/window/size')) return reply({value:{width:402, height:874}});
    return reply({value:null});
  };
  return {calls, device:new WdaDevice({fetch, timeoutMs:60_000, createTimeoutMs:60_000})};
}

test('item 3: teardown is bounded when a WDA request hangs during opening', {timeout:10_000}, async () => {
  for (const [what, hangOn, deletes] of [
    ['POST /session', (m, p) => m === 'POST' && p === '/session', 0],
    ['GET window/size', (m, p) => p.endsWith('/window/size'), 1],
    ['POST /wda/homescreen', (m, p) => p === '/wda/homescreen', 1],
  ]) {
    const {calls, device} = hungWda(hangOn), video = fakeVideo();
    const started = Date.now();
    const outcome = await runSession({task:'x', device, video, signal:{exchange:() => new Promise(() => {})},
      abort:AbortSignal.timeout(50), log() {}});
    const took = Date.now() - started;
    assert.equal(outcome.reason, 'Stopped', what);
    assert.ok(took < 4000, `${what}: teardown took ${took} ms`);
    assert.equal(calls.filter(c => c === 'DELETE /session/S1').length, deletes, what);
    assert.equal(video.started, undefined, what);
  }
});

// The fake WDA answers POST /session only when told to (after `delay` ms, or
// never), the worst case for a cancel that races session creation.
function slowCreateWda(delay) {
  const calls = [];
  const reply = obj => ({ok:true, status:200, text:async () => JSON.stringify(obj)});
  const fetch = async (url, {method}) => {
    const path = new URL(url).pathname;
    calls.push(method + ' ' + path);
    if (method === 'POST' && path === '/session') {
      await new Promise(r => setTimeout(r, delay));
      return reply({sessionId:'S1'});
    }
    if (path.endsWith('/window/size')) return reply({value:{width:402, height:874}});
    return reply({value:null});
  };
  return {calls, device:new WdaDevice({fetch})};
}

test('fix2 item 1: an already aborted session never creates a WDA session', async () => {
  const {calls, device} = slowCreateWda(0);
  const outcome = await runSession({task:'x', device, video:fakeVideo(), log() {}, abort:AbortSignal.abort(),
    signal:{exchange:() => new Promise(() => {})}});
  assert.equal(outcome.reason, 'Stopped');
  const posts = calls.filter(c => c === 'POST /session').length;
  const deletes = calls.filter(c => c === 'DELETE /session/S1').length;
  assert.ok(posts === 0 || deletes === 1, calls.join(','));
  assert.equal(device.session, undefined);
});

test('fix2 item 1: abort while POST /session is in flight still DELETEs the session', {timeout:10_000}, async (t) => {
  t.mock.method(console, 'error', () => {});
  // Answer within the teardown grace: closed before runSession returns.
  let {calls, device} = slowCreateWda(200);
  let outcome = await runSession({task:'x', device, video:fakeVideo(), log() {}, abort:AbortSignal.timeout(50),
    signal:{exchange:() => new Promise(() => {})}});
  assert.equal(outcome.reason, 'Stopped');
  assert.deepEqual(calls, ['POST /session', 'DELETE /session/S1']);
  // Answer after the grace: teardown stays bounded, DELETE follows the answer.
  ({calls, device} = slowCreateWda(3500));
  const started = Date.now();
  outcome = await runSession({task:'x', device, video:fakeVideo(), log() {}, abort:AbortSignal.timeout(50),
    signal:{exchange:() => new Promise(() => {})}});
  assert.ok(Date.now() - started < 3500, `teardown took ${Date.now() - started} ms`);
  assert.deepEqual(calls, ['POST /session']);
  await new Promise(r => setTimeout(r, 600));
  assert.deepEqual(calls, ['POST /session', 'DELETE /session/S1']);
  assert.equal(device.session, undefined);
});

test('fix2 item 1 live: a real WDA session accepted after abort is DELETEd', {skip:process.env.JOYRIDE_IOS_LIVE !== '1' && 'set JOYRIDE_IOS_LIVE=1', timeout:30_000}, async () => {
  const base = process.env.JOYRIDE_WDA_URL ?? 'http://127.0.0.1:8100';
  const sessionId = async () => (await (await fetch(base + '/status', {signal:AbortSignal.timeout(4000)})).json()).sessionId;
  assert.equal(await sessionId(), null);
  const abort = new AbortController();
  let created, deletes = 0;
  // Real WDA; only delivery of the POST /session answer is held back 200 ms.
  const device = new WdaDevice({baseUrl:base, fetch:async (url, options) => {
    if (options.method === 'DELETE') deletes++;
    const response = await fetch(url, options);
    if (options.method !== 'POST' || new URL(url).pathname !== '/session') return response;
    const json = await response.json();
    created = json.sessionId ?? json.value?.sessionId;
    setTimeout(() => abort.abort(), 50);
    await new Promise(r => setTimeout(r, 200));
    return new Response(JSON.stringify(json));
  }});
  try {
    const outcome = await runSession({task:'x', device, abort:abort.signal, log() {},
      video:{start() { throw Error('unexpected video'); }}, signal:{exchange() { throw Error('unexpected signaling'); }}});
    assert.equal(outcome.reason, 'Stopped');
    assert.ok(created);
    assert.equal(deletes, 1);
    const until = Date.now() + 1000;
    let now = await sessionId();
    while (now !== null && Date.now() < until) { await new Promise(r => setTimeout(r, 100)); now = await sessionId(); }
    assert.equal(now, null);
  } finally {
    if (created && await sessionId() === created)
      await fetch(`${base}/session/${created}`, {method:'DELETE', signal:AbortSignal.timeout(5000)});
  }
});

test('fix2 item 4: a cancel during the screen-scale read sends no stream settings', {timeout:10_000}, async () => {
  const abort = new AbortController();
  const {calls, device} = hungWda((m, p) => {
    if (p !== '/wda/screen') return false;
    abort.abort();
    return true;
  });
  const outcome = await runSession({task:'x', device, video:fakeVideo(), log() {}, abort:abort.signal,
    signal:{exchange:() => new Promise(() => {})}});
  assert.equal(outcome.reason, 'Stopped');
  assert.ok(calls.includes('GET /wda/screen'));
  assert.equal(calls.filter(c => c.endsWith('/appium/settings')).length, 0, calls.join(','));
  assert.equal(calls.at(-1), 'DELETE /session/S1');
});
