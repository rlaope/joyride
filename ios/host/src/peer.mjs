// Mac end of a Skydive task on iPhone or the local desktop. The same steps as
// SkydivePeer.kt (WebRTC, signaling, start, answer, capture after `ready`) and
// the embedded kernel host kernel/runtime/skydive/peer.mjs, with werift in
// place of libwebrtc and WebDriverAgent in place of accessibility. The kernel
// modules are imported unmodified; only frame metadata, data channel text and
// device RPCs cross this boundary.
import {randomUUID} from 'node:crypto';
import {MediaStreamTrack, RTCPeerConnection, RTCRtpCodecParameters} from 'werift';
import {openSkydive} from '../../../kernel/runtime/skydive/android.mjs';
import {channelOptions, typedSession} from '../../../kernel/runtime/skydive/session.mjs';
import timing from '../../../kernel/runtime/skydive/timing.json' with {type:'json'};
import {createDispatch} from './device.mjs';
import {captureSize, packetizeH264} from './h264.mjs';
import {SignalingError, exchange} from './signal.mjs';
import {startVideo} from './video.mjs';

// Only H.264 constrained baseline and Opus. No STUN: SkydivePeer uses
// RTCConfiguration(emptyList()), and werift would otherwise add Google's.
export const codecs = {
  audio: [new RTCRtpCodecParameters({mimeType:'audio/opus', clockRate:48000, channels:2})],
  video: [new RTCRtpCodecParameters({mimeType:'video/H264', clockRate:90000,
    parameters:'level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e01f',
    rtcpFeedback:[{type:'nack'}, {type:'nack', parameter:'pli'}, {type:'goog-remb'}]})],
};
export const peerConfig = {iceServers:[], iceUseDefaultStunServer:false, bundlePolicy:'max-bundle', codecs};

const MAX_MESSAGE = 65536;  // SkydivePeer listener.onMessage
const FPS = 30;
const INK = false;          // no overlay surface on iOS: skydive_ink answers false
const OPEN_GRACE_MS = 3000; // teardown waits at most this long for an in-flight WDA open
const WINDOW_POLL_MS = 1000; // how often the WDA window size is read to see a rotation

/**
 * Run one session to its end. Resolves after teardown (WDA session closed,
 * ffmpeg reaped, peer closed) with {ok, reason, accessDenied, timedOut, detail?}.
 * reason is null on a normal finish, otherwise a fixed local string; detail is
 * the kernel's category-only error message.
 *   device  WdaDevice or MacDevice (not yet opened)
 *   video   {mac, mjpegUrl, ffmpeg, start} (start defaults to startVideo)
 *   signal  {exchange} (defaults to POST /realtime/sd)
 *   abort   AbortSignal: Ctrl-C
 */
