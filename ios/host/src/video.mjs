// Screen video for the iPhone host: WDA's MJPEG stream -> ffmpeg H.264
// baseline (Annex-B on stdout) -> access units carrying the STIME SEI that
// SkydiveVideo.kt writes on Android.
import { spawn } from 'node:child_process';
import { timedSample } from './h264.mjs';

const NTP_UNIX_OFFSET_MS = 2_208_988_800_000;
// An access unit is emitted when the first bytes of the next one arrive, never
// on a pause: a pause in ffmpeg's output can fall inside a NAL or a start code.
// WDA's MJPEG server sends a JPEG every frame interval even on a still screen
// (FBMjpegServer has no change check) and the fps filter writes a burst of
// repeats when each one arrives, so a unit waits about one JPEG interval at
// most, and only when it is the last repeat of its burst.
const ENCODERS = {
  h264_videotoolbox: ['-c:v', 'h264_videotoolbox', '-profile:v', 'baseline', '-realtime', '1'],
  libx264: ['-c:v', 'libx264', '-preset', 'ultrafast', '-tune', 'zerolatency', '-profile:v', 'baseline'],
};

export function ffmpegArgs({ mjpegUrl, mac = false, width, height, fps, encoder }) {
  return [
    '-hide_banner', '-loglevel', 'error', '-nostdin',
    ...(mac ? [
      '-f', 'avfoundation', '-framerate', String(fps), '-capture_cursor', '0',
      '-pixel_format', 'uyvy422', '-i', 'Capture screen 0:none',
    ] : [
      '-fflags', 'nobuffer', '-probesize', '32', '-analyzeduration', '0',
      // WDA sends JPEGs as the screen changes (about 10 fps); stamp them as they
      // arrive so the fps filter repeats pictures to a steady rate.
      '-use_wallclock_as_timestamps', '1',
      '-f', 'mjpeg', '-i', mjpegUrl,
    ]),
    '-vf', `scale=${width}:${height},fps=${fps}`, '-pix_fmt', 'yuv420p',
    ...ENCODERS[encoder],
    // SkydiveVideo caps the sender at 1.5 Mbps. A short GOP stands in for
    // on-demand keyframes, which ffmpeg cannot produce.
    '-b:v', '1.5M', '-maxrate', '1.5M', '-bufsize', '1.5M', '-g', String(fps), '-bf', '0',
    '-bsf:v', 'h264_mp4toannexb', '-flush_packets', '1', '-f', 'h264', 'pipe:1',
  ];
}

/** Incremental Annex-B -> access unit splitter (H.264 7.4.1.2.3): a new unit
 * starts at AUD/SPS/PPS/SEI/prefix NALs or at a slice with first_mb_in_slice 0,
 * once the current unit already holds a slice. A unit is emitted only at such
 * a boundary, as soon as the next NAL's header bytes arrive. A NAL is never
 * cut on a pause: Annex-B marks its end only by the next start code. */
export class AccessUnitSplitter {
  constructor(onUnit) {
    this.onUnit = onUnit;
    this.buf = Buffer.alloc(0);
    this.nals = [];
    this.hasSlice = false;
  }

  push(chunk) {
    this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk;
    let start = this.buf.indexOf(START);
    if (start < 0) return;
    for (;;) {
      const next = this.buf.indexOf(START, start + 3);
      if (next < 0) break;
      this.nal(this.buf.subarray(start + 3, next));
      start = next;
    }
    this.buf = this.buf.subarray(start);
    // The open NAL is incomplete, but its header already says whether the
    // unit before it is done.
    if (this.hasSlice && startsUnit(this.buf.subarray(3))) this.emit();
  }

  /** End of stream: the open NAL is complete; emit what is left. */
  flush() {
    if (this.buf.length > 3 && this.buf.indexOf(START) === 0) {
      this.nal(this.buf.subarray(3));
      this.buf = Buffer.alloc(0);
    }
    if (this.hasSlice) this.emit();
  }

  nal(raw) {
    let end = raw.length;
    while (end > 0 && raw[end - 1] === 0) end--; // trailing_zero_8bits / next 4-byte start code
    if (end === 0) return;
    const nal = raw.subarray(0, end);
    const type = nal[0] & 31;
    if (startsUnit(nal) && this.hasSlice) this.emit();
    this.nals.push(Buffer.from(nal));
    if (type >= 1 && type <= 5) this.hasSlice = true;
  }

