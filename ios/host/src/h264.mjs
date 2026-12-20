// H.264 helpers for the iPhone host: the STIME SEI the Skydive peer reads,
// the capture geometry, and RFC 6184 RTP packetization.
import { RtpHeader, RtpPacket } from 'werift';

// Same bytes as SkydiveFrames.header in SkydiveVideo.kt: SEI payload type 5
// (user_data_unregistered), payload size 40, then the 16-byte STIME v3 UUID.
const STIME_HEADER = Buffer.from('0528768bb58b6d65473fa68d5354494d4503', 'hex');
const RTP_HEADER_SIZE = 12;

/** Keep the same pixel budget in both orientations and even H.264 dimensions
 * (SkydiveVideo.captureSize: 540 on the short edge, integer math). */
export function captureSize(width, height) {
  const longEdge = Math.trunc(270 * Math.max(width, height) / Math.min(width, height)) * 2;
  return width > height ? { width: longEdge, height: 540 } : { width: 540, height: longEdge };
}

/** Port of SkydiveFrames.timedSample: insert an STIME v3 SEI NAL before the
 * first coded slice (NAL type 1..5). The peer echoes `ntpMs` back to name the
 * picture it acted on. Throws when the access unit has no slice. */
export function timedSample(annexB, ntpMs, elapsedUs) {
  let cut = -1;
  for (let i = 0; i < annexB.length - 3; i++) {
    if (annexB[i] === 0 && annexB[i + 1] === 0 && annexB[i + 2] === 1) {
      const type = annexB[i + 3] & 31;
      if (type >= 1 && type <= 5) { cut = i; break; }
    }
  }
  if (cut < 0) throw new Error('Missing H.264 slice');
  const at = cut > 0 && annexB[cut - 1] === 0 ? cut - 1 : cut;
  const ms = BigInt(ntpMs);
  const payload = Buffer.alloc(42);
  STIME_HEADER.copy(payload, 0);
  payload.writeUInt32BE(Number(BigInt.asUintN(32, ms / 1000n)), 18);
  payload.writeUInt32BE(Number(BigInt.asUintN(32, (((ms % 1000n) << 32n) + 999n) / 1000n)), 22);
  payload.writeBigInt64BE(BigInt.asIntN(64, BigInt(elapsedUs)), 26);
  payload.writeBigInt64BE(-(1n << 63n), 34); // Long.MIN_VALUE
  const sei = [0, 0, 0, 1, 6];
  let zeros = 0;
  for (const b of payload) {
    if (zeros === 2 && b <= 3) { sei.push(3); zeros = 0; }
    sei.push(b);
    zeros = b === 0 ? zeros + 1 : 0;
  }
  sei.push(0x80);
  return Buffer.concat([annexB.subarray(0, at), Buffer.from(sei), annexB.subarray(at)]);
}

/** Split an Annex-B buffer into NAL units (start codes and trailing zero bytes removed). */
export function nalUnits(annexB) {
  const nals = [];
  let start = -1;
  let i = annexB.indexOf(START, 0);
  while (i >= 0) {
    if (start >= 0) nals.push(trimZeros(annexB.subarray(start, i)));
    start = i + 3;
    i = annexB.indexOf(START, start);
  }
  if (start >= 0) nals.push(trimZeros(annexB.subarray(start)));
  return nals.filter((n) => n.length > 0);
}
const START = Buffer.from([0, 0, 1]);
function trimZeros(nal) {
  let end = nal.length;
  while (end > 0 && nal[end - 1] === 0) end--;
  return nal.subarray(0, end);
}

/** RFC 6184 packetization of one access unit: a NAL that fits in `mtu` bytes
 * (RTP header included) goes out as a single NAL unit packet, a larger one as
 * FU-A fragments. Access unit delimiters (type 9) are dropped. The marker bit
 * is set on the last packet of the access unit. Returns the next sequence number. */
export function packetizeH264(accessUnit, { payloadType, ssrc, sequence, timestamp, mtu = 1200 }) {
  const maxPayload = mtu - RTP_HEADER_SIZE;
  if (maxPayload < 3) throw new Error(`mtu ${mtu} too small`);
  const payloads = [];
  for (const nal of nalUnits(accessUnit)) {
    if ((nal[0] & 31) === 9) continue;
    if (nal.length <= maxPayload) { payloads.push(nal); continue; }
    const indicator = (nal[0] & 0xe0) | 28;
    const type = nal[0] & 31;
    const step = maxPayload - 2;
    for (let off = 1; off < nal.length; off += step) {
      const end = Math.min(off + step, nal.length);
      const fuHeader = (off === 1 ? 0x80 : 0) | (end === nal.length ? 0x40 : 0) | type;
      payloads.push(Buffer.concat([Buffer.from([indicator, fuHeader]), nal.subarray(off, end)]));
    }
  }
  let seq = sequence & 0xffff;
  const packets = payloads.map((payload, i) => {
    const header = new RtpHeader({
      payloadType, ssrc: ssrc >>> 0, sequenceNumber: seq, timestamp: timestamp >>> 0,
      marker: i === payloads.length - 1,
    });
    seq = (seq + 1) & 0xffff;
    return new RtpPacket(header, payload).serialize();
  });
  return { packets, sequence: seq };
}
