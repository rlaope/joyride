import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {fileURLToPath} from 'node:url';
import {compileSwift} from './swift.mjs';

// WDA broadcasts one multipart JPEG stream to each reader. Drop frames under
// backpressure, never block the independent H.264 session on the preview.
export async function mirror(url, send, signal) {
  const res = await fetch(url, {signal, redirect:'error'});
  if (!res.ok) throw Error('Preview unavailable (HTTP ' + res.status + ')');
  const start = Buffer.from([255,216]), end = Buffer.from([255,217]);
  let buf = Buffer.alloc(0);
  for await (const chunk of res.body) {
    buf = Buffer.concat([buf, chunk]);
    if (buf.length > 16 * 1024 * 1024) throw Error('Invalid WDA preview stream');
    for (;;) {
      const i = buf.indexOf(start), j = i < 0 ? -1 : buf.indexOf(end, i + 2);
      if (j < 0) break;
      send({jpeg:buf.subarray(i, j+2).toString('base64')});
      buf = buf.subarray(j+2);
    }
  }
  throw Error('WDA preview stream closed');
}

export async function openPreview({mac, mjpegUrl, signal, onStop}) {
  const path = await compileSwift('Preview');
  signal.throwIfAborted();
  const assets = fileURLToPath(new URL('../../../docs/brand/', import.meta.url));
  const child = spawn(path, [assets, mac ? 'Mac' : 'iPhone'], {stdio:['pipe','pipe','inherit']});
  const controller = new AbortController();
  const stop = reason => { if (!controller.signal.aborted) onStop(reason); };
  child.on('error', e => stop(e.message));
  child.stdin.on('error', () => stop('Preview disconnected'));
  child.once('close', () => stop('Preview closed'));
  const send = data => {
    if (child.stdin.writable && !(data.jpeg && child.stdin.writableNeedDrain))
      child.stdin.write(JSON.stringify(data) + '\n');
  };
  let answer;
  const replies = createInterface({input:child.stdout});
  replies.on('line', line => {
    if (line === 'start') answer?.(true);
    if (line === 'stop') stop('Cancelled');
  });
  const close = () => {
    controller.abort();
    answer?.(false);
    child.stdin.end();
    if (child.exitCode === null) child.kill();
  };
  signal.addEventListener('abort', close, {once:true});
  if (!mac) mirror(mjpegUrl, send, controller.signal).catch(e => stop(e.message));
  return {
    status:status => send({status}),
    transcript:text => send({text}),
    confirm(task) {
      if (signal.aborted) return Promise.resolve(false);
      return new Promise(resolve => { answer = resolve; send({confirm:task}); });
    },
    pointer:(x,y,press) => send({x,y,press}),
    start:() => send({running:true}),
    close() {
      signal.removeEventListener('abort', close);
      if (!controller.signal.aborted) close();
    },
  };
}
