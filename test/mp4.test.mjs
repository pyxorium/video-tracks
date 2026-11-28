import test from 'node:test';
import assert from 'node:assert/strict';
import { boxes, readSegment } from '../scripts/lib/mp4.mjs';
import { parseCatalog } from '../scripts/make-media.mjs';

function box(type, ...parts) {
  const body = Buffer.concat(parts.map((p) => Buffer.from(p)));
  const head = Buffer.alloc(8);
  head.writeUInt32BE(8 + body.length, 0);
  head.write(type, 4, 'latin1');
  return Buffer.concat([head, body]);
}
const u32 = (...xs) => {
  const b = Buffer.alloc(4 * xs.length);
  xs.forEach((x, i) => b.writeUInt32BE(x, i * 4));
  return b;
};
const u64 = (x) => {
  const b = Buffer.alloc(8);
  b.writeBigUInt64BE(BigInt(x));
  return b;
};

/** One MUXL-style fragment: one sample, its duration in trun. */
function fragment(trackId, decodeTime, duration) {
  const tfhd = box('tfhd', u32(0), u32(trackId));
  const tfdt = box('tfdt', Buffer.from([1, 0, 0, 0]), u64(decodeTime));
  const trun = box('trun', u32(0x000301), u32(1), u32(0), u32(duration, 4)); // data offset, duration, size
  const moof = box('moof', box('mfhd', u32(0), u32(1)), box('traf', tfhd, tfdt, trun));
  return Buffer.concat([moof, box('mdat', Buffer.from([1, 2, 3, 4]))]);
}

test('a segment\'s timing comes from its first tfdt and the sum of its samples', () => {
  const seg = Buffer.concat([
    box('uuid', Buffer.alloc(16)),
    fragment(2, 48000, 1024),
    fragment(2, 49024, 1024),
    fragment(2, 50048, 960),
  ]);
  assert.deepEqual(readSegment(new Uint8Array(seg)), { trackId: 2, firstDecodeTime: 48000, duration: 3008, samples: 3 });
});

test('a segment mixing tracks is refused', () => {
  const seg = Buffer.concat([fragment(1, 0, 512), fragment(2, 512, 512)]);
  assert.throws(() => readSegment(new Uint8Array(seg)), /one track/);
});

test('boxes refuses a box running past the end', () => {
  const bad = Buffer.from(box('free', Buffer.alloc(4)));
  bad.writeUInt32BE(64, 0);
  assert.throws(() => [...boxes(new Uint8Array(bad))]);
});

test('muxl catalog lines are read', () => {
  const text = 'video "video1": avc1.64001f 1280x720 (track 1, 56 desc bytes)\naudio "audio2": mp4a.40.2 48000Hz 2ch (track 2, 39 desc bytes)\n';
  assert.deepEqual(parseCatalog(text), [
    { kind: 'video', codec: 'avc1.64001f', detail: '1280x720', trackId: 1 },
    { kind: 'audio', codec: 'mp4a.40.2', detail: '48000Hz 2ch', trackId: 2 },
  ]);
  assert.deepEqual(parseCatalog('audio "audio2": mp4a.40.2 48000Hz 2ch (track 2, 39 desc bytes)\n').map((t) => t.kind), ['audio']);
});
