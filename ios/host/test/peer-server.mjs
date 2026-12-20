// A stand-in for /realtime/sd for tests: a werift peer in the same process
// that answers the host's offer, reads the STIME capture time out of the H.264
// it receives, and plays the server side of one typed Skydive session (event
// shapes as in tests/skydive-session.test.mjs and LoopbackTest.kt).
import {randomUUID} from 'node:crypto';
import {RTCPeerConnection} from 'werift';
import {peerConfig} from '../src/peer.mjs';

const STIME = Buffer.from('28768bb58b6d65473fa68d5354494d4503', 'hex').subarray(1); // UUID after the size byte

// Strip emulation prevention bytes (00 00 03 -> 00 00).
function unescape(nal) {
  const out = [];
  for (let i = 0, zeros = 0; i < nal.length; i++) {
    if (zeros === 2 && nal[i] === 3) { zeros = 0; continue; }
    out.push(nal[i]);
    zeros = nal[i] === 0 ? zeros + 1 : 0;
  }
  return Buffer.from(out);
}

// NTP ms of an SEI NAL written by timedSample, or undefined.
export function stimeMs(nal) {
  if ((nal[0] & 31) !== 6) return;
  const body = unescape(nal.subarray(1));
  if (body[0] !== 5 || !body.subarray(2, 18).equals(STIME)) return;
  const seconds = BigInt(body.readUInt32BE(18)), fraction = BigInt(body.readUInt32BE(22));
  return Number(seconds * 1000n + (fraction * 1000n >> 32n));
}

// RTP H.264 (single NAL + FU-A, RFC 6184) -> NAL units of each access unit.
function depacketizer(onAccessUnit) {
  let nals = [], fu;
  return packet => {
    const p = packet.payload, type = p[0] & 31;
    if (type >= 1 && type <= 23) nals.push(p);
    else if (type === 28) {
      if (p[1] & 0x80) fu = [Buffer.from([(p[0] & 0xe0) | (p[1] & 31)])];
      if (fu) fu.push(p.subarray(2));
      if (fu && (p[1] & 0x40)) { nals.push(Buffer.concat(fu)); fu = undefined; }
    }
    if (packet.header.marker) { onAccessUnit(nals); nals = []; }
  };
}

/** The fake server. Inject `server.exchange` as signal.exchange. */
export function fakeServer({log = () => {}} = {}) {
  const id = 'loopback-' + randomUUID();
  const pc = new RTCPeerConnection(peerConfig);
  const channel = pc.createDataChannel('', {negotiated:true, id:0});
  const received = [], waiters = [];
  const frames = {count:0, latest:undefined, keyframes:0};
  let offers = 0;
  const open = new Promise(resolve => channel.stateChanged.subscribe(s => { if (s === 'open') resolve(); }));
  channel.onMessage.subscribe(text => {
    const event = JSON.parse(text);
    log('server <- ' + event.type);
    received.push(event);
    for (const w of waiters.splice(0)) w();
  });
  pc.onTrack.subscribe(track => {
    if (track.kind !== 'video') return;
    track.onReceiveRtp.subscribe(depacketizer(nals => {
      const ms = nals.map(stimeMs).find(Number.isSafeInteger);
      if (nals.some(n => (n[0] & 31) === 5)) frames.keyframes++;
      if (ms === undefined) return;
      frames.count++;
      frames.latest = ms;
      for (const w of waiters.splice(0)) w();
    }));
  });
  // Resolve when predicate() holds, re-checked on every message and frame.
  async function until(predicate, ms = 15000, what = 'event') {
    const deadline = Date.now() + ms;
    for (let value; !(value = predicate());) {
      const left = deadline - Date.now();
      if (left <= 0) throw Error('Timed out waiting for ' + what);
      await new Promise(resolve => {
        const t = setTimeout(resolve, Math.min(left, 250));
        waiters.push(() => { clearTimeout(t); resolve(); });
      });
    }
    return predicate();
  }
  const next = (type, after = 0) => until(() => received.slice(after).find(e => e.type === type), 15000, type);
  const send = event => { log('server -> ' + event.type); channel.send(JSON.stringify(event)); };

  return {
    id, pc, channel, received, frames, open, until, next, send,
    get offers() { return offers; },
    async exchange(sdp) {
      offers++;
      await pc.setRemoteDescription({type:'offer', sdp});
      await pc.setLocalDescription(await pc.createAnswer());
      if (pc.iceGatheringState !== 'complete') await pc.iceGatheringStateChange.watch(s => s === 'complete', 5000);
      return {id, sdp:pc.localDescription.sdp};
    },
    // session.created -> the typed instruction -> its inference receipt.
    async accept() {
      await open;
      send({type:'session.created', session:{id}});
      const text = await next('input.text.append');
      send({type:'input.accepted', delivery:'inference_transport',
        client_event_id:text.event_id, submission_id:text.submission_id});
      return text;
    },
    // One batch on the newest received picture; resolves with its results.
    async commands(batch_seq, commands) {
      const before = frames.count;
      const stamp = await until(() => frames.count > before && frames.latest, 15000, 'a fresh frame');
      const mark = received.length;
      send({type:'computer.commands', batch_seq, updates:commands.map(([command_id, command]) =>
        ({op:'ready', command_id, input_video_capture_ntp_ms:stamp, command}))});
      const results = await until(() => {
        const all = received.slice(mark).filter(e => e.type === 'computer.command.results').flatMap(e => e.results);
        return all.length >= commands.length && all;
      }, 15000, 'command results');
      return {stamp, results};
    },
    close: () => pc.close(),
  };
}

export const move = (x, y) => ({type:'computer.move', x:{absolute:x}, y:{absolute:y}});
export const click = {type:'computer.click', button:'left'};
export const hangup = {type:'computer.hangup'};