  emit() {
    let nals = this.nals;
    this.nals = [];
    this.hasSlice = false;
    const types = nals.map((n) => n[0] & 31);
    types.forEach((t, i) => { if (t === 7) this.sps = nals[i]; if (t === 8) this.pps = nals[i]; });
    const keyframe = types.includes(5);
    // Every IDR must decode on its own: put the latest SPS/PPS in front when ffmpeg left them out.
    if (keyframe && this.sps && this.pps && !(types.includes(7) && types.includes(8))) {
      const at = types[0] === 9 ? 1 : 0;
      const rest = nals.slice(at).filter((n) => (n[0] & 31) !== 7 && (n[0] & 31) !== 8);
      nals = [...nals.slice(0, at), this.sps, this.pps, ...rest];
    }
    const parts = [];
    for (const n of nals) parts.push(START4, n);
    this.onUnit(Buffer.concat(parts), keyframe);
  }
}
const START = Buffer.from([0, 0, 1]);
const START4 = Buffer.from([0, 0, 0, 1]);

// Does this NAL (header first; may be partial) begin a new access unit?
// A slice needs its second byte to read first_mb_in_slice == 0.
function startsUnit(nal) {
  if (!nal.length) return false;
  const type = nal[0] & 31;
  return type === 9 || type === 7 || type === 8 || type === 6 || (type >= 14 && type <= 18) ||
    (type >= 1 && type <= 5 && nal.length > 1 && (nal[1] & 0x80) !== 0);
}

/** Start encoding the WDA MJPEG stream at exactly width x height. Each access
 * unit reaches onAccessUnit with the STIME SEI stamped at the NTP ms it completed;
 * that ms is the frame id the Skydive server echoes back. */
export function startVideo({ mjpegUrl, mac = false, width, height, fps = 30, ffmpeg = 'ffmpeg', onAccessUnit, onError }) {
  const startNs = process.hrtime.bigint();
  const ntpBase = Date.now() + NTP_UNIX_OFFSET_MS;
  const encoders = Object.keys(ENCODERS);
  let lastNtp = 0;
  let child = null;
  let stopped = false;
  let units = 0;

  const deliver = (annexB, keyframe) => {
    if (stopped) return;
    units++;
    let elapsedUs = (process.hrtime.bigint() - startNs) / 1000n;
    let ntpMs = ntpBase + Number(elapsedUs / 1000n);
    // Frame ids must stay unique even when repeated pictures finish in the same ms.
    if (ntpMs <= lastNtp) { ntpMs = lastNtp + 1; elapsedUs = BigInt(ntpMs - ntpBase) * 1000n; }
    lastNtp = ntpMs;
    onAccessUnit({ data: timedSample(annexB, ntpMs, elapsedUs), ntpMs, keyframe, width, height });
  };

  const run = (index) => {
    const encoder = encoders[index];
    const splitter = new AccessUnitSplitter(deliver);
    const proc = spawn(ffmpeg, ffmpegArgs({ mjpegUrl, mac, width, height, fps, encoder }),
      { stdio: ['ignore', 'pipe', 'pipe'] });
    child = proc;
    let stderr = '';
    proc.stderr.on('data', (d) => { stderr = (stderr + d).slice(-2000); });
    proc.stdout.on('data', (chunk) => {
      if (!stopped) splitter.push(chunk);
    });
    proc.on('error', (err) => { if (!stopped) onError?.(err); });
    proc.on('close', (code, signal) => {
      if (child === proc) child = null;
      if (stopped) return;
      splitter.flush();  // end of stream: the open NAL is complete
      // VideoToolbox can be unavailable (e.g. no GPU session); fall back to libx264
      // only when the encoder never produced a picture.
      if (units === 0 && index + 1 < encoders.length) return run(index + 1);
      onError?.(new Error(`ffmpeg (${encoder}) exited ${code ?? signal}: ${stderr.trim().split('\n').pop() ?? ''}`));
    });
  };
  run(0);

  const reap = () => child?.kill('SIGKILL');
  process.once('exit', reap);

  return {
    /** ffmpeg cannot insert an IDR on demand; the GOP of `fps` frames gives one
     * keyframe per second instead. Returns false so the caller knows. */
    requestKeyFrame() { return false; },
    async stop() {
      stopped = true;
      const proc = child;
      // Keep the exit reaper until ffmpeg has really exited: a forced
      // process.exit() during this stop must still kill it.
      if (!proc || proc.exitCode !== null || proc.signalCode !== null) {
        process.removeListener('exit', reap);
        return;
      }
      await new Promise((resolve) => {
        const force = setTimeout(() => proc.kill('SIGKILL'), 1000);
        proc.once('close', () => { clearTimeout(force); process.removeListener('exit', reap); resolve(); });
        proc.kill('SIGTERM');
      });
    },
  };
}
