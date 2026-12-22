// iPhone end of the Skydive device RPCs. WebDriverAgent (W3C + /wda routes)
// stands in for Android's accessibility service. Coordinates reaching
// WdaDevice are iOS points; createDispatch maps picture pixels to points.
import timing from '../../../kernel/runtime/skydive/timing.json' with {type:'json'};

// press_key table (names come from kernel/runtime/skydive/commands.mjs chord()
// and SkydiveForeground.kt; matched case-insensitively like Android):
//   back, esc, escape, browser_back, browserback, alt+left
//                       -> no iOS Back: left-edge swipe x=2 -> 60% width at
//                          mid height, 250 ms; true once the swipe is sent
//   spotlight           -> POST /wda/homescreen (SkydiveForeground opens the
//                          launcher only for spotlight)
//   return, enter       -> /wda/keys ["\n"]
//   backspace           -> /wda/keys ["\b"] (XCUIKeyboardKeyDelete)
//   one of [a-zA-Z0-9]  -> /wda/keys [char] (SkydiveEditor commitText; the
//                          kernel sends `key a` for a single-character press)
//   home, end, delete, tab, left/right/up/down, ctrl+* (a/c/v/x/z, shift+z)
//                       -> false: home/end are caret moves (the kernel sends
//                          Home for cmd+left), and the iOS soft keyboard has
//                          no such key and WDA no caret or clipboard API. The
//                          kernel treats false as an interrupted command.
const BACK = new Set(['back','esc','escape','browser_back','browserback','alt+left']);
const HOME = new Set(['spotlight']);
const TYPED = new Map([['return','\n'], ['enter','\n'], ['backspace','\b']]);

const TAP_HOLD_MS = 600;   // right click = long press, as SkydiveGesture.kt
const DRAG_MS = 200;       // one-shot drag duration, as SkydiveGesture.kt
const SEGMENT_MS = 100;    // per-move duration when a phased drag is replayed

export class WdaError extends Error {
  constructor(path, status, value) {
    super(`WDA ${path} failed (${status})${value?.error ? ': ' + value.error : ''}`);
    this.status = status;
    this.wdaError = typeof value?.error === 'string' ? value.error : undefined;
  }
}

export class WdaDevice {
  // Every request has a deadline (session creation can take longer while WDA
  // attaches to the app); abort() cancels whatever is in flight at teardown.
  constructor({baseUrl = 'http://127.0.0.1:8100', fetch = globalThis.fetch, timeoutMs = 15000, createTimeoutMs = 30000} = {}) {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.fetch = fetch;
    this.timeoutMs = timeoutMs;
    this.createTimeoutMs = createTimeoutMs;
    this.session = undefined;
    this.size = undefined;
    this.inflight = new AbortController();
  }

  /** Fail every request in flight now; later requests (close) still run. */
  abort() {
    this.inflight.abort(Error('WDA request cancelled'));
    this.inflight = new AbortController();
  }

