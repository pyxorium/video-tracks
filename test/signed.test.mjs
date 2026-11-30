// Signed videos (S2PA): make-media.mjs swaps MUXL's own pieces for signed copies (each a C2PA box + exactly the
// unsigned piece) and makes the flat MP4's header for them (claude/s2pa-video-plan.md, step 3c).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { C2PA_UUID, splitSigned, useSignedPieces, readVideoJson } from '../scripts/make-media.mjs';
import { runMuxl } from '../scripts/lib/muxl-wasi.mjs';

/** A stand-in C2PA box: size, 'uuid', the C2PA uuid, then filler. */
function c2paBox(n = 64, uuid = C2PA_UUID) {
  const b = Buffer.alloc(n);
  b.writeUInt32BE(n, 0); b.write('uuid', 4, 'latin1'); Buffer.from(uuid, 'hex').copy(b, 8);
  return b;
}
const piece = (tag) => Buffer.from(`moof+mdat of ${tag}`);
/** A result as muxClip returns it: two tracks, three pieces each. */
function result() {
  const mk = (trackId, kind) => ({ trackId, kind, init: Buffer.from(`init ${trackId}`), segments: [0, 1, 2].map((g) => ({ bytes: piece(`${kind} ${g}`), start: g, duration: 1 })) });
  return { gops: 3, tracks: [mk(1, 'video'), mk(2, 'audio')] };
}
/** A folder of signed pieces for result(), as sign-pieces.mjs writes them; `change` alters it first. */
function signedFolder(change = () => {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'signed-'));
  const r = result();
  for (const t of r.tracks) {
    fs.writeFileSync(path.join(dir, `track${t.trackId}-init.mp4`), t.init);
    t.segments.forEach((s, g) => fs.writeFileSync(path.join(dir, `track${t.trackId}-${String(g + 1).padStart(4, '0')}.m4s`), Buffer.concat([c2paBox(64 + g), s.bytes])));
  }
  change(dir);
  return dir;
}

test('splitSigned: a C2PA box and the rest; anything else is not signed', () => {
  const p = splitSigned(Buffer.concat([c2paBox(80), piece('x')]));
  assert.equal(p.box.length, 80);
  assert.deepEqual(p.rest, piece('x'));
  assert.equal(splitSigned(piece('x')), null, 'a plain piece');
  assert.equal(splitSigned(Buffer.concat([c2paBox(80, '00'.repeat(16)), piece('x')])), null, 'a uuid box that isn\'t C2PA (the MUXL box, say)');
});

test('the signed pieces replace MUXL\'s own, in place, with their sizes reported', () => {
  const r = result();
  const s = useSignedPieces(r, signedFolder());
  assert.deepEqual(s, { pieces: 6, boxBytes: [64, 66] });
  const p = r.tracks[1].segments[2].bytes;
  assert.deepEqual(splitSigned(p).rest, piece('audio 2'));
  assert.equal(r.tracks[0].segments[0].start, 0, 'timing kept from MUXL\'s own pieces');
});

test('a signed piece of another clip stops it', () => {
  const dir = signedFolder((d) => fs.writeFileSync(path.join(d, 'track1-0002.m4s'), Buffer.concat([c2paBox(), piece('something else')])));
  assert.throws(() => useSignedPieces(result(), dir), /track1-0002\.m4s isn't this clip's video piece 2/);
});

test('an unsigned piece, a missing one, an extra one, or another init stop it', () => {
  assert.throws(() => useSignedPieces(result(), signedFolder((d) => fs.writeFileSync(path.join(d, 'track2-0001.m4s'), piece('audio 0')))), /doesn't start with a C2PA box/);
  assert.throws(() => useSignedPieces(result(), signedFolder((d) => fs.rmSync(path.join(d, 'track2-0003.m4s')))), /no track2-0003\.m4s/);
  assert.throws(() => useSignedPieces(result(), signedFolder((d) => fs.writeFileSync(path.join(d, 'track1-0004.m4s'), 'x'))), /more video pieces than the clip/);
  assert.throws(() => useSignedPieces(result(), signedFolder((d) => fs.writeFileSync(path.join(d, 'track1-init.mp4'), 'x'))), /isn't MUXL's init for track 1/);
  assert.throws(() => useSignedPieces(result(), '/no/such/folder'), /no folder of signed pieces/);
});

test('video.json\'s "signed" is optional, a folder relative to the video\'s', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'video-'));
  const write = (v) => fs.writeFileSync(path.join(dir, 'video.json'), JSON.stringify({ clip: 'c.mp4', cardAt: 1, record: { title: 'T' }, ...v }));
  write({}); assert.equal(readVideoJson(dir).signedPath, null);
  write({ signed: '../signed' }); assert.equal(readVideoJson(dir).signedPath, path.resolve(dir, '../signed'));
  write({ signed: '' }); assert.throws(() => readVideoJson(dir), /"signed", if given/);
});

test('runMuxl can send muxl\'s stdout to a file (MUXL_STDOUT), for its binary output', () => {
  const calls = [];
  runMuxl('m', '/w', ['metafile', '/w/p.m4s'], { stdoutFile: '/tmp/p.drisl', spawn: (cmd, args, opts) => { calls.push(opts.env); return { status: 0, stdout: '', stderr: '' }; } });
  assert.equal(calls[0].MUXL_STDOUT, '/tmp/p.drisl');
  runMuxl('m', '/w', ['catalog'], { spawn: (cmd, args, opts) => { calls.push(opts.env); return { status: 0, stdout: '', stderr: '' }; } });
  assert.equal(calls[1].MUXL_STDOUT, undefined, 'not set otherwise');
});
