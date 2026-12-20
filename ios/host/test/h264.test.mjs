import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RtpPacket } from 'werift';
import { captureSize, timedSample, packetizeH264, nalUnits } from '../src/h264.mjs';

const hex = (s) => Buffer.from(s.replace(/\s+/g, ''), 'hex');
// Expected SEI NALs written by hand from SkydiveFrames.timedSample: header,
// u32 seconds, u32 fraction, i64 elapsedUs, i64 Long.MIN_VALUE, with 03 inserted
// after every 00 00 that precedes a byte <= 3, then the 0x80 trailing bits.
const SEI_3950123456789_0 = hex(`00000001 06 0528768bb58b6d65473fa68d5354494d4503
  eb7219c0 c9fbe76d 000003 000003 000003 0000 80 000003 000003 000003 00 80`);
const SEI_2000_0 = hex(`00000001 06 0528768bb58b6d65473fa68d5354494d4503
  000003 0002 000003 0000 03 0000 03 0000 03 0000 03 0000 80 000003 000003 000003 00 80`);
const SEI_3950123456789_1234567 = hex(`00000001 06 0528768bb58b6d65473fa68d5354494d4503
  eb7219c0 c9fbe76d 000003 000003 0012d687 80 000003 000003 000003 00 80`);

test('timedSample matches ProtocolTest.timing', () => {
  const prefix = Buffer.from([0, 0, 0, 1, 103, 12, 0, 0, 1, 104, 4]);
  const slice = Buffer.from([0, 0, 0, 1, 101, 99, 11]);
  const input = Buffer.concat([prefix, slice]);
  const copy = Buffer.from(input);
  const out = timedSample(input, 3_950_123_456_789, 0n);
  assert.deepEqual(out.subarray(0, prefix.length + 7), Buffer.concat([prefix, Buffer.from([0, 0, 0, 1, 6, 5, 40])]));
  assert.deepEqual(out.subarray(out.length - slice.length), slice);
  assert.deepEqual(out, Buffer.concat([prefix, SEI_3950123456789_0, slice]));
  assert.deepEqual(input, copy);
  const sec = out.readUInt32BE(prefix.length + 5 + 18);
  const frac = out.readUInt32BE(prefix.length + 5 + 22);
  assert.equal(sec, 3950123456);
  assert.equal(Number((BigInt(frac) * 1000n) >> 32n), 789);
});

test('timedSample escapes zero runs and inserts at a 3-byte start code', () => {
  const slice = Buffer.from([0, 0, 1, 101, 21, 7]);
  assert.deepEqual(timedSample(slice, 2000, 0), Buffer.concat([SEI_2000_0, slice]));
  assert.deepEqual(timedSample(slice, 3_950_123_456_789, 1_234_567n),
    Buffer.concat([SEI_3950123456789_1234567, slice]));
});

test('timedSample goes before the first slice after SPS/PPS/SEI and keeps later slices', () => {
  const head = hex('00000001 6742c01e 00000001 68ce3c80 00000001 0605ff 80');
  const body = hex('00000001 65888400 00000001 65008421');
  const out = timedSample(Buffer.concat([head, body]), 2000, 0);
  assert.deepEqual(out, Buffer.concat([head, SEI_2000_0, body]));
  const p = hex('00000001 41 9a 00000001 01 22');
  assert.deepEqual(timedSample(p, 2000, 0), Buffer.concat([SEI_2000_0, p]));
});

test('timedSample throws without a coded slice', () => {
  assert.throws(() => timedSample(hex('00000001 6742c01e 00000001 68ce3c80'), 1, 0), /Missing H.264 slice/);
  assert.throws(() => timedSample(Buffer.alloc(0), 1, 0), /Missing H.264 slice/);
});

test('captureSize keeps 540 on the short edge with even dims', () => {
  assert.deepEqual(captureSize(402, 874), { width: 540, height: 1174 });
  assert.deepEqual(captureSize(874, 402), { width: 1174, height: 540 });
  assert.deepEqual(captureSize(1206, 2622), { width: 540, height: 1174 });
  assert.deepEqual(captureSize(1080, 1080), { width: 540, height: 540 });
  for (const [w, h] of [[390, 844], [1179, 2556], [720, 1600]]) {
    const s = captureSize(w, h);
    assert.equal(s.width % 2, 0);
    assert.equal(s.height % 2, 0);
  }
});

const opts = { payloadType: 102, ssrc: 0xdeadbeef, sequence: 65534, timestamp: 0x12345678 };

test('small NALs go out as single NAL packets; AUD skipped; marker on last', () => {
  const au = hex('00000001 0910 00000001 6742c01e 00000001 68ce3c80 00000001 65888401');
  const { packets, sequence } = packetizeH264(au, opts);
  assert.equal(packets.length, 3);
  assert.equal(sequence, 1);
  const parsed = packets.map((p) => RtpPacket.deSerialize(p));
  assert.deepEqual(parsed.map((p) => p.header.sequenceNumber), [65534, 65535, 0]);
  assert.deepEqual(parsed.map((p) => p.header.marker), [false, false, true]);
  for (const p of parsed) {
    assert.equal(p.header.payloadType, 102);
    assert.equal(p.header.ssrc, 0xdeadbeef);
    assert.equal(p.header.timestamp, 0x12345678);
  }
  assert.deepEqual(parsed.map((p) => p.payload), [hex('6742c01e'), hex('68ce3c80'), hex('65888401')]);
  assert.deepEqual(packets[2].subarray(0, 2), Buffer.from([0x80, 0x80 | 102]));
});

test('a 5000-byte NAL becomes FU-A fragments that reassemble exactly', () => {
  const nal = Buffer.alloc(5000);
  nal[0] = 0x65;
  for (let i = 1; i < nal.length; i++) nal[i] = (i * 7 + 1) & 0xff || 1;
  const au = Buffer.concat([hex('00000001 6742c01e'), Buffer.from([0, 0, 0, 1]), nal]);
  const { packets, sequence } = packetizeH264(au, { ...opts, sequence: 10, mtu: 1200 });
  assert.ok(packets.every((p) => p.length <= 1200));
  const parsed = packets.map((p) => RtpPacket.deSerialize(p));
  assert.deepEqual(parsed[0].payload, hex('6742c01e'));
  const fus = parsed.slice(1);
  assert.equal(fus.length, Math.ceil(4999 / (1200 - 12 - 2)));
  assert.equal(sequence, 10 + packets.length);
  fus.forEach((p, i) => {
    const [indicator, header] = p.payload;
    assert.equal(indicator, (0x65 & 0xe0) | 28);
    assert.equal(header & 31, 5);
    assert.equal(!!(header & 0x80), i === 0, 'S bit');
    assert.equal(!!(header & 0x40), i === fus.length - 1, 'E bit');
    assert.equal(header & 0x20, 0);
  });
  assert.deepEqual(parsed.map((p) => p.header.marker), parsed.map((_, i) => i === parsed.length - 1));
  const rebuilt = Buffer.concat([
    Buffer.from([(fus[0].payload[0] & 0xe0) | (fus[0].payload[1] & 31)]),
    ...fus.map((p) => p.payload.subarray(2)),
  ]);
  assert.deepEqual(rebuilt, nal);
});

test('nalUnits handles 3- and 4-byte start codes and trailing zeros', () => {
  assert.deepEqual(nalUnits(hex('00000001 6742 0000 000001 68ce 00000001 6588 0000')),
    [hex('6742'), hex('68ce'), hex('6588')]);
});
