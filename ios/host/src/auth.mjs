// ChatGPT credentials for the iOS host. Port of ChatLogin.kt + ChatCredentials.kt.
// Order: our own store (~/.joyride-ios/auth.json, ours to refresh), then Codex
// CLI's ~/.codex/auth.json strictly read-only, then a browser PKCE login.
// Never log or embed a token in an error message.

import {createHash, randomBytes} from 'node:crypto';
import {createServer} from 'node:http';
import {mkdir, readFile, rename, writeFile, chmod} from 'node:fs/promises';
import {homedir} from 'node:os';
import {dirname, join} from 'node:path';

const CLIENT_ID = 'app_EMoamEEZ73f0CkXaXp7hrann';
const ISSUER = 'https://auth.openai.com';
const ORIGINATOR = 'joyride-ios';
const CALLBACK_PORT = 1455;
const CALLBACK_TIMEOUT_MS = 170_000;
const STORE_SKEW_MS = 60_000;      // ChatLogin.access: refresh a minute early
const CODEX_SKEW_MS = 120_000;     // Codex tokens must have more than 2 min left
const ACCOUNT_FORMAT = /^[A-Za-z0-9_-]{1,128}$/;

export class AuthError extends Error {
  // code is a local constant; the message never contains server text or tokens.
  constructor(code, message, status = 0) {
    super(message);
    this.name = 'AuthError';
    this.code = code;
    this.status = status;
  }
}

function expand(path) {
  return path === '~' ? homedir() : path.startsWith('~/') ? join(homedir(), path.slice(2)) : path;
}

