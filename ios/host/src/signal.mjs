// Port of kernel/service/src/inc/fun/joyride/skydive/SkydiveSignaling.java.
// A single fresh, typed session: callers supply only the SDP, the ink flag and
// credentials. Never put server text or tokens into errors or logs.

const ENDPOINT = 'https://chatgpt.com/realtime/sd';
const USER_AGENT = 'Joyride-iOS-Host/1';
const ANSWER_LIMIT = 131072;
const DETAIL_LIMIT = 8192;

export class SignalingError extends Error {
  // status: HTTP status, or 0 for local failures (timeout, network, answer).
  // category: a local constant only, never server text.
  constructor(status, category, message = 'Skydive signaling failed') {
    super(message);
    this.name = 'SignalingError';
    this.status = status;
    this.category = category;
  }

  get accessDenied() {
    return this.status === 403 || (this.status === 400 && this.category === 'entitlement');
  }

  toJSON() {
    return {name: this.name, status: this.status, category: this.category, accessDenied: this.accessDenied};
  }
}

// Same rules as SkydiveSignaling.Status.category. `detail` is the first
// 8192 bytes of a 400 body as text, or null when there is no body.
export function category(code, detail) {
  if (code === 401 || code === 403) return 'access';
  if (code !== 400) return '';
  if (detail == null) return 'empty';
  const message = detail.toLowerCase();
  if (message.trim() === '') return 'empty';
  if (message.includes('<html')) return 'html';
  if (message.includes('platform') || message.includes('macos') || message.includes('android')) return 'platform';
  const words = message.replaceAll('_', ' ').replaceAll('-', ' ');
  if (['entitlement', 'access denied', 'no access', 'not have access', 'n’t have access', "n't have access",
    'skydive access required', 'forbidden', 'not entitled', 'permission denied', 'skydive not enabled',
    'skydive is not enabled'].some((w) => words.includes(w))) return 'entitlement';
  if (['permission', 'access', 'unauthorized', 'not allowed', 'unsupported client', 'entitlement', 'forbidden',
    'not enabled', 'authorization'].some((w) => message.includes(w))) return 'access';
  if (message.includes('sdp') || message.includes('webrtc')) return 'transport';
  for (const field of ['keyboard', 'command_extensions', 'timing', 'reasoning_effort', 'drawing', 'previews',
    'model', 'audio', 'video', 'transport', 'computer', 'input', 'session'])
    if (message.includes(field)) return field;
  if (message.includes('missing') || message.includes('required') || message.includes('validation')) return 'schema';
  return message.trimStart().startsWith('{') ? 'json' : 'other';
}

// SkydiveSignaling.offer(sdp, MACOS_EVALUATION, ink), same keys in the same order.
export function offerBody(sdp, {ink = false} = {}) {
  const drawing = ink ? ['ink', 'annotations.clear'] : [];
  const computer = {
    platform: 'macos',
    reasoning_effort: 'low',
    command_extensions: ['hangup'],
    timing: {sleep_mode: 'relative', client_monotonic: true, client_action_freshness: true},
    keyboard: {keys: [], symbolic_hotkeys: []},
    drawing: {supported: drawing},
    previews: [],
  };
  return {
    session: {type: 'skydive', computer, input: []},
    transport: {type: 'webrtc', dcid: 0, sdp},
  };
}

// SkydiveSignaling.parse.
export function parseAnswer(body) {
  const session = body?.session, transport = body?.transport;
  const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
  if (!isObject(session) || !isObject(transport) || transport.type !== 'webrtc'
      || ('dcid' in transport && transport.dcid !== 0)
      || typeof session.id !== 'string' || session.id.trim() === '' || session.id.length > 256
      || typeof transport.sdp !== 'string' || !transport.sdp.startsWith('v=0'))
    throw new SignalingError(0, 'answer', 'Invalid Skydive answer');
  return {id: session.id, sdp: transport.sdp};
}

async function readCapped(response, limit, {truncate}) {
  if (!response.body) return null;
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const {done, value} = await reader.read();
      if (done) break;
      if (size + value.length > limit) {
        if (!truncate) throw new SignalingError(0, 'oversized', 'Oversized Skydive answer');
        chunks.push(value.subarray(0, limit - size));
        size = limit;
        break;
      }
      chunks.push(value);
      size += value.length;
    }
  } finally {
    reader.cancel().catch(() => {});
  }
  return Buffer.concat(chunks, size).toString('utf8');
}

// POST the offer to /realtime/sd and return the parsed answer. `credentials`
// is {token, accountId} or an async function ({refresh}) => {token, accountId};
// a function gets one refresh retry after a 401. `signal` cancels the request
// (the session ended); it then fails with category 'cancelled'.
export async function exchange(sdp, {credentials, fetch = globalThis.fetch, timeoutMs = 15000, ink = false, signal} = {}) {
  const body = JSON.stringify(offerBody(sdp, {ink}));
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs);
  timer.unref?.();
  const cancel = () => controller.abort();
  if (signal?.aborted) cancel();
  else signal?.addEventListener('abort', cancel, {once: true});
  const ended = () => timedOut ? new SignalingError(0, 'timeout', 'Skydive ended')
    : signal?.aborted ? new SignalingError(0, 'cancelled', 'Skydive request cancelled') : null;
  const current = typeof credentials === 'function' ? credentials : async () => credentials;
  try {
    let credential = await current({refresh: false});
    for (let attempt = 0; ; attempt++) {
      if (ended()) throw ended();
      if (!credential || typeof credential.token !== 'string' || credential.token.trim() === '')
        throw new SignalingError(0, 'signin', 'Sign-in required');
      const headers = {
        'User-Agent': USER_AGENT,
        'Content-Type': 'application/json',
        Authorization: `Bearer ${credential.token}`,
      };
      if (credential.accountId != null) headers['ChatGPT-Account-Id'] = credential.accountId;
      let response;
      try {
        response = await fetch(ENDPOINT, {
          method: 'POST', headers, body, redirect: 'manual', cache: 'no-store', signal: controller.signal,
        });
      } catch {
        throw ended() ?? new SignalingError(0, 'network', 'Skydive request failed');
      }
      const status = response.status;
      if (status === 401 && attempt === 0 && typeof credentials === 'function') {
        response.body?.cancel().catch(() => {});
        const next = await current({refresh: true});
        if (next?.token && next.token !== credential.token) { credential = next; continue; }
      }
      if (status < 200 || status > 299) {
        let detail = null;
        if (status === 400) {
          try { detail = await readCapped(response, DETAIL_LIMIT, {truncate: true}); }
          catch { throw ended() ?? new SignalingError(400, 'unreadable', 'Skydive rejected the offer'); }
        } else {
          response.body?.cancel().catch(() => {});
        }
        throw new SignalingError(status, category(status, detail), `Skydive returned HTTP ${status}`);
      }
      let text;
      try { text = await readCapped(response, ANSWER_LIMIT, {truncate: false}); }
      catch (failure) {
        if (failure instanceof SignalingError) throw failure;
        throw ended() ?? new SignalingError(0, 'network', 'Skydive request failed');
      }
      let parsed;
      try { parsed = JSON.parse(text ?? ''); }
      catch { throw new SignalingError(0, 'answer', 'Invalid Skydive answer'); }
      return parseAnswer(parsed);
    }
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', cancel);
  }
}