  // cancellable:false keeps abort() from cutting the request short; only its
  // own deadline ends it.
  async request(method, path, body, {timeoutMs = this.timeoutMs, cancellable = true} = {}) {
    const signal = cancellable ? AbortSignal.any([AbortSignal.timeout(timeoutMs), this.inflight.signal])
      : AbortSignal.timeout(timeoutMs);
    // Race the signal too: the deadline must hold even if fetch ignores it.
    const aborted = new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), {once:true}));
    aborted.catch(() => {});
    const exchange = (async () => {
      const response = await this.fetch(this.baseUrl + path, {
        method, signal,
        headers: body === undefined ? undefined : {'content-type':'application/json'},
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const text = await response.text();
      let json;
      try { json = text ? JSON.parse(text) : {}; } catch { json = {}; }
      if (!response.ok || json.value?.error) throw new WdaError(path, response.status, json.value);
      return json;
    })();
    exchange.catch(() => {});
    try {
      return await Promise.race([exchange, aborted]);
    } catch (error) {
      if (!signal.aborted || error instanceof WdaError) throw error;
      throw Error(signal.reason?.name === 'TimeoutError' ? `WDA ${path} timed out after ${timeoutMs} ms`
        : `WDA ${path} cancelled`);
    }
  }

  sessionPath(path) {
    if (!this.session) throw Error('WDA session is not open');
    return `/session/${this.session}${path}`;
  }

  post(path, body = {}) { return this.request('POST', this.sessionPath(path), body); }

  // POST /session is never sent once `signal` is aborted. Once sent, abort()
  // does not cancel it: WDA may already have created the session, so the
  // request runs to its own deadline and the id is recorded for close().
  async open({signal} = {}) {
    if (signal?.aborted) throw Error('WDA /session cancelled');
    const creating = this.request('POST', '/session', {capabilities:{alwaysMatch:{}}},
      {timeoutMs:this.createTimeoutMs, cancellable:false}).then(created => {
      const id = created.sessionId ?? created.value?.sessionId;
      if (typeof id !== 'string' || !id) throw Error('WDA returned no session id');
      this.session = id;
    }).finally(() => { if (this.creating === creating) this.creating = undefined; });
    this.creating = creating;
    await creating;
    if (signal?.aborted) throw Error('WDA session opened after cancel');
    this.size = await this.windowSize();
    return this.size;
  }

  /** Current window size in points; it swaps when the app rotates. */
  async windowSize() {
    const {value} = await this.request('GET', this.sessionPath('/window/size'));
    if (!(value?.width > 0 && value?.height > 0)) throw Error('WDA returned no window size');
    return {width:value.width, height:value.height};
  }

  tap(x, y) { return this.post('/wda/tap', {x, y}); }

  longPress(x, y, ms) { return this.post('/wda/touchAndHold', {x, y, duration:ms / 1000}); }

  // One touch through every point: down at the first, a timed move to each
  // following point, up at the last. W3C actions run as a single gesture.
  touchPath(points, segmentMs) {
    const [[x0, y0], ...rest] = points;
    const actions = [
      {type:'pointerMove', duration:0, x:x0, y:y0},
      {type:'pointerDown', button:0},
      ...rest.map(([x, y]) => ({type:'pointerMove', duration:segmentMs, x, y})),
      {type:'pointerUp', button:0},
    ];
    return this.post('/actions', {actions:[{type:'pointer', id:'finger1', parameters:{pointerType:'touch'}, actions}]});
  }

  drag(fx, fy, tx, ty, ms) { return this.touchPath([[fx, fy], [tx, ty]], ms); }

  typeText(text) { return this.post('/wda/keys', {value:[...text]}); }

  async pressKey(name) {
    const key = String(name).toLowerCase();
    if (BACK.has(key)) {
      const {width, height} = this.size;
      await this.drag(2, height / 2, width * 0.6, height / 2, 250);
      return true;
    }
    if (HOME.has(key)) { await this.home(); return true; }
    if (TYPED.has(key)) { await this.typeText(TYPED.get(key)); return true; }
    if (/^[a-zA-Z0-9]$/.test(name)) { await this.typeText(name); return true; }
    return false;
  }

  home() { return this.request('POST', '/wda/homescreen', {}); }

  async activeApp() {
    const {value} = await this.request('GET', '/wda/activeAppInfo');
    return typeof value?.bundleId === 'string' ? value.bundleId : null;
  }

  configureStream({fps, scale, quality}) {
    return this.post('/appium/settings', {settings:{
      mjpegServerFramerate:fps, mjpegScalingFactor:scale, mjpegServerScreenshotQuality:quality}});
  }

  // The id is forgotten only once WDA confirms the DELETE, so a failed close
  // is reported (false) and the next close() tries again. True only when no
  // session exists or WDA confirmed the DELETE. A POST /session still in
  // flight is not waited for: its session is DELETEd in the background once
  // the id arrives, and close() reports false.
  // Concurrent callers (teardown and a forced stop) share one close, so WDA
  // gets one DELETE and nobody reports the other's 404 as a failure.
  close() {
    if (this.closing) return this.closing;
    this.closing = this.closeOnce().finally(() => { this.closing = undefined; });
    return this.closing;
  }

  async closeOnce() {
    const creating = this.creating;
    if (creating) {
      console.error('Warning: WDA session creation still pending; it is closed once WDA answers');
      creating.then(() => this.close(), () => {});
      return false;
    }
    const id = this.session;
    if (!id) return true;
    try {
      // Not cancellable: teardown's abort() must not cut the DELETE it waits on.
      await this.request('DELETE', `/session/${id}`, undefined, {cancellable:false});
    } catch (error) {
      // Only WDA's own "invalid session id" proves the session is gone; any
      // other 404 (wrong endpoint, a proxy page) is a failure to close.
      if (error instanceof WdaError && error.status === 404 && /invalid session id/i.test(error.wdaError ?? '')) {
        if (this.session === id) this.session = undefined;
        return true;
      }
      console.error(`Warning: WDA session ${id} was not closed: ${error.message}`);
      return false;
    }
    if (this.session === id) this.session = undefined;
    return true;
  }
}