export function runSession({task, device, video = {}, signal = {exchange}, credentials, log = console.error, abort}) {
  if (typeof task !== 'string' || !task.trim()) throw Error('A typed task is required');
  let closed = false, live = false, keyed = false, stage = video.mac ? 'Mac display' : 'WDA';
  let pc, channel, track, capture, stream, session, picture, size, inputWindow = 1, sequence = 0, settle;
  let shownWindow, generation = 0, poll, firstFrame;
  let reads = Promise.resolve();
  const ended = new Promise(resolve => { settle = resolve; });
  // Aborted at teardown: cancels an in-flight /realtime/sd and tells a WDA
  // open that finishes late to stop after recording its session id.
  const stopping = new AbortController();
  const dispatch = createDispatch(device, {picture:() => picture, inputWindow:() => inputWindow});
  const handshake = setTimeout(() => end('Connection timed out'), timing.transport.skydiveHandshakeMs);
  const limit = setTimeout(() => end('Max session length hit', {timedOut:true}), timing.transport.skydiveCallMs);

  // SkydiveForeground.end() + SkydivePeer.close(): once, release everything.
  function end(reason = null, {accessDenied = false, timedOut = false, detail} = {}) {
    if (closed) return;
    closed = true;
    live = false;
    void teardown({ok:reason === null, reason, accessDenied, timedOut, ...(detail && {detail})});
  }
  async function teardown(outcome) {
    clearTimeout(handshake);
    clearTimeout(limit);
    clearTimeout(poll);
    clearTimeout(firstFrame);
    abort?.removeEventListener('abort', stopped);
    stopping.abort();
    // Android discards the JS heap; here the kernel's own timers must stop.
    try { session?.stop(); } catch {}
    await stream?.stop().catch(() => {});
    // Flush the last result and session.close: a data channel close drains
    // what was sent before it, a peer close does not.
    if (channel?.readyState === 'open') {
      const drained = channel.stateChanged.watch(s => s === 'closed', 1000).catch(() => {});
      channel.close();
      await drained;
    }
    await pc?.close().catch(() => {});
    await capture?.stop().catch(() => {});
    // A WDA request can still be in flight (session creation, home, settings).
    // Cancel it (POST /session is let finish so its id is known), give opening
    // a bounded moment to settle, then close; a hung WDA must not hold
    // teardown: a session still being created is closed in the background.
    device.abort?.();
    let grace;
    await Promise.race([opening.catch(() => {}), new Promise(r => { grace = setTimeout(r, OPEN_GRACE_MS); })]);
    clearTimeout(grace);
    await device.close().catch(() => {});
    settle(outcome);
  }

  // peer.mjs finish() -> SkydiveCalls.Outcome -> SkydivePeer.finish().
  function finish(error) {
    if (error?.code === 'SKYDIVE_ACCESS') end('Skydive access denied', {accessDenied:true, detail:error.message});
    else if (error) end('Session declined or interrupted', {detail:error.message});
    else end();
  }
  // peer.mjs call(): the host answers the stream RPCs, the device the rest.
  function call(_, {method, params}) {
    if (method === 'skydive_frame') return Promise.resolve(picture);
    // ffmpeg cannot force an IDR (-g gives one per second); Android answers true too.
    if (method === 'skydive_key_frame' || method === 'skydive_stop') return Promise.resolve(true);
    if (method === 'skydive_open') return Promise.resolve({
      app:'phone', stream_id:randomUUID(), cursor:true, foreground:true, live_voice:false, ink:INK,
    });
    return closed ? Promise.resolve(false) : dispatch(method, params);
  }
  // SkydivePeer.send(): a failed send ends the session.
  function send(text) {
    if (closed) return;
    try {
      if (channel?.readyState !== 'open') throw Error();
      channel.send(text);
    } catch { end('Connection lost'); }
  }
  // peer.mjs start(config) with {id, task, ink:false}.
  async function start(id) {
    stream = await openSkydive('phone', call, undefined, {sessionId:randomUUID()}, finish);
    session = typedSession({
      voice:false, instruction:task,
      send:event => send(JSON.stringify(event)), ready:activate, close:finish,
      redirect:stream.redirect, linkChanged:() => stream.redirect({forgetPictures:true}),
      commands:stream.receive, onLabel:stream.announce,
    });
    session.answer({session:{id}, transport:{type:'webrtc', sdp:'native'}});
  }
  // SkydivePeer.activate(): pictures reach the peer only after the kernel's ready.
  function activate() {
    if (closed) return;
    live = true;
    clearTimeout(handshake);
    log('Connected');
  }
  // SkydiveVideo callback -> owner.frame() -> calls.post("frame") (peer.mjs type 'frame').
  function frame({data, ntpMs, keyframe, width, height}) {
    // The far decoder needs SPS/PPS + IDR first; ffmpeg emits one each second.
    if (closed || !live || (!keyed && !keyframe)) return;
    keyed = true;
    // A new picture geometry is a new input window, like Android rotation;
    // rotate() has already opened one when it saw the window turn.
    if (size && (size.width !== width || size.height !== height) && shownWindow === inputWindow) inputWindow++;
    const resized = shownWindow !== undefined && shownWindow !== inputWindow;
    shownWindow = inputWindow;
    size = {width, height};
    const meta = {input_window:inputWindow, frame_id:ntpMs, input_video_capture_ntp_ms:ntpMs, width, height};
    // One kernel read at a time, in order, as the single SkydiveCalls queue runs them.
    reads = reads.then(async () => {
      if (closed) return;
      if (resized) stream.redirect({forgetPictures:true});
      picture = {...meta, mimeType:'video/avc', data:true};
      await stream.next({video:true});
    }).catch(finish);
    // The sender rewrites SSRC, payload type and timestamp base; keep 90 kHz steps.
    const out = packetizeH264(data, {payloadType:96, ssrc:0, sequence, timestamp:ntpMs * 90});
    sequence = out.sequence;
    try { for (const packet of out.packets) track.writeRtp(packet); }
    catch { end('Video encoding failed'); }
  }

  // One ffmpeg per window geometry; units from a replaced one are dropped.
  function startCapture(want) {
    const gen = ++generation;
    keyed = false;
    clearTimeout(firstFrame);
    firstFrame = setTimeout(() => end('No video from ffmpeg', {
      detail:video.mac ? 'Check Screen Recording and AVFoundation' : 'Check the WDA MJPEG stream and ffmpeg on PATH',
    }), 10000);
    capture = (video.start ?? startVideo)({mac:video.mac, mjpegUrl:video.mjpegUrl ?? 'http://127.0.0.1:9100', ...want, fps:FPS,
      ffmpeg:video.ffmpeg, onAccessUnit:unit => { if (gen === generation) { clearTimeout(firstFrame); frame(unit); } },
      onError:() => { if (gen === generation) end('Video encoding failed'); }});
  }

  // SkydivePeer.resize(): when the app turns, scale points to the new window
  // at once, retire every command aimed at the old picture (new input window,
  // forgotten pictures) and re-encode at the new capture size.
  async function rotate(next) {
    inputWindow++;
    device.size = next;
    reads = reads.then(() => { if (!closed) stream?.redirect({forgetPictures:true}); }).catch(finish);
    const old = capture;
    generation++;
    // capture stays the old one until it is gone, so teardown still reaps it.
    await old?.stop().catch(() => {});
    if (closed) return;
    startCapture(captureSize(next.width, next.height));
  }
  // A cheap GET about once a second; the window size swaps when the app rotates.
  function watchWindow() {
    if (!device.windowSize) return;
    poll = setTimeout(async () => {
      if (closed) return;
      // A failed poll is only retried: commands surface a WDA that is gone.
      const next = await device.windowSize().catch(() => undefined);
      const now = device.size;
      if (!closed && next && now && (next.width !== now.width || next.height !== now.height)) await rotate(next);
      if (!closed) watchWindow();
    }, WINDOW_POLL_MS);
  }

  const opening = (async () => {
    // Already stopped: never ask WDA for a session that nobody would close.
    if (abort?.aborted) return;
    const points = await device.open({signal:stopping.signal});
    if (closed) return;
    // SkydiveForeground goes home before starting the peer.
    await device.home();
    const want = captureSize(points.width, points.height);
    // MJPEG frames near the capture width keep ffmpeg's scaling cheap.
    const scale = await device.request?.('GET', '/wda/screen').then(r => r?.value?.scale, () => undefined) || 3;
    // The fallback also swallows a cancelled read: stop here once ended.
    if (closed) return;
    await device.configureStream({fps:FPS, quality:50,
      scale:Math.min(100, Math.ceil(100 * want.width / (points.width * scale)))});
    return want;
  })();

  (async () => {
    const want = await opening;
    if (closed) return;
    stage = 'Video';
    // Encode from now on: the first access unit can take seconds. Nothing is
    // sent before `ready`.
    startCapture(want);
    watchWindow();
    stage = 'WebRTC';
    pc = new RTCPeerConnection(peerConfig);
    pc.connectionStateChange.subscribe(state => {
      if (state === 'failed' || state === 'disconnected' || state === 'closed') end('Connection lost');
    });
    // Typed session: a send-only audio placeholder, then send-only H.264.
    pc.addTransceiver('audio', {direction:'sendonly'});
    track = new MediaStreamTrack({kind:'video'});
    pc.addTransceiver(track, {direction:'sendonly'});
    channel = pc.createDataChannel('', {...channelOptions});
    channel.stateChanged.subscribe(state => { if (state === 'closed') end('Channel closed'); });
    channel.onMessage.subscribe(data => {
      if (closed) return;
      if (typeof data !== 'string' || Buffer.byteLength(data) > MAX_MESSAGE) return end('Invalid message');
      // peer.mjs type 'event': session.receive(value).
      if (!session) return end('Invalid message');
      session.receive(data).catch(finish);
    });
    stage = 'Offer';
    await pc.setLocalDescription(await pc.createOffer());
    if (pc.iceGatheringState !== 'complete') await pc.iceGatheringStateChange.watch(s => s === 'complete', 5000);
    const sdp = pc.localDescription.sdp;
    if (!sdp.includes('H264/')) throw Error('No H.264 encoder');
    if (closed) return;
    stage = 'Sign-in or signaling';
    log('Connecting to Skydive');
    const answer = await signal.exchange(sdp, {credentials, ink:INK, signal:stopping.signal});
    if (closed) return;
    stage = 'Answer';
    await start(answer.id);
    if (closed) return;
    await pc.setRemoteDescription({type:'answer', sdp:answer.sdp});
  })().catch(error => {
    if (error instanceof SignalingError)
      end(`Skydive HTTP ${error.status} ${error.category}`.trim(), {accessDenied:error.accessDenied});
    else end(`${stage} failed`, {detail:error?.message});
  });

  const stopped = () => end('Stopped');
  if (abort?.aborted) stopped();
  else abort?.addEventListener('abort', stopped, {once:true});
  return ended;
}
