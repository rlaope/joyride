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

// The simulator from 00-spec.md, as WDA and xcrun report it.
const SIM = 'FA978352-DA36-482D-87BA-D77BE47EA224';
const wdaOn = (info) => async (url) => new URL(url).pathname === '/wda/device/info'
  ? new Response(JSON.stringify({value:info, sessionId:null}))
  : new Response(JSON.stringify({value:{ready:true}, sessionId:null}));
const simInfo = {name:'iPhone 17', model:'iPhone', isSimulator:true, uuid:'EC0019E9-3FE4-45A2-AB3B-2E3208A1EE5C'};
function xcrunFake({booted = [{udid:SIM, name:'iPhone 17', state:'Booted'}], runnerOn = SIM, phones = []} = {}) {
  const calls = [];
  const exec = async (args) => {
    calls.push(args.join(' '));
    if (args[1] === 'list' && args[0] === 'simctl')
      return JSON.stringify({devices:{'com.apple.CoreSimulator.SimRuntime.iOS-27-2':booted}});
    if (args[1] === 'spawn') return [runnerOn].flat().includes(args[2]) ? '2548\t0\tUIKitApplication:com.facebook.WebDriverAgentRunner.xctrunner\n' : '';
    if (args[0] === 'devicectl') return JSON.stringify({result:{devices:phones}});
    throw Error('unexpected ' + args.join(' '));
  };
  return {calls, exec};
}

test('item 7: --sim/--udid refuse a WDA that runs on another device', async () => {
  const other = 'E03C514E-5957-4DD7-ADA9-A154850BC24D';
  for (const [what, argv, fetch, x, reason] of [
    ['sim not booted', ['--sim', 'nonexistent'], wdaOn(simInfo), xcrunFake(), /Simulator nonexistent is not booted/],
    ['other booted sim, different name', ['--sim', other], wdaOn(simInfo),
      xcrunFake({booted:[{udid:SIM, name:'iPhone 17', state:'Booted'}, {udid:other, name:'iPhone 17e', state:'Booted'}]}),
      /runs on "iPhone 17", not on simulator E03C.*"iPhone 17e"/],
    ['other booted sim, same name', ['--sim', other], wdaOn(simInfo),
      xcrunFake({booted:[{udid:SIM, name:'iPhone 17', state:'Booted'}, {udid:other, name:'iPhone 17', state:'Booted'}]}),
      /is not running on simulator E03C/],
    ['--udid but WDA is on a simulator', ['--udid', 'other-device'], wdaOn(simInfo), xcrunFake(),
      /runs on a simulator \(iPhone 17\), not on iPhone other-device/],
    ['--sim but WDA is on a phone', ['--sim', SIM], wdaOn({name:'iPhone', model:'iPhone', isSimulator:false}), xcrunFake(),
      /runs on a real iPhone/],
    ['--udid not connected', ['--udid', '00008140-000A28111A32801C'], wdaOn({name:'iPhone', model:'iPhone', isSimulator:false}),
      xcrunFake(), /iPhone 00008140-000A28111A32801C is not connected/],
  ]) {
    const h = harness({fetch, exec:x.exec});
    assert.equal(await main([...argv, '--task', 'x'], h.options), 1, what);
    assert.equal(h.runs.length, 0, what);
    const text = h.err.join('\n');
    assert.match(text, reason, what);
    assert.match(text, /Refusing to drive another device/, what);
    assert.match(text, new RegExp(`ios/wda/run\\.sh --(sim|udid) ${argv[1]}`), what);
  }
  // The right target runs.
  const ok = harness({fetch:wdaOn(simInfo), exec:xcrunFake().exec});
  assert.equal(await main(['--sim', SIM, '--task', 'x'], ok.options), 0);
  assert.equal(ok.runs.length, 1);
  const phone = harness({fetch:wdaOn({name:'iPhone', model:'iPhone', isSimulator:false}),
    exec:xcrunFake({phones:[{hardwareProperties:{udid:'00008140-000A28111A32801C'}, deviceProperties:{name:'My iPhone'},
      connectionProperties:{tunnelState:'connected'}}]}).exec});
  assert.equal(await main(['--udid', '00008140-000A28111A32801C', '--task', 'x'], phone.options), 0);
});

