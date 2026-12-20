import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:net';
import {mkdtemp, mkdir, readFile, rm, stat, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {loadCredentials, login, authorizeUrl, AuthError} from '../src/auth.mjs';

const NOW = 1_800_000_000_000;
const now = () => NOW;
const SECRET = 'SECRETSIG_do_not_leak';

function jwt(payload) {
  const part = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  return `${part({alg: 'none'})}.${part(payload)}.${SECRET}`;
}
const accessFor = (account, expMs) => jwt({exp: Math.floor(expMs / 1000), 'https://api.openai.com/auth': {chatgpt_account_id: account}});

async function home() {
  const dir = await mkdtemp(join(tmpdir(), 'joyride-auth-'));
  return {
    dir,
    codex: join(dir, '.codex', 'auth.json'),
    store: join(dir, '.joyride-ios', 'auth.json'),
    async writeCodex(tokens) { await mkdir(join(dir, '.codex'), {recursive: true}); await writeFile(this.codex, JSON.stringify({auth_mode: 'chatgpt', tokens: {refresh_token: 'codex_refresh_SECRET', ...tokens}})); },
    async writeStore(session) { await mkdir(join(dir, '.joyride-ios'), {recursive: true}); await writeFile(this.store, JSON.stringify(session), {mode: 0o600}); },
    async snapshot() { const s = await stat(this.codex); return {bytes: await readFile(this.codex), mtime: s.mtimeMs}; },
    cleanup: () => rm(dir, {recursive: true, force: true}),
  };
}

const noFetch = async () => { throw new Error('unexpected fetch'); };

function tokenFetch(result, status = 200) {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({url, init, fields: Object.fromEntries(new URLSearchParams(init.body))});
    return new Response(JSON.stringify(result), {status});
  };
  return {fetch, calls};
}

test('a valid joyride store wins over codex', async () => {
  const h = await home();
  try {
    await h.writeStore({access_token: 'store_tok', account_id: 'acct_store', refresh_token: 'r', expires: NOW + 3600_000});
    await h.writeCodex({access_token: accessFor('acct_codex', NOW + 3600_000), account_id: 'acct_codex'});
    const before = await h.snapshot();
    const c = await loadCredentials({codexAuth: h.codex, store: h.store, now, fetch: noFetch});
    assert.deepEqual(c, {token: 'store_tok', accountId: 'acct_store', source: 'joyride'});
    assert.deepEqual(await h.snapshot(), before);
  } finally { await h.cleanup(); }
});

test('an expired joyride store is refreshed and rewritten 0600', async () => {
  const h = await home();
  try {
    await h.writeStore({access_token: 'old', account_id: 'acct_old', refresh_token: 'store_refresh', expires: NOW + 30_000});
    const fresh = accessFor('acct_new', NOW + 3600_000);
    const {fetch, calls} = tokenFetch({access_token: fresh, expires_in: 600});
    const c = await loadCredentials({codexAuth: h.codex, store: h.store, now, fetch, issuer: 'https://issuer.test'});
    assert.deepEqual(c, {token: fresh, accountId: 'acct_new', source: 'joyride'});
    assert.equal(calls[0].url, 'https://issuer.test/oauth/token');
    assert.equal(calls[0].init.redirect, 'manual');
    assert.deepEqual(calls[0].fields, {grant_type: 'refresh_token', refresh_token: 'store_refresh', client_id: 'app_EMoamEEZ73f0CkXaXp7hrann'});
    const saved = JSON.parse(await readFile(h.store, 'utf8'));
    assert.deepEqual(saved, {access_token: fresh, account_id: 'acct_new', refresh_token: 'store_refresh', expires: NOW + 600_000});
    assert.equal((await stat(h.store)).mode & 0o777, 0o600);
  } finally { await h.cleanup(); }
});

