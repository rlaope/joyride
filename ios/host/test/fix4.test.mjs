// fix4: the third re-verify's P3 findings on 6cb793a (reverify3.md).
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {WdaDevice} from '../src/device.mjs';
import {main} from '../src/cli.mjs';

function fakeWda({deleteMs = 50} = {}) {
  let live = 'S1';
  const deletes = [];
  const fetch = async (url, {method} = {}) => {
    const path = new URL(url).pathname;
    if (method === 'DELETE') {
      await new Promise(r => setTimeout(r, deleteMs));
      const hit = path === `/session/${live}`;
      deletes.push(hit ? 200 : 404);
      if (hit) live = null;
      return new Response(JSON.stringify({value: hit ? null : {error:'invalid session id'}}), {status: hit ? 200 : 404});
    }
    return new Response(JSON.stringify({value:{}}));
  };
  return {fetch, deletes};
}

test('fix4: concurrent close() sends one DELETE and both callers get true', async () => {
  const w = fakeWda();
  const d = new WdaDevice({fetch:w.fetch});
  d.session = 'S1';
  const [a, b] = await Promise.all([d.close(), d.close()]);
  assert.deepEqual([a, b], [true, true]);
  assert.deepEqual(w.deletes, [200]);
  assert.equal(d.session, undefined);
});

test('fix4: a DELETE answered 404 means the session is already gone, not a failure', async () => {
  const w = fakeWda();
  const d = new WdaDevice({fetch:w.fetch});
  d.session = 'gone';
  assert.equal(await d.close(), true);
  assert.deepEqual(w.deletes, [404]);
  assert.equal(d.session, undefined);
});

test('fix5: a 404 that is not WDA saying "invalid session id" keeps the id and fails the close', async () => {
  for (const body of ['<html>Not Found</html>', JSON.stringify({value:{error:'unknown command'}})]) {
    const d = new WdaDevice({fetch:async () => new Response(body, {status:404})});
    d.session = 'S1';
    assert.equal(await d.close(), false, body);
    assert.equal(d.session, 'S1', body);
  }
});

test('fix5: abort() during close does not cancel the DELETE close is waiting on', async () => {
  let release;
  const deletes = [];
  const d = new WdaDevice({fetch:async (url, {method, signal}) => {
    await new Promise((r, j) => { release = r; signal?.addEventListener('abort', () => j(signal.reason)); });
    deletes.push(method);
    return new Response(JSON.stringify({value:null}));
  }});
  d.session = 'S1';
  const closing = d.close();
  await new Promise(r => setTimeout(r, 10));
  d.abort();
  release();
  assert.equal(await closing, true);
  assert.deepEqual(deletes, ['DELETE']);
  assert.equal(d.session, undefined);
});

const SIM = 'FA978352-DA36-482D-87BA-D77BE47EA224';
const wda = info => async url => new URL(url).pathname === '/wda/device/info'
  ? new Response(JSON.stringify({value:info})) : new Response(JSON.stringify({value:{ready:true}}));
const runner = '2548\t0\tUIKitApplication:com.facebook.WebDriverAgentRunner.xctrunner[e62b][rb-legacy]\n';
const exec = ({phones = []} = {}) => async args =>
  args[0] === 'simctl' && args[1] === 'list' ? JSON.stringify({devices:{r:[{udid:SIM, name:'iPhone 17', state:'Booted'}]}})
  : args[1] === 'spawn' ? runner
  : JSON.stringify({result:{devices:phones}});

test('fix4: a third Ctrl-C exits at once while the forced stop still waits', async () => {
  const signals = new EventEmitter();
  const exits = [];
  const device = {creating:new Promise(() => {}), close:async () => true};
  main(['--sim', SIM, '--task', 'x'], {signals, out:() => {}, err:() => {},
    fetch:wda({name:'iPhone 17', model:'iPhone', isSimulator:true}), exec:exec(),
    credentials:async () => ({}), run:() => new Promise(() => {}),
    makeDevice:() => device, exit:code => exits.push(code), forceMs:5000});
  await new Promise(r => setTimeout(r, 20));
  signals.emit('SIGINT'); signals.emit('SIGINT');
  await new Promise(r => setTimeout(r, 30));
  assert.deepEqual(exits, [], 'the second press waits for the close');
  signals.emit('SIGINT');
  assert.deepEqual(exits, [130]);
});

test('fix4: --udid accepts a requested iPhone whose tunnel is connecting', async () => {
  const ph = {hardwareProperties:{udid:'B', reality:'physical'}, deviceProperties:{name:'phone B'},
    connectionProperties:{tunnelState:'connecting'}};
  const runs = [];
  const code = await main(['--udid', 'B', '--task', 'x'], {signals:new EventEmitter(), out:() => {}, err:() => {},
    fetch:wda({name:'iPhone', model:'iPhone', isSimulator:false}), exec:exec({phones:[ph]}),
    credentials:async () => ({}), run:async a => { runs.push(a); return {ok:true}; }});
  assert.equal(code, 0);
  assert.equal(runs.length, 1);
});
