// Adding BLAKE3 labels to an existing video's index.json (scripts/label-blake3.mjs; the BLAKE3 round,
// claude/muxl-blake3-round-notes.md, B2 and B3): on a small made-up video folder, so it runs anywhere.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileEntry } from '../scripts/make-media.mjs';
import { labelIndex, withoutLabels, indexText, runLabel } from '../scripts/label-blake3.mjs';
import { blake3Hex } from '../scripts/lib/blake3.js';

const piece = (seed, n) => Uint8Array.from({ length: n }, (_, i) => (i * 31 + seed * 7 + (i >> 9)) & 255);

/** A folder as make-media.mjs made it before the BLAKE3 round: 2 GoPs, a video and an audio track, no blake3. */
async function oldFolder() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'label-blake3-'));
  const files = {
    'media/header.mp4': piece(1, 900),
    'media/video/init.mp4': piece(2, 300), 'media/video/segment_0000.m4s': piece(3, 5000), 'media/video/segment_0001.m4s': piece(4, 4100),
    'media/audio/init.mp4': piece(5, 200), 'media/audio/segment_0000.m4s': piece(6, 1500), 'media/audio/segment_0001.m4s': piece(7, 1400),
  };
  for (const [rel, b] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), b); }
  const old = async (rel) => { const e = await fileEntry(files[rel], rel); delete e.blake3; return e; };
  const seg = async (rel, start) => ({ ...(await old(rel)), start, duration: 1, samples: 30 });
  const flatBytes = Buffer.concat(['header.mp4', 'video/segment_0000.m4s', 'audio/segment_0000.m4s', 'video/segment_0001.m4s', 'audio/segment_0001.m4s'].map((f) => files[`media/${f}`]));
  const flat = await old('media/header.mp4');
  Object.assign(flat, await fileEntry(flatBytes, null)); delete flat.path; delete flat.blake3;
  const index = {
    muxl: 1, about: 'MUXL media…', source: 'test.mp4', gops: 2, duration: 2, signed: 's2pa',
    header: await old('media/header.mp4'), flat,
    tracks: [
      { kind: 'video', trackId: 1, codec: 'avc1.64001f', detail: '1280x720', mime: 'video/mp4; codecs="avc1.64001f"', timescale: 90000,
        init: await old('media/video/init.mp4'), segments: [await seg('media/video/segment_0000.m4s', 0), await seg('media/video/segment_0001.m4s', 1)] },
      { kind: 'audio', trackId: 2, codec: 'mp4a.40.2', detail: '48000 Hz', mime: 'audio/mp4; codecs="mp4a.40.2"', timescale: 48000,
        init: await old('media/audio/init.mp4'), segments: [await seg('media/audio/segment_0000.m4s', 0), await seg('media/audio/segment_0001.m4s', 1)] },
    ],
  };
  fs.writeFileSync(path.join(dir, 'media', 'index.json'), indexText(index));
  return { dir, files, index, flatBytes, readFile: (rel) => new Uint8Array(fs.readFileSync(path.join(dir, rel))) };
}

test('every line gets its BLAKE3, exactly as make-media.mjs now writes it; nothing else changes', async () => {
  const f = await oldFolder();
  const { index, added, kept } = await labelIndex(f.index, f.readFile);
  assert.deepEqual([added, kept], [8, 0], 'header, flat, two inits, four pieces');
  for (const t of index.tracks) for (const e of [t.init, ...t.segments]) {
    const made = await fileEntry(f.files[e.path], e.path);
    assert.deepEqual(Object.keys(e).slice(0, 5), ['path', 'bytes', 'sha256', 'blake3', 'cid'], 'blake3 between sha256 and cid');
    assert.deepEqual({ path: e.path, bytes: e.bytes, sha256: e.sha256, blake3: e.blake3, cid: e.cid }, made, e.path);
  }
  assert.equal(index.header.blake3, blake3Hex(f.files['media/header.mp4']));
  assert.equal(index.flat.blake3, blake3Hex(f.flatBytes), 'the flat MP4: header and pieces joined in GoP order');
  assert.deepEqual(withoutLabels(index), f.index, 'nothing but the labels');
  // Labelling again changes nothing.
  const again = await labelIndex(index, f.readFile);
  assert.deepEqual([again.added, again.kept], [0, 8]);
  assert.equal(indexText(again.index), indexText(index));
});

test('refused, nothing to write: a file that isn\'t its line\'s, a wrong label, a missing file', async () => {
  const f = await oldFolder();
  const changed = (rel) => (r) => { const b = f.readFile(r); if (r === rel) b[10] ^= 1; return b; };
  await assert.rejects(labelIndex(f.index, changed('media/video/segment_0001.m4s')), /segment_0001\.m4s isn't the file index\.json lists/);
  await assert.rejects(labelIndex(f.index, (r) => (r === 'media/audio/init.mp4' ? new Uint8Array(3) : f.readFile(r))), /is 3 bytes/);
  await assert.rejects(labelIndex(f.index, (r) => { if (r === 'media/header.mp4') throw new Error('ENOENT'); return f.readFile(r); }), /header\.mp4 is missing/);
  const wrong = structuredClone(f.index);
  wrong.tracks[1].segments[0].blake3 = '00'.repeat(32);
  await assert.rejects(labelIndex(wrong, f.readFile), /blake3 in index\.json is wrong/);
  const odd = structuredClone(f.index);
  odd.tracks[0].segments[0].path = '../outside.m4s';
  await assert.rejects(labelIndex(odd, f.readFile), /won't read/);
});

test('the script: a dry run writes nothing; a run writes index.json and keeps the old one as a backup', async () => {
  const f = await oldFolder();
  const file = path.join(f.dir, 'media', 'index.json');
  const before = fs.readFileSync(file);
  const backupDir = path.join(f.dir, 'backups');
  const lines = [];
  const opts = { name: 'test', dir: f.dir, backupDir, log: (l) => lines.push(l), now: () => new Date('2026-12-04T12:00:00Z') };
  await runLabel({ ...opts, dryRun: true });
  assert.ok(fs.readFileSync(file).equals(before), 'dry run: untouched');
  assert.ok(!fs.existsSync(backupDir));
  assert.ok(lines.some((l) => /8 lines get a blake3/.test(l)));
  const r = await runLabel(opts);
  assert.equal(r.changed, true);
  assert.ok(fs.readFileSync(path.join(backupDir, 'index-test-2026-12-04T12-00-00-000Z.json')).equals(before));
  assert.equal(fs.readFileSync(file, 'utf8'), indexText(r.index));
  assert.equal((await runLabel(opts)).changed, false, 'a second run: nothing to change');
});

test('refused: an index.json not laid out as make-media.mjs writes it', async () => {
  const f = await oldFolder();
  fs.writeFileSync(path.join(f.dir, 'media', 'index.json'), JSON.stringify(f.index));
  await assert.rejects(runLabel({ name: 'test', dir: f.dir, backupDir: path.join(f.dir, 'b'), log: () => {} }), /isn't laid out/);
});
