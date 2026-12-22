// Mac target for the existing Skydive device RPCs. The helper owns display
// checks and native events, and never receives a shell command or a filename.
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {compileSwift} from './swift.mjs';

// The shared kernel normalizes Mac editing chords to Android names. Translate
// only known keys back to macOS virtual key codes (Carbon Events.h).
const keys = new Map([
  ['esc',53], ['escape',53], ['return',36], ['enter',36], ['space',49], ['tab',48],
  ['backspace',51], ['delete',117], ['left',123], ['right',124], ['down',125], ['up',126],
]);
const shortcuts = new Map([
  ['spotlight',49], ['back',33], ['browser_back',33], ['browserback',33], ['alt+left',33],
  ['ctrl+a',0], ['ctrl+c',8], ['ctrl+x',7], ['ctrl+v',9], ['ctrl+z',6], ['ctrl+shift+z',6],
]);

export class MacDevice {
  constructor({onStop, compile = compileSwift, launch = spawn, timeoutMs = 15000} = {}) {
    this.onStop = onStop;
    this.compile = compile;
    this.launch = launch;
    this.timeoutMs = timeoutMs;
    this.stopped = false;
  }

  async open({signal} = {}) {
    signal?.throwIfAborted();
    const path = await this.compile('MacInput');
    signal?.throwIfAborted();
    if (this.stopped || this.child) throw Error('Mac controller cannot be reused');
    const child = this.child = this.launch(path, [], {stdio:['pipe','pipe','inherit']});
    const fail = message => {
      if (this.stopped) return;
      this.abort(Error(message));
      if (this.size) this.onStop?.(message);
    };
    const stop = () => this.abort();
    signal?.addEventListener('abort', stop, {once:true});
    this.exited = new Promise(resolve => child.once('close', () => {
      signal?.removeEventListener('abort', stop);
      clearTimeout(this.force);
      this.closed = true;
      fail('Mac input helper exited');
      resolve(true);
    }));
    child.on('error', error => fail(error.message));
    child.stdin.on('error', () => fail('Mac input disconnected'));
    child.stdout.on('error', () => fail('Mac input disconnected'));
    const ready = this.wait();
    createInterface({input:child.stdout}).on('line', line => {
      if (this.stopped) return;
      let value;
      try { value = JSON.parse(line); } catch {}
      if (typeof value?.error === 'string') return fail(value.error);
      if (!this.pending) return fail('Unexpected Mac input reply');
      if (!this.size) {
        if (![value?.width, value?.height].every(n => Number.isSafeInteger(n) && n > 0))
          return fail('Invalid Mac display size');
        this.size = {width:value.width, height:value.height};
      } else if (value?.ok !== true) return fail('Mac input failed');
      clearTimeout(this.pending.timer);
      this.pending.resolve(this.size);
      this.pending = undefined;
    });
    return ready;
  }

  // The kernel executes one device RPC at a time. Never enqueue input that
  // could fire later, after a stop or a change to the underlying display.
  wait() {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.abort(Error('Mac input timed out'));
        if (this.size) this.onStop?.('Mac input timed out');
      }, this.timeoutMs);
      this.pending = {resolve, reject, timer};
    });
  }

  async send(command) {
    if (this.stopped || !this.size) throw Error('Mac controller is not running');
    if (this.pending) throw Error('Mac input already in progress');
    const line = JSON.stringify(command) + '\n';
    const ack = this.wait();
    this.child.stdin.write(line);
    await ack;
  }

  abort(error = Error('Mac controller stopped')) {
    if (this.stopped) return;
    this.stopped = true;
    if (this.pending) {
      clearTimeout(this.pending.timer);
      this.pending.reject(error);
      this.pending = undefined;
    }
    // EOF allows the helper to release a held mouse button first.
    if (this.child && !this.closed) {
      this.child.stdin.end();
      this.force = setTimeout(() => this.child.kill('SIGKILL'), 1000).unref();
    }
  }

  async close() {
    this.abort();
    return this.exited ?? true;
  }

  async home() {}  // Leave the user-selected desktop in place.
  async configureStream() {}  // ffmpeg captures this display directly.

  pointer(op, points, extra) {
    const {width, height} = this.size ?? {};
    if (!points.length || !points.every(([x, y]) =>
      Number.isFinite(x) && Number.isFinite(y) && x >= 0 && y >= 0 && x < width && y < height))
      throw Error('Point outside Mac display');
    return this.send({op, points, ...extra});
  }

  move(x, y) { return this.pointer('move', [[x, y]]); }
  tap(x, y) { return this.pointer('click', [[x, y]]); }
  longPress(x, y) { return this.pointer('right', [[x, y]]); }
  drag(x, y, tx, ty, ms) { return this.touchPath([[x, y], [tx, ty]], ms); }
  touchPath(points, ms) { return this.pointer('drag', points, {ms}); }
  scroll(x, y, dx, dy) {
    return this.pointer('scroll', [[x, y]], {dx:Math.round(dx), dy:Math.round(dy)});
  }
  typeText(text) { return this.send({op:'text', text}); }

  async pressKey(name) {
    const key = name.toLowerCase();
    if (/^[a-z0-9]$/.test(key)) await this.typeText(name);
    else if (keys.has(key)) await this.send({op:'key', code:keys.get(key)});
    else if (shortcuts.has(key))
      await this.send({op:'key', code:shortcuts.get(key), command:true, shift:key === 'ctrl+shift+z'});
    else {
      const match = /^(ctrl\+)?(shift\+)?(left|right|up|down|home|end)$/.exec(key);
      if (!match) return false;
      const [, ctrl, shift, motion] = match;
      const edge = motion === 'home' || motion === 'end';
      const direction = !edge ? motion : motion === 'home' ? (ctrl ? 'up' : 'left') : (ctrl ? 'down' : 'right');
      await this.send({op:'key', code:keys.get(direction), command:edge, shift:!!shift, option:!edge && !!ctrl});
    }
    return true;
  }
}