test('codex is used read-only when its token has more than 2 minutes left', async () => {
  const h = await home();
  try {
    const token = accessFor('acct_jwt', NOW + 10 * 60_000);
    await h.writeCodex({access_token: token, account_id: 'acct_codex'});
    const before = await h.snapshot();
    const c = await loadCredentials({codexAuth: h.codex, store: h.store, now, fetch: noFetch});
    assert.deepEqual(c, {token, accountId: 'acct_codex', source: 'codex'});
    // Account falls back to the JWT claim when tokens.account_id is absent.
    await h.writeCodex({access_token: token});
    const before2 = await h.snapshot();
    assert.equal((await loadCredentials({codexAuth: h.codex, store: h.store, now, fetch: noFetch})).accountId, 'acct_jwt');
    assert.deepEqual(await h.snapshot(), before2);
    assert.ok(before.bytes.length > 0);
    await assert.rejects(stat(h.store), {code: 'ENOENT'});
  } finally { await h.cleanup(); }
});

test('an expiring codex token is never refreshed', async () => {
  const h = await home();
  try {
    await h.writeCodex({access_token: accessFor('acct', NOW + 90_000), account_id: 'acct'});
    const before = await h.snapshot();
    await assert.rejects(loadCredentials({codexAuth: h.codex, store: h.store, now, fetch: noFetch}),
      (e) => e instanceof AuthError && e.code === 'codex_expired' && /codex/.test(e.message));
    assert.deepEqual(await h.snapshot(), before);
    await assert.rejects(stat(h.store), {code: 'ENOENT'});
  } finally { await h.cleanup(); }
});

test('nothing available asks for sign-in', async () => {
  const h = await home();
  try {
    await assert.rejects(loadCredentials({codexAuth: h.codex, store: h.store, now, fetch: noFetch}),
      (e) => e instanceof AuthError && e.code === 'signin_required');
  } finally { await h.cleanup(); }
});

test('authorizeUrl carries the ChatLogin PKCE parameters with originator joyride-ios', () => {
  const url = new URL(authorizeUrl({state: 'st', challenge: 'ch'}));
  assert.equal(url.origin + url.pathname, 'https://auth.openai.com/oauth/authorize');
  assert.deepEqual(Object.fromEntries(url.searchParams), {
    response_type: 'code', client_id: 'app_EMoamEEZ73f0CkXaXp7hrann',
    redirect_uri: 'http://127.0.0.1:1455/auth/callback', scope: 'openid profile email offline_access',
    state: 'st', code_challenge: 'ch', code_challenge_method: 'S256',
    id_token_add_organizations: 'true', codex_cli_simplified_flow: 'true', originator: 'joyride-ios',
  });
});

async function freePort() {
  const server = createServer();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const {port} = server.address();
  await new Promise((r) => server.close(r));
  return port;
}

test('login rejects a wrong state, accepts the right one and stores 0600', async () => {
  const h = await home();
  try {
    const port = await freePort();
    const access = accessFor('acct_login', NOW + 3600_000);
    const {fetch, calls} = tokenFetch({access_token: access, refresh_token: 'login_refresh', expires_in: 3600});
    let wrong;
    const openUrl = async (url) => {
      const u = new URL(url);
      const cb = `http://127.0.0.1:${port}/auth/callback`;
      assert.equal(u.searchParams.get('redirect_uri'), cb);
      wrong = await globalThis.fetch(`${cb}?code=evil&state=nope`);
      await wrong.text();
      const right = await globalThis.fetch(`${cb}?code=good_code&state=${encodeURIComponent(u.searchParams.get('state'))}`);
      await right.text();
      openUrl.verifierCheck = u.searchParams.get('code_challenge');
    };
    const c = await login({openUrl, store: h.store, fetch, now, port, issuer: 'https://issuer.test'});
    assert.equal(wrong.status, 400);
    assert.deepEqual(c, {token: access, accountId: 'acct_login', source: 'login'});
    assert.equal(calls.length, 1);
    const f = calls[0].fields;
    assert.equal(f.grant_type, 'authorization_code');
    assert.equal(f.code, 'good_code');
    const {createHash} = await import('node:crypto');
    assert.equal(createHash('sha256').update(f.code_verifier).digest('base64url'), openUrl.verifierCheck);
    const saved = JSON.parse(await readFile(h.store, 'utf8'));
    assert.equal(saved.refresh_token, 'login_refresh');
    assert.equal((await stat(h.store)).mode & 0o777, 0o600);
  } finally { await h.cleanup(); }
});

