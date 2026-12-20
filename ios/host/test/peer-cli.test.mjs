// joyride-ios CLI: argument handling, the WDA preflight and exit codes, with
// runSession, credentials and fetch injected.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {main} from '../src/cli.mjs';

const wdaUp = async () => new Response(JSON.stringify({value:{ready:true}, sessionId:null}));
const wdaDown = async () => { throw new TypeError('fetch failed'); };

function harness(overrides = {}) {
  const out = [], err = [], runs = [];
  const signals = new EventEmitter();
  return {out, err, runs, signals, options:{
    out:l => out.push(l), err:l => err.push(l), signals, fetch:wdaUp,
    credentials:async () => ({token:'t', accountId:'a', source:'codex'}),
    run:async args => { runs.push(args); return {ok:true, reason:null, accessDenied:false, timedOut:false}; },
    ...overrides,
  }};
}

test('a task runs one session against the WDA and MJPEG on the same host', async () => {
  const h = harness();
  assert.equal(await main(['--wda', 'http://127.0.0.1:8100', '--task', 'Open Settings'], h.options), 0);
  assert.equal(h.runs.length, 1);
  assert.equal(h.runs[0].task, 'Open Settings');
  assert.equal(h.runs[0].device.baseUrl, 'http://127.0.0.1:8100');
  assert.equal(h.runs[0].video.mjpegUrl, 'http://127.0.0.1:9100');
  assert.deepEqual(await h.runs[0].credentials({refresh:false}), {token:'t', accountId:'a', source:'codex'});
  assert.deepEqual(h.out, ['Skydive finished.']);
  assert.equal(h.signals.listenerCount('SIGINT'), 0);
});

test('exit 2 on access denied, 1 on other failures, with the named category', async () => {
  for (const [outcome, code, line] of [
    [{ok:false, reason:'Skydive HTTP 403 forbidden', accessDenied:true}, 2, 'Skydive ended: Skydive HTTP 403 forbidden'],
    [{ok:false, reason:'Session declined or interrupted', accessDenied:false, detail:'Skydive service error (quota)'}, 1,
      'Skydive ended: Session declined or interrupted [Skydive service error (quota)]'],
  ]) {
    const h = harness({run:async () => outcome});
    assert.equal(await main(['--task', 'x'], h.options), code);
    assert.deepEqual(h.out, [line]);
  }
});

test('WDA down: points to ios/wda/run.sh and never reads credentials or starts a session', async () => {
  let read = false;
  const h = harness({fetch:wdaDown, credentials:async () => { read = true; }});
  assert.equal(await main(['--sim', 'ABC', '--task', 'x'], h.options), 1);
  assert.equal(read, false);
  assert.equal(h.runs.length, 0);
  assert.match(h.err.join('\n'), /ios\/wda\/run\.sh --sim ABC/);
});

test('usage errors exit 1; a missing sign-in says how to sign in', async () => {
  for (const argv of [[], ['--task', '  '], ['--bogus'], ['--sim', 'a', '--udid', 'b', '--task', 'x'], ['extra', '--task', 'x']]) {
    const h = harness();
    assert.equal(await main(argv, h.options), 1, JSON.stringify(argv));
    assert.equal(h.runs.length, 0);
  }
  const {AuthError} = await import('../src/auth.mjs');
  const h = harness({credentials:async () => { throw new AuthError('signin_required', 'Sign-in required: run `joyride-ios login`'); }});
  assert.equal(await main(['--task', 'x'], h.options), 1);
  assert.match(h.err.at(-1), /joyride-ios login/);
});

test('Ctrl-C aborts the running session', async () => {
  const h = harness({run:({abort}) => new Promise(resolve => abort.addEventListener('abort',
    () => resolve({ok:false, reason:'Stopped', accessDenied:false})))});
  const running = main(['--task', 'x'], h.options);
  await new Promise(r => setTimeout(r, 10));
  h.signals.emit('SIGINT');
  assert.equal(await running, 1);
  assert.deepEqual(h.out, ['Skydive ended: Stopped']);
});

test('login runs the browser sign-in', async () => {
  let opened;
  const h = harness({signIn:async ({openUrl}) => { opened = typeof openUrl; return {}; }});
  assert.equal(await main(['login'], h.options), 0);
  assert.equal(opened, 'function');
});
