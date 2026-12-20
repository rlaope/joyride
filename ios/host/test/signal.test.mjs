import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {offerBody, exchange, category, SignalingError} from '../src/signal.mjs';

const SDP = 'v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\ns=-\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\na=rtpmap:96 H264/90000\r\n';
const TOKEN = 'tok_SECRET_abc123.def456.ghi789';
const CREDS = {token: TOKEN, accountId: 'acct_1'};
const ANSWER = {session: {id: 'sess_1'}, transport: {type: 'webrtc', dcid: 0, sdp: 'v=0\r\nanswer'}};

// Hand-transcribed from SkydiveSignaling.offer(sdp, MACOS_EVALUATION, ink): org.json
// keeps insertion order, so the key order below is the Java put() order.
function javaShape(sdp, ink) {
  const drawing = ink ? '["ink","annotations.clear"]' : '[]';
  return '{"session":{"type":"skydive","computer":{"platform":"macos","reasoning_effort":"low",'
    + '"command_extensions":["hangup"],"timing":{"sleep_mode":"relative","client_monotonic":true,'
    + '"client_action_freshness":true},"keyboard":{"keys":[],"symbolic_hotkeys":[]},'
    + `"drawing":{"supported":${drawing}},"previews":[]},"input":[]},`
    + `"transport":{"type":"webrtc","dcid":0,"sdp":${JSON.stringify(sdp)}}}`;
}

test('offerBody matches the Java offer shape and key order', () => {
  for (const ink of [false, true]) {
    assert.equal(JSON.stringify(offerBody(SDP, {ink})), javaShape(SDP, ink));
    assert.deepEqual(offerBody(SDP, {ink}), JSON.parse(javaShape(SDP, ink)));
  }
  assert.deepEqual(offerBody(SDP), offerBody(SDP, {ink: false}));
});

function fakeFetch(respond) {
  const calls = [];
  const fetch = async (url, init) => { calls.push({url, init}); return respond(url, init, calls.length); };
  return {fetch, calls};
}
const json = (body, status = 200) => new Response(JSON.stringify(body), {status, headers: {'content-type': 'application/json'}});

test('exchange posts the offer with the expected request and returns the answer', async () => {
  const {fetch, calls} = fakeFetch(() => json(ANSWER));
  const answer = await exchange(SDP, {credentials: CREDS, fetch, ink: true});
  assert.deepEqual(answer, {id: 'sess_1', sdp: 'v=0\r\nanswer'});
  assert.equal(calls.length, 1);
  const {url, init} = calls[0];
  assert.equal(url, 'https://chatgpt.com/realtime/sd');
  assert.equal(init.method, 'POST');
  assert.equal(init.redirect, 'manual');
  assert.equal(init.headers.Authorization, `Bearer ${TOKEN}`);
  assert.equal(init.headers['ChatGPT-Account-Id'], 'acct_1');
  assert.equal(init.headers['Content-Type'], 'application/json');
  assert.equal(init.headers['User-Agent'], 'Joyride-iOS-Host/1');
  assert.equal(init.body, javaShape(SDP, true));
});

test('exchange omits ChatGPT-Account-Id when there is no account', async () => {
  const {fetch, calls} = fakeFetch(() => json(ANSWER));
  await exchange(SDP, {credentials: {token: TOKEN, accountId: null}, fetch});
  assert.equal('ChatGPT-Account-Id' in calls[0].init.headers, false);
});

test('exchange rejects invalid answers', async () => {
  const bad = [
    {session: {id: 'x'}, transport: {type: 'webrtc', sdp: 'nope'}},
    {session: {id: 'x'}, transport: {type: 'webrtc', dcid: 1, sdp: 'v=0'}},
    {session: {id: 'x'.repeat(257)}, transport: {type: 'webrtc', sdp: 'v=0'}},
    {session: {id: ' '}, transport: {type: 'webrtc', sdp: 'v=0'}},
    {session: {id: 'x'}, transport: {type: 'websocket', sdp: 'v=0'}},
    {transport: {type: 'webrtc', sdp: 'v=0'}},
  ];
  for (const body of bad) {
    const {fetch} = fakeFetch(() => json(body));
    await assert.rejects(exchange(SDP, {credentials: CREDS, fetch}),
      (e) => e instanceof SignalingError && e.category === 'answer');
  }
  const {fetch} = fakeFetch(() => new Response('not json', {status: 200}));
  await assert.rejects(exchange(SDP, {credentials: CREDS, fetch}), (e) => e.category === 'answer');
  // dcid absent is allowed, like the Java parse.
  const ok = fakeFetch(() => json({session: {id: 'x'}, transport: {type: 'webrtc', sdp: 'v=0'}}));
  assert.deepEqual(await exchange(SDP, {credentials: CREDS, fetch: ok.fetch}), {id: 'x', sdp: 'v=0'});
});