test('login reports a cancelled sign-in and a timeout', async () => {
  const h = await home();
  try {
    let port = await freePort();
    const cancel = async (url) => {
      const state = new URL(url).searchParams.get('state');
      await (await globalThis.fetch(`http://127.0.0.1:${port}/auth/callback?error=access_denied&state=${state}`)).text();
    };
    await assert.rejects(login({openUrl: cancel, store: h.store, fetch: noFetch, port}), (e) => e.code === 'denied');
    port = await freePort();
    await assert.rejects(login({openUrl: () => {}, store: h.store, fetch: noFetch, port, timeoutMs: 50}), (e) => e.code === 'timeout');
    await assert.rejects(stat(h.store), {code: 'ENOENT'});
  } finally { await h.cleanup(); }
});

test('no auth failure path leaks a token', async () => {
  const h = await home();
  try {
    const leaks = (e) => {
      const text = [String(e), e.message, e.stack, JSON.stringify(e)].join('\n');
      return text.includes(SECRET) || text.includes('SECRET');
    };
    const errors = [];
    const grab = (p) => p.then(() => assert.fail('expected failure'), (e) => errors.push(e));
    // expired codex
    await h.writeCodex({access_token: accessFor('a', NOW), account_id: 'a'});
    await grab(loadCredentials({codexAuth: h.codex, store: h.store, now, fetch: noFetch}));
    // store refresh: HTTP error echoing the token, invalid JSON, network error
    await h.writeStore({access_token: 'old_SECRET', refresh_token: 'refresh_SECRET', expires: 0});
    await grab(loadCredentials({codexAuth: h.codex, store: h.store, now, fetch: async () => new Response('bad refresh_SECRET', {status: 400})}));
    await grab(loadCredentials({codexAuth: h.codex, store: h.store, now, fetch: async () => new Response('{refresh_SECRET', {status: 200})}));
    await grab(loadCredentials({codexAuth: h.codex, store: h.store, now, fetch: async () => { throw new Error('down refresh_SECRET'); }}));
    // corrupt store file containing a token
    await writeFile(h.store, '{"access_token":"x_SECRET"');
    await grab(loadCredentials({codexAuth: h.codex, store: h.store, now, fetch: noFetch}));
    assert.equal(errors.length, 5);
    for (const e of errors) {
      assert.ok(e instanceof AuthError, String(e.name));
      assert.ok(!leaks(e), `token leaked via ${e.code}`);
    }
  } finally { await h.cleanup(); }
});

test('live: real ~/.codex/auth.json is readable read-only', {skip: process.env.JOYRIDE_IOS_LIVE !== '1'}, async () => {
  const {homedir} = await import('node:os');
  const {createHash} = await import('node:crypto');
  const path = join(homedir(), '.codex', 'auth.json');
  const hash = async () => createHash('sha256').update(await readFile(path)).digest('hex');
  const before = await hash();
  const mtime = (await stat(path)).mtimeMs;
  // An empty store path keeps our own store out of the picture.
  const c = await loadCredentials({codexAuth: path, store: join(tmpdir(), 'joyride-live-no-store.json'), fetch: noFetch});
  console.log(`source=${c.source} accountId present=${Boolean(c.accountId)}`);
  assert.equal(c.source, 'codex');
  assert.ok(c.accountId);
  assert.equal(await hash(), before);
  assert.equal((await stat(path)).mtimeMs, mtime);
});
