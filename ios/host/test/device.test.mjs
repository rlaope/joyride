import test from 'node:test';
import assert from 'node:assert/strict';
import {WdaDevice, createDispatch} from '../src/device.mjs';

// Fake WDA: records every request, answers like WDA on the simulator.
function fakeWda({size = {width:402, height:874}} = {}) {
  const calls = [];
  async function fetch(url, {method, body}) {
    const path = new URL(url).pathname;
    const json = body ? JSON.parse(body) : undefined;
    calls.push({method, path, body:json});
    let value = null;
    if (method === 'POST' && path === '/session') return reply({sessionId:'S1', value:{sessionId:'S1'}});
    if (path.endsWith('/window/size')) value = size;
    if (path === '/wda/activeAppInfo') value = {bundleId:'com.apple.Preferences'};
    return reply({value, sessionId:'S1'});
  }
  const reply = obj => ({ok:true, status:200, text:async () => JSON.stringify(obj)});
  return {calls, fetch};
}

async function setup({window = 7, pic = {width:540, height:1174}} = {}) {
  const wda = fakeWda();
  const device = new WdaDevice({fetch:wda.fetch});
  await device.open();
  wda.calls.length = 0;
  const state = {window, pic};
  const dispatch = createDispatch(device, {picture:() => state.pic, inputWindow:() => state.window});
  return {wda, device, dispatch, state};
}