test('exchange maps HTTP failures to Java categories', async () => {
  const cases = [
    [401, 'whatever', 'access', false],
    [403, '', 'access', true],
    [400, '{"error":"Skydive entitlement missing"}', 'entitlement', true],
    [400, '{"error":"you do not_have-access"}', 'entitlement', true],
    [400, '{"error":"unauthorized client"}', 'access', false],
    [400, '<!DOCTYPE html><html><body>blocked</body></html>', 'html', false],
    [400, '', 'empty', false],
    [400, 'unsupported platform macos', 'platform', false],
    [400, 'bad sdp', 'transport', false],
    [400, 'reasoning_effort invalid', 'reasoning_effort', false],
    [400, 'field missing', 'schema', false],
    [400, '{"x":1}', 'json', false],
    [400, 'huh', 'other', false],
    [500, 'boom', '', false],
  ];
  for (const [status, text, cat, denied] of cases) {
    const {fetch} = fakeFetch(() => new Response(text, {status}));
    await assert.rejects(exchange(SDP, {credentials: CREDS, fetch}), (e) => {
      assert.ok(e instanceof SignalingError);
      assert.equal(e.status, status);
      assert.equal(e.category, cat, `${status} ${text}`);
      assert.equal(e.accessDenied, denied, `${status} ${text}`);
      assert.ok(!e.message.includes(text) || text === '', 'server text must not reach the message');
      return true;
    });
  }
});

test('category reads only the first 8192 bytes of a 400 body', async () => {
  const text = 'a'.repeat(9000) + ' entitlement';
  const {fetch} = fakeFetch(() => new Response(text, {status: 400}));
  await assert.rejects(exchange(SDP, {credentials: CREDS, fetch}), (e) => e.category === 'other');
  assert.equal(category(400, null), 'empty');
  assert.equal(category(404, 'x'), '');
});

test('exchange refreshes once after 401 when given a credential function', async () => {
  const seen = [];
  const {fetch, calls} = fakeFetch((url, init, n) => n === 1 ? new Response('', {status: 401}) : json(ANSWER));
  const credentials = async ({refresh}) => { seen.push(refresh); return {token: refresh ? 'fresh' : TOKEN, accountId: 'a'}; };
  assert.deepEqual(await exchange(SDP, {credentials, fetch}), {id: 'sess_1', sdp: 'v=0\r\nanswer'});
  assert.deepEqual(seen, [false, true]);
  assert.equal(calls[1].init.headers.Authorization, 'Bearer fresh');
  const twice = fakeFetch(() => new Response('', {status: 401}));
  await assert.rejects(exchange(SDP, {credentials, fetch: twice.fetch}), (e) => e.status === 401 && e.category === 'access');
  assert.equal(twice.calls.length, 2);
});

test('exchange rejects an oversized answer', async () => {
  const big = JSON.stringify({...ANSWER, pad: 'x'.repeat(140000)});
  const {fetch} = fakeFetch(() => new Response(big, {status: 200}));
  await assert.rejects(exchange(SDP, {credentials: CREDS, fetch}), (e) => e.category === 'oversized');
});

test('exchange times out', async () => {
  const fetch = (url, init) => new Promise((resolve, reject) => {
    init.signal.addEventListener('abort', () => reject(init.signal.reason));
  });
  await assert.rejects(exchange(SDP, {credentials: CREDS, fetch, timeoutMs: 50}),
    (e) => e instanceof SignalingError && e.category === 'timeout');
});

test('exchange times out while reading a slow body', async () => {
  const fetch = async (url, init) => new Response(new ReadableStream({
    start(c) { c.enqueue(new TextEncoder().encode('{')); init.signal.addEventListener('abort', () => c.error(init.signal.reason)); },
  }), {status: 200});
  await assert.rejects(exchange(SDP, {credentials: CREDS, fetch, timeoutMs: 50}), (e) => e.category === 'timeout');
});