// Answers every device RPC android.mjs sends except skydive_open/frame/
// key_frame/stop, which the peer owns. Never throws: like SkydiveForeground
// dispatch(), any rejection or WDA failure is reported as false.
export function createDispatch(device, {picture, inputWindow}) {
  let held;        // phased drag: {id, points: [[x,y] picture px], at}
  let lastId = 0;  // a down must carry a newer gesture_id than any before it

  function toPoints(x, y) {
    const pic = picture(), size = device.size;
    if (!pic || !size || ![x, y].every(Number.isFinite) || x < 0 || y < 0 || x >= pic.width || y >= pic.height)
      return;
    return [x * size.width / pic.width, y * size.height / pic.height];
  }

  async function drag(p) {
    const {phase, gesture_id: id} = p;
    if (phase === 'cancel') {
      // A late cancel never drops a newer gesture.
      if (Number.isSafeInteger(id) && id >= lastId) { lastId = id; held = undefined; }
      return true;
    }
    if (phase === undefined) {
      const from = toPoints(p.from_x, p.from_y), to = toPoints(p.to_x, p.to_y);
      if (!from || !to || held) return false;
      device.onPointer?.(...from, true);
      if (!p.pointer_drag && device.scroll)
        await device.scroll(...from, to[0]-from[0], to[1]-from[1]);
      else {
        device.onPointer?.(...to, false);
        await device.drag(...from, ...to, DRAG_MS);
      }
      return true;
    }
    const at = toPoints(p.x, p.y);
    if (!at || !Number.isSafeInteger(id) || id <= 0) return false;
    if (phase === 'down') {
      if (held || id <= lastId) return false;
      lastId = id;
      device.onPointer?.(...at, true);
      held = {id, points:[at], at:Date.now()};
      return true;
    }
    if (!held || held.id !== id || (phase !== 'move' && phase !== 'up')) return false;
    if (Date.now() - held.at > timing.input.skydiveHoldMs) { held = undefined; return false; }
    const last = held.points.at(-1);
    if (phase === 'move') {
      device.onPointer?.(...at, false);
      if (at[0] !== last[0] || at[1] !== last[1]) held.points.push(at);
      return true;
    }
    // UP must land where the touch is, as SkydiveGesture.kt requires.
    const {points} = held;
    held = undefined;
    if (at[0] !== last[0] || at[1] !== last[1]) return false;
    // A hold without motion still needs a move for W3C to see one touch.
    await device.touchPath(points.length > 1 ? points : [points[0], points[0]], SEGMENT_MS);
    return true;
  }

  async function run(method, p) {
    switch (method) {
      case 'skydive_cursor': {
        const at = toPoints(p.x, p.y);
        if (!at) return false;
        device.onPointer?.(...at, false);
        await device.move?.(...at);
        return true;
      }
      case 'skydive_label':
        console.error(`[Skydive] ${p.text}`);
        return true;
      case 'skydive_ink': return false;  // no overlay surface on iOS
      case 'type_text':
        if (typeof p.text !== 'string' || !p.text) return false;
        await device.typeText(p.text);
        return true;
      case 'press_key':
        return typeof p.key === 'string' && await device.pressKey(p.key) === true;
      case 'click': {
        const at = toPoints(p.x, p.y);
        if (!at || held) return false;
        device.onPointer?.(...at, true);
        if (p.mouse_button === 'right') await device.longPress(...at, TAP_HOLD_MS);
        else await device.tap(...at);
        return true;
      }
      case 'drag': return drag(p);
      default: return false;  // skydive_scroll/skydive_audio: not offered on iOS
    }
  }

  return async function dispatch(method, params = {}) {
    try {
      if (method === 'drag' && params.phase === 'cancel') return await drag(params);
      if (params.input_window !== inputWindow()) return false;
      return await run(method, params);
    } catch (error) {
      console.error(`Skydive ${method} failed: ${error.message}`);
      return false;
    }
  };
}