const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} != ${expected}`);

test('open creates a session and returns the window size in points', async () => {
  const wda = fakeWda();
  const device = new WdaDevice({fetch:wda.fetch});
  assert.deepEqual(await device.open(), {width:402, height:874});
  assert.deepEqual(wda.calls.map(c => c.method + ' ' + c.path), ['POST /session', 'GET /session/S1/window/size']);
  assert.deepEqual(wda.calls[0].body, {capabilities:{alwaysMatch:{}}});
  await device.close();
  assert.equal(wda.calls.at(-1).method + ' ' + wda.calls.at(-1).path, 'DELETE /session/S1');
});

test('click scales picture pixels to points and taps', async () => {
  const {wda, dispatch} = await setup();
  assert.equal(await dispatch('click', {x:270, y:587, mouse_button:'left', input_window:7, stream_id:'s'}), true);
  assert.equal(wda.calls.length, 1);
  assert.equal(wda.calls[0].path, '/session/S1/wda/tap');
  near(wda.calls[0].body.x, 270 * 402 / 540);
  near(wda.calls[0].body.y, 587 * 874 / 1174);
  // Corner pixel maps to the origin; last pixel stays inside the screen.
  await dispatch('click', {x:539, y:1173, mouse_button:'left', input_window:7});
  assert.ok(wda.calls[1].body.x < 402 && wda.calls[1].body.y < 874);
});

test('right click is a 600 ms touchAndHold', async () => {
  const {wda, dispatch} = await setup();
  assert.equal(await dispatch('click', {x:54, y:117, mouse_button:'right', input_window:7}), true);
  assert.equal(wda.calls[0].path, '/session/S1/wda/touchAndHold');
  near(wda.calls[0].body.x, 54 * 402 / 540);
  assert.equal(wda.calls[0].body.duration, 0.6);
});

test('points outside the picture are rejected without a device call', async () => {
  const {wda, dispatch} = await setup();
  for (const [x, y] of [[540, 10], [10, 1174], [-1, 10], [10, NaN], [undefined, 3]])
    assert.equal(await dispatch('click', {x, y, mouse_button:'left', input_window:7}), false);
  assert.equal(await dispatch('drag', {from_x:10, from_y:10, to_x:600, to_y:10, input_window:7}), false);
  assert.equal(await dispatch('skydive_cursor', {x:999, y:1, input_window:7}), false);
  assert.equal(wda.calls.length, 0);
});

test('a stale or missing input_window is rejected', async () => {
  const {wda, dispatch, state} = await setup();
  assert.equal(await dispatch('click', {x:1, y:1, mouse_button:'left', input_window:6}), false);
  assert.equal(await dispatch('click', {x:1, y:1, mouse_button:'left'}), false);
  assert.equal(await dispatch('type_text', {text:'hi', input_window:6}), false);
  assert.equal(await dispatch('press_key', {key:'Return', input_window:6}), false);
  state.window = 8;  // rotation / new window
  assert.equal(await dispatch('click', {x:1, y:1, mouse_button:'left', input_window:7}), false);
  assert.equal(wda.calls.length, 0);
  assert.equal(await dispatch('click', {x:1, y:1, mouse_button:'left', input_window:8}), true);
});

test('one-shot drag is one W3C touch action with scaled points', async () => {
  const {wda, dispatch} = await setup();
  assert.equal(await dispatch('drag', {from_x:270, from_y:1000, to_x:270, to_y:200, input_window:7}), true);
  assert.equal(wda.calls.length, 1);
  assert.equal(wda.calls[0].path, '/session/S1/actions');
  const [pointer] = wda.calls[0].body.actions;
  assert.deepEqual(pointer.parameters, {pointerType:'touch'});
  const s = 402 / 540;
  assert.deepEqual(pointer.actions.map(a => a.type), ['pointerMove','pointerDown','pointerMove','pointerUp']);
  near(pointer.actions[0].x, 270 * s); near(pointer.actions[0].y, 1000 * 874 / 1174);
  near(pointer.actions[2].x, 270 * s); near(pointer.actions[2].y, 200 * 874 / 1174);
  assert.equal(pointer.actions[0].duration, 0);
  assert.equal(pointer.actions[2].duration, 200);
});

test('phased drag sends one action at up, through every move', async () => {
  const {wda, dispatch} = await setup();
  const base = {input_window:7, gesture_id:5, pointer_drag:true};
  assert.equal(await dispatch('drag', {...base, x:100, y:100, phase:'down'}), true);
  assert.equal(await dispatch('drag', {...base, x:200, y:300, phase:'move'}), true);
  assert.equal(await dispatch('drag', {...base, x:200, y:300, phase:'move'}), true);  // no-op repeat
  assert.equal(await dispatch('drag', {...base, x:400, y:500, phase:'move'}), true);
  assert.equal(wda.calls.length, 0);
  // A click while the touch is held is refused, as on Android.
  assert.equal(await dispatch('click', {x:1, y:1, mouse_button:'left', input_window:7}), false);
  assert.equal(await dispatch('drag', {...base, x:400, y:500, phase:'up'}), true);
  assert.equal(wda.calls.length, 1);
  const {actions} = wda.calls[0].body.actions[0];
  assert.deepEqual(actions.map(a => a.type), ['pointerMove','pointerDown','pointerMove','pointerMove','pointerUp']);
  const pt = (x, y) => [x * 402 / 540, y * 874 / 1174];
  assert.deepEqual(actions.filter(a => a.type === 'pointerMove').map(a => [a.x, a.y]),
    [pt(100, 100), pt(200, 300), pt(400, 500)]);
});

test('phased drag cancel drops the pending touch; up elsewhere or stale ids fail', async () => {
  const {wda, dispatch} = await setup();
  const base = {input_window:7, gesture_id:9};
  await dispatch('drag', {...base, x:10, y:10, phase:'down'});
  await dispatch('drag', {...base, x:20, y:20, phase:'move'});
  // cancel needs no current input_window (Android answers it first)
  assert.equal(await dispatch('drag', {gesture_id:9, input_window:3, phase:'cancel'}), true);
  assert.equal(await dispatch('drag', {...base, x:20, y:20, phase:'up'}), false);
  assert.equal(wda.calls.length, 0);
  // A reused gesture id cannot start again.
  assert.equal(await dispatch('drag', {...base, x:10, y:10, phase:'down'}), false);
  // up must match the held position
  await dispatch('drag', {input_window:7, gesture_id:10, x:10, y:10, phase:'down'});
  assert.equal(await dispatch('drag', {input_window:7, gesture_id:10, x:30, y:30, phase:'up'}), false);
  // move for another gesture is refused
  await dispatch('drag', {input_window:7, gesture_id:11, x:10, y:10, phase:'down'});
  assert.equal(await dispatch('drag', {input_window:7, gesture_id:12, x:30, y:30, phase:'move'}), false);
  // a late cancel of an older gesture does not drop the newer one
  assert.equal(await dispatch('drag', {gesture_id:10, phase:'cancel'}), true);
  assert.equal(await dispatch('drag', {input_window:7, gesture_id:11, x:10, y:10, phase:'up'}), true);
  assert.equal(wda.calls.length, 1);
  const {actions} = wda.calls[0].body.actions[0];
  assert.deepEqual(actions.map(a => a.type), ['pointerMove','pointerDown','pointerMove','pointerUp']);
});

test('press_key table', async () => {
  const {wda, dispatch} = await setup();
  const press = key => dispatch('press_key', {key, input_window:7});
  assert.equal(await press('Return'), true);
  assert.deepEqual(wda.calls.at(-1), {method:'POST', path:'/session/S1/wda/keys', body:{value:['\n']}});
  assert.equal(await press('Enter'), true);
  assert.deepEqual(wda.calls.at(-1).body, {value:['\n']});
  assert.equal(await press('BackSpace'), true);
  assert.deepEqual(wda.calls.at(-1).body, {value:['\b']});
  assert.equal(await press('spotlight'), true);
  assert.deepEqual(wda.calls.at(-1), {method:'POST', path:'/wda/homescreen', body:{}});
  for (const back of ['Back', 'Escape', 'esc', 'alt+left']) {
    assert.equal(await press(back), true);
    const {path, body} = wda.calls.at(-1);
    assert.equal(path, '/session/S1/actions');
    const moves = body.actions[0].actions.filter(a => a.type === 'pointerMove');
    assert.deepEqual(moves.map(a => [a.x, a.y]), [[2, 437], [402 * 0.6, 437]]);
    assert.equal(moves[1].duration, 250);
  }
  const before = wda.calls.length;
  for (const key of ['ctrl+a','ctrl+c','ctrl+v','ctrl+x','ctrl+z','ctrl+shift+z','Delete','Tab','End','Left','ctrl+Home'])
    assert.equal(await press(key), false, key);
  assert.equal(wda.calls.length, before);
});

test('item 1: Home is a caret move (kernel cmd+left) and never leaves the app', async () => {
  const {editorKey} = await import('../../../kernel/runtime/skydive/commands.mjs');
  const {wda, dispatch} = await setup();
  const {key} = editorKey({type:'computer.press', key:'cmd+left'}, []);
  assert.equal(key, 'Home');
  for (const k of [key, 'home', 'End'])
    assert.equal(await dispatch('press_key', {key:k, input_window:7}), false, k);
  assert.deepEqual(wda.calls, []);
});

test('item 2: a single [a-zA-Z0-9] press types that character', async () => {
  const {desktopCommand} = await import('../../../kernel/runtime/skydive/commands.mjs');
  assert.deepEqual(desktopCommand({type:'computer.press', character:'a'}, undefined, {width:540, height:1174}),
    {command:'key a'});
  const {wda, dispatch} = await setup();
  for (const k of ['a', 'Z', '7']) {
    assert.equal(await dispatch('press_key', {key:k, input_window:7}), true, k);
    assert.deepEqual(wda.calls.at(-1), {method:'POST', path:'/session/S1/wda/keys', body:{value:[k]}});
  }
  const before = wda.calls.length;
  for (const k of ['ab', '-', 'é', ' '])
    assert.equal(await dispatch('press_key', {key:k, input_window:7}), false, k);
  assert.equal(wda.calls.length, before);
});

test('type_text sends one keys call with every character', async () => {
  const {wda, dispatch} = await setup();
  assert.equal(await dispatch('type_text', {text:'Wi-Fi 한글\n', input_window:7}), true);
  assert.deepEqual(wda.calls, [{method:'POST', path:'/session/S1/wda/keys',
    body:{value:['W','i','-','F','i',' ','한','글','\n']}}]);
  assert.equal(await dispatch('type_text', {text:'', input_window:7}), false);
});

test('label is printed and true, ink is false, cursor is true inside the picture', async (t) => {
  const {wda, dispatch} = await setup();
  const lines = [];
  t.mock.method(console, 'error', line => lines.push(line));
  assert.equal(await dispatch('skydive_label', {text:'Opening Settings', input_window:7}), true);
  assert.deepEqual(lines, ['[Skydive] Opening Settings']);
  assert.equal(await dispatch('skydive_ink', {xy:[1,1], input_window:7}), false);
  assert.equal(await dispatch('skydive_cursor', {x:5, y:5, input_window:7}), true);
  assert.equal(await dispatch('skydive_scroll', {x:5, y:5, dx:0, dy:3, input_window:7}), false);
  assert.equal(wda.calls.length, 0);
});

test('a WDA failure is reported as false, not thrown', async (t) => {
  t.mock.method(console, 'error', () => {});
  const device = new WdaDevice({fetch:async (url, {method}) => new URL(url).pathname === '/session'
    ? {ok:true, status:200, text:async () => '{"sessionId":"S"}'}
    : method === 'GET' ? {ok:true, status:200, text:async () => '{"value":{"width":402,"height":874}}'}
    : {ok:false, status:500, text:async () => '{"value":{"error":"unknown error"}}'}});
  await device.open();
  const dispatch = createDispatch(device, {picture:() => ({width:540, height:1174}), inputWindow:() => 1});
  assert.equal(await dispatch('click', {x:1, y:1, mouse_button:'left', input_window:1}), false);
});

test('item 3: every WDA request has a deadline and abort() cancels what is in flight', {timeout:5000}, async () => {
  // A WDA that never answers, and a fetch that ignores its signal.
  const hung = () => new Promise(() => {});
  const device = new WdaDevice({fetch:hung, timeoutMs:50, createTimeoutMs:80});
  let t = Date.now();
  await assert.rejects(device.open(), /WDA \/session timed out after 80 ms/);
  assert.ok(Date.now() - t < 1000);
  device.session = 'S1';
  t = Date.now();
  await assert.rejects(device.tap(1, 1), /timed out after 50 ms/);
  assert.ok(Date.now() - t < 1000);
  const slow = new WdaDevice({fetch:hung, timeoutMs:60_000});
  slow.session = 'S1';
  const pending = slow.post('/wda/tap', {x:1, y:1});
  slow.abort();
  await assert.rejects(pending, /cancelled/);
  // The signal reaches fetch, so a real request is torn down too.
  let seen;
  const probe = new WdaDevice({fetch:async (u, {signal}) => { seen = signal; return {ok:true, status:200, text:async () => '{}'}; }});
  await probe.home();
  assert.ok(seen instanceof AbortSignal);
});

test('item 3: a failed DELETE keeps the session id, warns, returns false; close() retries', {timeout:5000}, async (t) => {
  const warnings = [];
  t.mock.method(console, 'error', line => warnings.push(line));
  const deletes = [];
  let fail = true;
  const device = new WdaDevice({fetch:async (url, {method}) => {
    const path = new URL(url).pathname;
    if (method === 'POST') return {ok:true, status:200, text:async () => '{"sessionId":"S1"}'};
    if (method === 'GET') return {ok:true, status:200, text:async () => '{"value":{"width":402,"height":874}}'};
    deletes.push(path);
    return fail ? {ok:false, status:503, text:async () => '{"value":{"error":"unavailable"}}'}
      : {ok:true, status:200, text:async () => '{}'};
  }});
  await device.open();
  assert.equal(await device.close(), false);
  assert.equal(device.session, 'S1');
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /S1 was not closed: .*503/);
  fail = false;
  assert.equal(await device.close(), true);
  assert.deepEqual(deletes, ['/session/S1', '/session/S1']);
  assert.equal(device.session, undefined);
  assert.equal(await device.close(), true);
  assert.equal(deletes.length, 2);
});

test('fix2 item 1: POST /session is not sent once aborted, and abort() never loses a created session', {timeout:5000}, async (t) => {
  t.mock.method(console, 'error', () => {});
  const calls = [];
  let release;
  const fetch = async (url, {method}) => {
    const path = new URL(url).pathname;
    calls.push(method + ' ' + path);
    if (method === 'POST' && path === '/session') {
      await new Promise(r => { release = r; });
      return {ok:true, status:200, text:async () => '{"sessionId":"S1"}'};
    }
    return {ok:true, status:200, text:async () => '{"value":{"width":402,"height":874}}'};
  };
  // Already cancelled: no request at all.
  const idle = new WdaDevice({fetch});
  await assert.rejects(idle.open({signal:AbortSignal.abort()}), /cancelled/);
  assert.deepEqual(calls, []);
  assert.equal(await idle.close(), true);
  // In flight: abort() does not cut the POST; the id is recorded and closed.
  const stop = new AbortController();
  const device = new WdaDevice({fetch});
  const opening = device.open({signal:stop.signal});
  await new Promise(r => setTimeout(r, 10));
  stop.abort();
  device.abort();
  release();
  await assert.rejects(opening, /opened after cancel/);
  assert.equal(device.session, 'S1');
  assert.equal(await device.close(), true);
  assert.deepEqual(calls, ['POST /session', 'DELETE /session/S1']);
  // close() while the POST is pending: false now, DELETE once WDA answers.
  calls.length = 0;
  const late = new WdaDevice({fetch});
  const pending = late.open().catch(() => {});
  await new Promise(r => setTimeout(r, 10));
  assert.equal(await late.close(), false);
  release();
  await pending;
  await new Promise(r => setTimeout(r, 10));
  assert.deepEqual(calls.filter(c => c.startsWith('POST') || c.startsWith('DELETE')), ['POST /session', 'DELETE /session/S1']);
  assert.equal(late.session, undefined);
});

test('activeApp and configureStream', async () => {
  const {wda, device} = await setup();
  assert.equal(await device.activeApp(), 'com.apple.Preferences');
  await device.configureStream({fps:30, scale:45, quality:80});
  assert.deepEqual(wda.calls.at(-1), {method:'POST', path:'/session/S1/appium/settings',
    body:{settings:{mjpegServerFramerate:30, mjpegScalingFactor:45, mjpegServerScreenshotQuality:80}}});
});

test('live WDA: open, tap, close', {skip:process.env.JOYRIDE_IOS_LIVE !== '1' && 'set JOYRIDE_IOS_LIVE=1'}, async () => {
  const device = new WdaDevice({baseUrl:process.env.JOYRIDE_WDA_URL ?? 'http://127.0.0.1:8100'});
  try {
    const size = await device.open();
    console.log('live window', size, 'app', await device.activeApp());
    assert.ok(size.width > 0 && size.height > 0);
    const started = Date.now();
    await device.tap(1, 1);
    console.log('live tap(1,1) ms', Date.now() - started);
    const dispatch = createDispatch(device, {picture:() => ({width:540, height:1174}), inputWindow:() => 1});
    assert.equal(await dispatch('click', {x:2, y:2, mouse_button:'left', input_window:1}), true);
  } finally { await device.close(); }
});