test('item 4: an AbortSignal cancels the request and the timer never holds the process', {timeout: 5000}, async (t) => {
  // The fetch sees the abort and fails, as undici does.
  let seen;
  const fetch = (url, init) => new Promise((resolve, reject) => {
    seen = init.signal;
    init.signal.addEventListener('abort', () => reject(init.signal.reason));
  });
  const controller = new AbortController();
  const pending = exchange(SDP, {credentials: CREDS, fetch, timeoutMs: 60_000, signal: controller.signal});
  await new Promise((r) => setImmediate(r));
  const started = Date.now();
  controller.abort();
  await assert.rejects(pending, (e) => e instanceof SignalingError && e.category === 'cancelled' && !e.message.includes(TOKEN));
  assert.ok(Date.now() - started < 1000);
  assert.equal(seen.aborted, true);
  // Already aborted: nothing is sent.
  const {fetch: never, calls} = fakeFetch(() => json(ANSWER));
  await assert.rejects(exchange(SDP, {credentials: CREDS, fetch: never, signal: AbortSignal.abort()}),
    (e) => e.category === 'cancelled');
  assert.equal(calls.length, 0);
  // The deadline timer is unref'd and cleared.
  const timers = [];
  const realSet = globalThis.setTimeout;
  t.mock.method(globalThis, 'setTimeout', (fn, ms) => { const h = realSet(fn, ms); timers.push({h, ms}); return h; });
  await exchange(SDP, {credentials: CREDS, fetch: fakeFetch(() => json(ANSWER)).fetch, timeoutMs: 15000});
  const deadline = timers.find((x) => x.ms === 15000);
  assert.ok(deadline, 'deadline timer created');
  assert.equal(deadline.h.hasRef(), false);
});

test('fix2 item 3: an abort while a 400 body is read is cancelled, not unreadable', {timeout: 5000}, async () => {
  const controller = new AbortController();
  const fetch = async (url, init) => new Response(new ReadableStream({
    start(c) {
      c.enqueue(new TextEncoder().encode('{"error":'));
      init.signal.addEventListener('abort', () => c.error(init.signal.reason), {once: true});
    },
  }), {status: 400});
  const pending = exchange(SDP, {credentials: CREDS, fetch, timeoutMs: 60_000, signal: controller.signal});
  await new Promise((r) => setTimeout(r, 20));
  controller.abort();
  await assert.rejects(pending, (e) => e instanceof SignalingError && e.category === 'cancelled');
  // A 400 body that fails on its own is still unreadable.
  const broken = async () => new Response(new ReadableStream({start(c) { c.error(Error('reset')); }}), {status: 400});
  await assert.rejects(exchange(SDP, {credentials: CREDS, fetch: broken}),
    (e) => e.status === 400 && e.category === 'unreadable');
});

test('exchange requires a token', async () => {
  const {fetch, calls} = fakeFetch(() => json(ANSWER));
  await assert.rejects(exchange(SDP, {credentials: {token: ' '}, fetch}), (e) => e.category === 'signin');
  assert.equal(calls.length, 0);
});

test('exchange does not follow redirects (real fetch, local server)', async () => {
  let hits = 0, followed = 0;
  const server = createServer((req, res) => {
    if (req.url === '/elsewhere') { followed++; res.end(JSON.stringify(ANSWER)); return; }
    hits++;
    res.writeHead(302, {Location: '/elsewhere'}).end();
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const local = `http://127.0.0.1:${server.address().port}/realtime/sd`;
  try {
    const fetch = (url, init) => globalThis.fetch(local, init);
    await assert.rejects(exchange(SDP, {credentials: CREDS, fetch}),
      (e) => e instanceof SignalingError && e.status === 302 && e.category === '');
    assert.equal(hits, 1);
    assert.equal(followed, 0);
  } finally { server.close(); }
});

test('no failure path leaks the token', async () => {
  const failures = [
    () => new Response(`echo ${TOKEN}`, {status: 400}),
    () => new Response(`echo ${TOKEN}`, {status: 401}),
    () => new Response(`echo ${TOKEN}`, {status: 403}),
    () => new Response(`<html>${TOKEN}`, {status: 400}),
    () => json({session: {id: TOKEN}, transport: {type: 'webrtc', sdp: TOKEN}}),
    () => new Response('x'.repeat(140000) + TOKEN, {status: 200}),
    () => { throw new Error(`network down ${TOKEN}`); },
  ];
  for (const respond of failures) {
    const {fetch} = fakeFetch(respond);
    const error = await exchange(SDP, {credentials: CREDS, fetch}).then(() => null, (e) => e);
    assert.ok(error instanceof SignalingError);
    const text = [String(error), error.message, error.stack, JSON.stringify(error), JSON.stringify(error.cause ?? null)].join('\n');
    assert.ok(!text.includes(TOKEN), `token leaked via ${error.category}`);
    assert.ok(!text.includes('tok_SECRET'), `token leaked via ${error.category}`);
  }
});