test('fix2 item 2: a target that cannot be proven is refused; an empty one is a usage error', async () => {
  const other = 'E03C514E-5957-4DD7-ADA9-A154850BC24D';
  const sameName = [{udid:SIM, name:'iPhone 17', state:'Booted'}, {udid:other, name:'iPhone 17', state:'Booted'}];
  const phone = udid => ({hardwareProperties:{udid, reality:'physical'}, deviceProperties:{name:'phone ' + udid},
    connectionProperties:{tunnelState:'connected'}});
  const generic = {name:'iPhone', model:'iPhone', isSimulator:false, uuid:'vendor-A'};
  for (const argv of [['--sim', ''], ['--udid', ''], ['--sim=', '--task', 'y']]) {
    const h = harness({fetch:wdaOn(simInfo), exec:xcrunFake().exec});
    assert.equal(await main([...argv, '--task', 'x'], h.options), 2, JSON.stringify(argv));
    assert.equal(h.runs.length, 0);
    assert.match(h.err.join('\n'), /needs a UDID/);
  }
  for (const [what, argv, fetch, x, reason] of [
    // Endpoint on A, runners on both same-named simulators: either could answer.
    ['two same-named sims, runner on both, --sim B', ['--sim', other], wdaOn(simInfo),
      xcrunFake({booted:sameName, runnerOn:[SIM, other]}), /also runs WebDriverAgent.*Shut the other simulator down/],
    ['two same-named sims, runner on both, --sim A', ['--sim', SIM], wdaOn(simInfo),
      xcrunFake({booted:sameName, runnerOn:[SIM, other]}), /also runs WebDriverAgent/],
    // Endpoint A, devicectl lists A and B, --udid B: B is not proven.
    ['two phones, generic name, --udid B', ['--udid', 'B'], wdaOn(generic), xcrunFake({phones:[phone('A'), phone('B')]}),
      /2 iPhones are connected.*Connect only iPhone B/],
    ['two phones, generic name, --udid A', ['--udid', 'A'], wdaOn(generic), xcrunFake({phones:[phone('A'), phone('B')]}),
      /Connect only iPhone A/],
    ['two phones, WDA names A, --udid A', ['--udid', 'A'], wdaOn({...generic, name:'phone A'}),
      xcrunFake({phones:[phone('A'), phone('B')]}), /Connect only iPhone A/],
  ]) {
    const h = harness({fetch, exec:x.exec});
    assert.equal(await main([...argv, '--task', 'x'], h.options), 1, what);
    assert.equal(h.runs.length, 0, what);
    assert.match(h.err.join('\n'), reason, what);
  }
  // Proven: one same-named simulator runs WDA, or the one connected iPhone
  // (a simulator and a paired phone that is away do not count).
  const sims = harness({fetch:wdaOn(simInfo), exec:xcrunFake({booted:sameName, runnerOn:[SIM]}).exec});
  assert.equal(await main(['--sim', SIM, '--task', 'x'], sims.options), 0);
  const away = {...phone('B'), connectionProperties:{tunnelState:'unavailable'}};
  const simulated = {hardwareProperties:{udid:SIM, reality:'simulated'}, deviceProperties:{name:'iPhone 17'}};
  const one = harness({fetch:wdaOn(generic), exec:xcrunFake({phones:[phone('A'), away, simulated]}).exec});
  assert.equal(await main(['--udid', 'A', '--task', 'x'], one.options), 0);
  assert.equal(sims.runs.length + one.runs.length, 2);
});

test('login runs the browser sign-in', async () => {
  let opened;
  const h = harness({signIn:async ({openUrl}) => { opened = typeof openUrl; return {}; }});
  assert.equal(await main(['login'], h.options), 0);
  assert.equal(opened, 'function');
});
