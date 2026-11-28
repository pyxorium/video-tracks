// Just enough MP4 reading for MUXL's output: top-level boxes, a track's
// handler and timescale (from init.mp4), and a canonical segment's timing
// (from its fragments' tfdt and trun boxes).

export function* boxes(buf, start = 0, end = buf.length) {
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let at = start;
  while (at + 8 <= end) {
    let size = view.getUint32(at);
    const type = String.fromCharCode(buf[at + 4], buf[at + 5], buf[at + 6], buf[at + 7]);
    let header = 8;
    if (size === 1) {
      size = Number(view.getBigUint64(at + 8));
      header = 16;
    } else if (size === 0) {
      size = end - at;
    }
    if (size < header || at + size > end) throw new Error(`bad box "${type}" at ${at}`);
    yield { type, start: at, size, body: at + header, end: at + size };
    at += size;
  }
}

function child(buf, box, type) {
  for (const b of boxes(buf, box.body, box.end)) if (b.type === type) return b;
  return null;
}

function path(buf, box, ...types) {
  let cur = box;
  for (const t of types) {
    cur = child(buf, cur, t);
    if (!cur) return null;
  }
  return cur;
}

/** From a single-track init.mp4: { trackId, handler: 'vide' | 'soun', timescale }. */
export function readInit(buf) {
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const moov = [...boxes(buf)].find((b) => b.type === 'moov');
  if (!moov) throw new Error('init has no moov');
  const trak = child(buf, moov, 'trak');
  if (!trak) throw new Error('init has no trak');
  const tkhd = child(buf, trak, 'tkhd');
  const tkVersion = buf[tkhd.body];
  const trackId = view.getUint32(tkhd.body + (tkVersion === 1 ? 20 : 12));
  const hdlr = path(buf, trak, 'mdia', 'hdlr');
  const handler = String.fromCharCode(...buf.subarray(hdlr.body + 8, hdlr.body + 12));
  const mdhd = path(buf, trak, 'mdia', 'mdhd');
  const mdVersion = buf[mdhd.body];
  const timescale = view.getUint32(mdhd.body + (mdVersion === 1 ? 20 : 12));
  return { trackId, handler, timescale };
}

/**
 * Timing of one canonical segment: { trackId, firstDecodeTime, duration, samples }
 * in the track's timescale. Every fragment is one moof + mdat; a sample's
 * duration comes from trun, else tfhd's default.
 */
export function readSegment(buf) {
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let trackId = null;
  let firstDecodeTime = null;
  let duration = 0;
  let samples = 0;
  for (const box of boxes(buf)) {
    if (box.type !== 'moof') continue;
    const traf = child(buf, box, 'traf');
    const tfhd = child(buf, traf, 'tfhd');
    const tfhdFlags = view.getUint32(tfhd.body) & 0xffffff;
    const id = view.getUint32(tfhd.body + 4);
    if (trackId === null) trackId = id;
    else if (id !== trackId) throw new Error('a canonical segment holds one track');
    let off = tfhd.body + 8;
    if (tfhdFlags & 0x1) off += 8; // base data offset
    if (tfhdFlags & 0x2) off += 4; // sample description index
    const defaultDuration = tfhdFlags & 0x8 ? view.getUint32(off) : null;
    const tfdt = child(buf, traf, 'tfdt');
    if (tfdt && firstDecodeTime === null) {
      firstDecodeTime = buf[tfdt.body] === 1 ? Number(view.getBigUint64(tfdt.body + 4)) : view.getUint32(tfdt.body + 4);
    }
    const trun = child(buf, traf, 'trun');
    const trFlags = view.getUint32(trun.body) & 0xffffff;
    const count = view.getUint32(trun.body + 4);
    let p = trun.body + 8;
    if (trFlags & 0x1) p += 4; // data offset
    if (trFlags & 0x4) p += 4; // first sample flags
    for (let i = 0; i < count; i++) {
      let d = defaultDuration;
      if (trFlags & 0x100) {
        d = view.getUint32(p);
        p += 4;
      }
      if (trFlags & 0x200) p += 4;
      if (trFlags & 0x400) p += 4;
      if (trFlags & 0x800) p += 4;
      if (d === null) throw new Error('a sample has no duration');
      duration += d;
      samples += 1;
    }
  }
  if (trackId === null) throw new Error('segment has no fragments');
  return { trackId, firstDecodeTime: firstDecodeTime ?? 0, duration, samples };
}