function claims(jwt) {
  if (typeof jwt !== 'string') return null;
  const parts = jwt.split('.');
  if (parts.length !== 3) return null;
  try { return JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')); } catch { return null; }
}

// Routing hint only. OpenAI authenticates the bearer and decides access.
function workspace(jwt) {
  const id = claims(jwt)?.['https://api.openai.com/auth']?.chatgpt_account_id;
  return typeof id === 'string' && ACCOUNT_FORMAT.test(id) ? id : null;
}

function account(value) {
  return typeof value === 'string' && ACCOUNT_FORMAT.test(value) ? value : null;
}

async function readJson(path) {
  let text;
  try { text = await readFile(path, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return null; throw new AuthError('unreadable', 'Credential file is unreadable'); }
  try { return JSON.parse(text); } catch { throw new AuthError('unreadable', 'Credential file is not valid JSON'); }
}

async function writeStore(path, session) {
  await mkdir(dirname(path), {recursive: true, mode: 0o700});
  const temp = `${path}.${process.pid}.tmp`;
  await writeFile(temp, JSON.stringify(session), {mode: 0o600});
  await chmod(temp, 0o600);
  await rename(temp, path);
}

async function tokenRequest(fields, {fetch, issuer}) {
  const body = new URLSearchParams({...fields, client_id: CLIENT_ID}).toString();
  let response;
  try {
    response = await fetch(`${issuer}/oauth/token`, {
      method: 'POST', redirect: 'manual', body, signal: AbortSignal.timeout(15000),
      headers: {'Content-Type': 'application/x-www-form-urlencoded'},
    });
  } catch { throw new AuthError('network', 'Token request failed'); }
  if (response.status !== 200) {
    response.body?.cancel().catch(() => {});
    throw new AuthError('exchange', `Token request returned HTTP ${response.status}`, response.status);
  }
  try {
    const text = await response.text();
    if (text.length > 131072) throw new Error();
    const result = JSON.parse(text);
    if (typeof result.access_token !== 'string' || result.access_token === '') throw new Error();
    return result;
  } catch { throw new AuthError('exchange', 'Token response was invalid'); }
}

// ChatLogin.exchange: store {access_token, account_id, refresh_token, expires}.
async function exchangeTokens(fields, {fetch, issuer, store, now, previousAccount = null}) {
  const result = await tokenRequest(fields, {fetch, issuer});
  const token = result.access_token;
  // A fresh browser login must never inherit the last workspace.
  const accountId = workspace(token) ?? workspace(result.id_token) ?? previousAccount;
  const refresh = typeof result.refresh_token === 'string' && result.refresh_token !== ''
    ? result.refresh_token : fields.refresh_token;
  const expiresIn = Number.isFinite(result.expires_in) ? result.expires_in : 3600;
  await writeStore(store, {access_token: token, account_id: accountId, refresh_token: refresh,
    expires: now() + expiresIn * 1000});
  return {token, accountId};
}

export async function loadCredentials({
  codexAuth = '~/.codex/auth.json', store = '~/.joyride-ios/auth.json',
  fetch = globalThis.fetch, now = Date.now, issuer = ISSUER, openUrl, refresh = false,
} = {}) {
  const storePath = expand(store);
  const session = await readJson(storePath);
  if (session && typeof session.access_token === 'string' && session.access_token !== '') {
    const accountId = account(session.account_id) ?? workspace(session.access_token);
    if (!refresh && Number(session.expires) > now() + STORE_SKEW_MS)
      return {token: session.access_token, accountId, source: 'joyride'};
    if (typeof session.refresh_token === 'string' && session.refresh_token !== '') {
      const fresh = await exchangeTokens({grant_type: 'refresh_token', refresh_token: session.refresh_token},
        {fetch, issuer, store: storePath, now, previousAccount: accountId});
      return {...fresh, source: 'joyride'};
    }
  }

  // Read-only: refreshing Codex's token would rotate its refresh token and
  // sign Codex CLI out. Only use an access token that is comfortably valid.
  const codex = await readJson(expand(codexAuth));
  let codexExpired = false;
  const codexToken = codex?.tokens?.access_token;
  if (typeof codexToken === 'string' && codexToken !== '') {
    const exp = claims(codexToken)?.exp;
    if (Number.isFinite(exp) && exp * 1000 > now() + CODEX_SKEW_MS) {
      return {token: codexToken, accountId: account(codex.tokens.account_id) ?? workspace(codexToken), source: 'codex'};
    }
    codexExpired = true;
  }

  if (openUrl) return {...await login({openUrl, store, fetch, now, issuer}), source: 'login'};
  if (codexExpired)
    throw new AuthError('codex_expired', 'Codex sign-in is about to expire: run `codex` once or `joyride-ios login`');
  throw new AuthError('signin_required', 'Sign-in required: run `joyride-ios login` (or sign in to Codex CLI)');
}

const encode = (bytes) => Buffer.from(bytes).toString('base64url');

export function authorizeUrl({state, challenge, issuer = ISSUER, port = CALLBACK_PORT}) {
  const url = new URL(`${issuer}/oauth/authorize`);
  const query = {
    response_type: 'code', client_id: CLIENT_ID, redirect_uri: `http://127.0.0.1:${port}/auth/callback`,
    scope: 'openid profile email offline_access', state,
    code_challenge: challenge, code_challenge_method: 'S256',
    id_token_add_organizations: 'true', codex_cli_simplified_flow: 'true', originator: ORIGINATOR,
  };
  for (const [k, v] of Object.entries(query)) url.searchParams.append(k, v);
  return url.toString();
}

function receiveCode({state, port, timeoutMs, onListening}) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      server.close();
      server.closeAllConnections?.();
      fn(value);
    };
    const reply = (res, status, text) => {
      res.writeHead(status, {'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer',
        'Content-Type': 'text/plain; charset=utf-8', Connection: 'close'});
      res.end(text);
    };
    const server = createServer((req, res) => {
      let url;
      try { url = new URL(req.url, 'http://127.0.0.1'); } catch { return reply(res, 400, 'Bad request'); }
      if (req.method !== 'GET' || url.pathname !== '/auth/callback') return reply(res, 404, 'Not found');
      // Ignore anything that does not carry our state; keep waiting.
      if (url.searchParams.get('state') !== state) return reply(res, 400, 'Sign-in state did not match');
      const code = url.searchParams.get('code');
      if (!code || url.searchParams.get('error') != null) {
        reply(res, 200, 'Sign-in was cancelled. You can close this tab.');
        return finish(reject, new AuthError('denied', 'Sign-in was cancelled'));
      }
      reply(res, 200, 'Signed in. Return to the terminal to finish.');
      finish(resolve, code);
    });
    const timer = setTimeout(() => finish(reject, new AuthError('timeout', 'Sign-in expired')), timeoutMs);
    server.on('error', () => finish(reject, new AuthError('listen', `Could not listen on 127.0.0.1:${port}`)));
    server.listen(port, '127.0.0.1', () => {
      Promise.resolve(onListening()).catch(() => finish(reject, new AuthError('open', 'Could not open the browser')));
    });
  });
}

export async function login({
  openUrl, store = '~/.joyride-ios/auth.json', fetch = globalThis.fetch, now = Date.now,
  issuer = ISSUER, port = CALLBACK_PORT, timeoutMs = CALLBACK_TIMEOUT_MS,
} = {}) {
  if (typeof openUrl !== 'function') throw new AuthError('open', 'login needs openUrl');
  const state = encode(randomBytes(32));
  const verifier = encode(randomBytes(32));
  const challenge = encode(createHash('sha256').update(verifier).digest());
  const url = authorizeUrl({state, challenge, issuer, port});
  const code = await receiveCode({state, port, timeoutMs, onListening: () => openUrl(url)});
  const credentials = await exchangeTokens({grant_type: 'authorization_code', code,
    redirect_uri: `http://127.0.0.1:${port}/auth/callback`, code_verifier: verifier},
  {fetch, issuer, store: expand(store), now});
  return {...credentials, source: 'login'};
}
