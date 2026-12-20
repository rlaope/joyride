// fix3: neighbours the second re-verify found on 1838f38 (reverify2.md).
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {main} from '../src/cli.mjs';

const SIM = 'FA978352-DA36-482D-87BA-D77BE47EA224';
const OTHER = 'E03C514E-5957-4DD7-ADA9-A154850BC24D';
const status = () => new Response(JSON.stringify({value:{ready:true}, sessionId:null}));
const wda = (info, infoStatus = 200) => async (url) => new URL(url).pathname === '/wda/device/info'
  ? new Response(JSON.stringify({value:info, sessionId:null}), {status:infoStatus})
  : status();
const simInfo = {name:'iPhone 17', model:'iPhone', isSimulator:true};
const generic = {name:'iPhone', model:'iPhone', isSimulator:false};
const RUNNER_LINE = '2548\t0\tUIKitApplication:com.facebook.WebDriverAgentRunner.xctrunner[e62b][rb-legacy]\n';

function harness(overrides = {}) {
  const out = [], err = [], runs = [];
  return {out, err, runs, options:{
    out:l => out.push(l), err:l => err.push(l), signals:new EventEmitter(),
    credentials:async () => ({token:'t', accountId:'a', source:'codex'}),
    run:async args => { runs.push(args); return {ok:true, reason:null}; },
    ...overrides,
  }};
}
function xcrun({booted = [{udid:SIM, name:'iPhone 17', state:'Booted'}], launchctl = {}, phones = []} = {}) {
  return async (args) => {
    if (args[0] === 'simctl' && args[1] === 'list') return JSON.stringify({devices:{r:booted}});
    if (args[0] === 'simctl' && args[1] === 'spawn') return launchctl[args[2]] ?? '';
    if (args[0] === 'devicectl') return JSON.stringify({result:{devices:phones}});
    throw Error('unexpected ' + args.join(' '));
  };
}
const phone = (udid, tunnelState) => ({hardwareProperties:{udid, reality:'physical'}, deviceProperties:{name:'phone ' + udid},
  ...(tunnelState === undefined ? {} : {connectionProperties:{tunnelState}})});

async function refused(what, argv, options, reason) {
  const h = harness(options);
  assert.equal(await main([...argv, '--task', 'x'], h.options), 1, what);
  assert.equal(h.runs.length, 0, what);
  assert.match(h.err.join('\n'), reason, what);
}

test('fix3: --udid refuses a requested iPhone that is unavailable or has no connection state', async () => {
  await refused('unavailable B alone', ['--udid', 'B'], {fetch:wda(generic), exec:xcrun({phones:[phone('B', 'unavailable')]})},
    /iPhone B is not connected/);
  await refused('B without connection state', ['--udid', 'B'], {fetch:wda(generic), exec:xcrun({phones:[phone('B')]})},
    /iPhone B is not connected/);
  const ok = harness({fetch:wda(generic), exec:xcrun({phones:[phone('B', 'connected')]})});
  assert.equal(await main(['--udid', 'B', '--task', 'x'], ok.options), 0);
});

test('fix3: device info carried by an HTTP error is not proof of the target', async () => {
  await refused('503 with device info', ['--sim', SIM], {fetch:wda(simInfo, 503),
    exec:xcrun({launchctl:{[SIM]:RUNNER_LINE}})}, /did not say which device/);
});

test('fix3: only a running WDA runner line counts, not a stopped one or a lookalike label', async () => {
  const sameName = [{udid:SIM, name:'iPhone 17', state:'Booted'}, {udid:OTHER, name:'iPhone 17', state:'Booted'}];
  for (const [what, line] of [
    ['no pid', '-\t0\tUIKitApplication:com.facebook.WebDriverAgentRunner.xctrunner\n'],
    ['substring', '5\t0\torg.example.NotWebDriverAgentRunner\n'],
  ]) {
    await refused(what, ['--sim', OTHER], {fetch:wda(simInfo), exec:xcrun({booted:sameName, launchctl:{[SIM]:RUNNER_LINE, [OTHER]:line}})},
      /is not running on simulator E03C/);
  }
  // The live simulator's real line (with the [hash][rb-legacy] suffix) and a SideStore team suffix count.
  for (const line of [RUNNER_LINE, '77\t0\tUIKitApplication:com.facebook.WebDriverAgentRunner.xctrunner.ABCDE12345[1a2b]\n']) {
    const h = harness({fetch:wda(simInfo), exec:xcrun({launchctl:{[SIM]:line}})});
    assert.equal(await main(['--sim', SIM, '--task', 'x'], h.options), 0, line);
  }
});

test('fix3: a second Ctrl-C closes a session WDA accepts late before exiting', async () => {
  const signals = new EventEmitter();
  const deleted = [];
  let exited;
  let answer;
  const device = {
    creating: new Promise(r => { answer = r; }),
    session: undefined,
    async close() { if (this.session) { deleted.push(this.session); this.session = undefined; } return true; },
  };
  device.creating.then(() => { device.session = 'late-1'; });
  const h = harness({signals, fetch:wda(simInfo), exec:xcrun({launchctl:{[SIM]:RUNNER_LINE}}),
    makeDevice:() => device, exit:code => { exited = code; }, forceMs:2000,
    run:({abort}) => new Promise(resolve => abort.addEventListener('abort', () => {}))});
  main(['--sim', SIM, '--task', 'x'], h.options);
  await new Promise(r => setTimeout(r, 20));
  signals.emit('SIGINT');
  signals.emit('SIGINT');
  await new Promise(r => setTimeout(r, 100));
  assert.equal(exited, undefined, 'must not exit before the pending creation answers');
  answer();
  await new Promise(r => setTimeout(r, 20));
  assert.deepEqual(deleted, ['late-1']);
  assert.equal(exited, 130);
});

test('fix3: a second Ctrl-C still exits within forceMs when WDA never answers', async () => {
  const signals = new EventEmitter();
  let exited;
  const device = {creating:new Promise(() => {}), close:async () => true};
  const h = harness({signals, fetch:wda(simInfo), exec:xcrun({launchctl:{[SIM]:RUNNER_LINE}}),
    makeDevice:() => device, exit:code => { exited = code; }, forceMs:150,
    run:() => new Promise(() => {})});
  main(['--sim', SIM, '--task', 'x'], h.options);
  await new Promise(r => setTimeout(r, 20));
  const t = Date.now();
  signals.emit('SIGINT');
  signals.emit('SIGINT');
  while (exited === undefined && Date.now() - t < 1000) await new Promise(r => setTimeout(r, 10));
  assert.equal(exited, 130);
  assert.ok(Date.now() - t < 500, 'bounded');
  assert.match(h.err.join('\n'), /may still be open/);
});
