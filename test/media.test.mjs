// Checks the media make-media.mjs made for each video in videos\ (skipped for a video until it has been run).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cidFromDigest, sha256 } from '../scripts/lib/cid.js';
import { readVideoJson, pictureArgs, MAX_PIECE_BYTES } from '../scripts/make-media.mjs';
import { blake3Hex } from '../scripts/lib/blake3.js';

/** Videos whose index.json must carry BLAKE3 labels (the BLAKE3 round, B3: Doodle-Oop now; every new video from make-media.mjs). */
const LABELLED = ['doodle-oop'];

const VIDEOS = fileURLToPath(new URL('../videos/', import.meta.url));
const cidOf = async (bytes) => cidFromDigest(await sha256(bytes));

/** A JPEG's width and height (from its first SOF marker). */
function jpegSize(b) {
  for (let i = 2; i < b.length - 9;) {
    if (b[i] !== 0xff) { i++; continue; }
    const m = b[i + 1];
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { width: b.readUInt16BE(i + 7), height: b.readUInt16BE(i + 5) };
    i += 2 + b.readUInt16BE(i + 2);
  }
  return null;
}

test('the concert video: video.json as decided (claude/muxl-concert-plan.md)', () => {
  const v = readVideoJson(path.join(VIDEOS, 'waxahatchee-fruits'));
  assert.equal(v.cardAt, 64, 'the card picture: the frame at 1:04');
  assert.match(v.clip, /muxl-concert[\\/]waxahatchee-720p-crf24-faded\.mp4$/, 'the CRF 24 encode with the fades');
  const r = v.record;
  assert.equal(r.title, 'Fruits of My Labor');
  assert.equal(r.artist, 'Waxahatchee');
  assert.deepEqual(r.credits, [{ role: 'Written by', name: 'Lucinda Williams' }, { role: 'Opening for', name: 'Jason Isbell and the 400 Unit' }]);
  assert.deepEqual(r.links.map((l) => l.label), ['Waxahatchee', 'Red Rocks Amphitheatre'], 'two outlinks only: the band and the place');
  assert.deepEqual(r.recording, { date: '2022-05-03', venue: 'Red Rocks Amphitheatre', place: 'Morrison, CO', source: 'A phone in the audience' });
});

test('the second video: video.json as decided (claude/muxl-concert-live-notes.md, "The second video")', () => {
  const v = readVideoJson(path.join(VIDEOS, 'otis-one-more-short-song'));
  assert.equal(v.cardAt, 221.45, 'the card picture: 3:41, frame 13 of that second');
  assert.match(v.clip, /otis-taylor-dazzle[\\/]otis-720p-crf24-faded\.mp4$/, 'the CRF 24 encode with the fades');
  const r = v.record;
  assert.equal(r.title, 'One More Short Song');
  assert.equal(r.artist, 'Otis Taylor Band');
  assert.equal(r.album, 'Dazzle, the early show');
  assert.deepEqual(r.credits, [{ role: 'Cello solo', name: 'Beth Rosbach' }, { role: 'Violin solo', name: 'Anne Harris' }], 'Beth played first');
  assert.deepEqual(r.links, [{ label: 'Otis Taylor', url: 'https://www.otistaylor.com/' }, { label: 'Dazzle', url: 'https://www.dazzledenver.com/' }]);
  assert.deepEqual(r.recording, { date: '2017-06-01', venue: 'Dazzle', place: 'Denver, CO', source: 'An Olympus LS-20M in the audience' });
  assert.deepEqual(r.tags, ['event:concert', 'genre:blues']);
  assert.match(r.description, /We're gonna do one more short song/);
  assert.equal(r.contentRights.license, undefined, 'no license: the performance and the song are others\'');
});

test('the signed video: video.json as decided (claude/s2pa-video-plan.md, step 3c)', () => {
  const v = readVideoJson(path.join(VIDEOS, 'doodle-oop'));
  assert.equal(v.cardAt, 52, 'the card picture: 0:52, the church tower, the lit stage and the projections');
  assert.match(v.clip, /muxl-signed[\\/]doodle-oop-720p-crf24-faded\.mp4$/, 'the CRF 24 encode with the fades');
  assert.match(v.signedPath, /muxl-signed[\\/]signed$/, 'its pieces, signed by thunderbirdwine.bsky.social');
  const r = v.record;
  assert.equal(r.title, '(The World Is A Little Bit Under The Weather) Doodle-Oop');
  assert.equal(r.artist, 'NOLA Central All-Stars');
  assert.equal(r.album, 'Central Jazz 2018');
  assert.deepEqual(r.credits, [{ role: 'A song by', name: 'The Meters' }, { role: 'Superjam', name: 'Ivan Neville, Ian Neville, George Porter Jr., Nick Daniels III, Tony Hall, Alvin Ford Jr.' }]);
  assert.deepEqual(r.links.map((l) => l.url), ['https://www.jambase.com/article/central-jazz-summer-festival-announces-2018-lineup', 'https://liveforlivemusic.com/news/exclusive-central-jazz-2018/']);
  assert.deepEqual(r.recording, { date: '2018-06-09', venue: 'Central Jazz', place: 'Central City, CO', source: 'A phone in the audience' });
  assert.deepEqual(r.tags, ['event:concert', 'genre:funk', 'lang:en']);
  assert.match(r.description, /signed with S2PA by thunderbirdwine\.bsky\.social/);
  assert.equal(r.contentRights.license, undefined, 'no license: the performance and the song are others\'');
});

test('the poster is the first frame and the card picture the frame at cardAt, both 960 x 540', () => {
  const [poster, card] = pictureArgs('clip.mp4', 'out', 64);
  assert.deepEqual(poster.slice(0, 4), ['-ss', '0', '-i', 'clip.mp4']);
  assert.deepEqual(card.slice(0, 4), ['-ss', '64', '-i', 'clip.mp4']);
  assert.deepEqual(pictureArgs('clip.mp4', 'out', 221.45)[1].slice(0, 2), ['-ss', '221.45'], 'a card picture between whole seconds');
  for (const a of [poster, card]) assert.ok(a.includes('scale=960:540'));
  assert.match(poster.at(-1), /poster\.jpg$/);
  assert.match(card.at(-1), /card\.jpg$/);
});

for (const name of fs.readdirSync(VIDEOS)) {
  const dir = path.join(VIDEOS, name);
  const INDEX = path.join(dir, 'media', 'index.json');
  const skip = fs.existsSync(INDEX) ? false : `no media yet for ${name}: run make-media.mjs ${name}`;
  const read = (rel) => fs.readFileSync(path.join(dir, rel));

  test(`${name}: every file in index.json is there, with its size and address, none over 1 MB`, { skip }, async () => {
    const index = JSON.parse(fs.readFileSync(INDEX, 'utf8'));
    for (const e of [index.header, ...index.tracks.flatMap((t) => [t.init, ...t.segments])]) {
      const bytes = read(e.path);
      assert.equal(bytes.length, e.bytes, e.path);
      assert.equal(await cidOf(bytes), e.cid, e.path);
      if (e.blake3 !== undefined) assert.equal(blake3Hex(bytes), e.blake3, `${e.path}'s blake3`);
      assert.ok(bytes.length <= MAX_PIECE_BYTES, `${e.path} is over 1 MB`);
    }
  });

  test(`${name}: every line carries its BLAKE3 (the BLAKE3 round)`, { skip: skip || (LABELLED.includes(name) ? false : 'not labelled (only Doodle-Oop and new videos are)') }, () => {
    const index = JSON.parse(fs.readFileSync(INDEX, 'utf8'));
    for (const e of [index.header, index.flat, ...index.tracks.flatMap((t) => [t.init, ...t.segments])]) assert.match(String(e.blake3), /^[0-9a-f]{64}$/, e.path || 'the flat MP4');
  });

  test(`${name}: header.mp4 + the pieces in GoP order is MUXL's flat MP4`, { skip }, async () => {
    const index = JSON.parse(fs.readFileSync(INDEX, 'utf8'));
    const parts = [read(index.header.path)];
    for (let g = 0; g < index.gops; g++) for (const t of index.tracks) parts.push(read(t.segments[g].path));
    const joined = Buffer.concat(parts);
    assert.equal(joined.length, index.flat.bytes);
    assert.equal(await cidOf(joined), index.flat.cid);
    if (index.flat.blake3 !== undefined) assert.equal(blake3Hex(joined), index.flat.blake3, "the flat MP4's blake3");
  });

  test(`${name}: one-second pieces that follow on, a video and an audio track`, { skip }, () => {
    const index = JSON.parse(fs.readFileSync(INDEX, 'utf8'));
    assert.deepEqual(index.tracks.map((t) => t.kind).sort(), ['audio', 'video']);
    for (const t of index.tracks) {
      assert.equal(t.segments.length, index.gops, t.kind);
      for (let i = 1; i < t.segments.length; i++) {
        const prev = t.segments[i - 1];
        assert.ok(Math.abs(prev.start + prev.duration - t.segments[i].start) < 1e-4, `${t.kind} segment ${i}`);
      }
    }
    // A keyframe on each whole second: at 30 fps every piece is 30 frames (-g 30); at 29.97 fps the keyframes are
    // forced on the first frame at or after each second (-force_key_frames), so a piece is 29 or 30 frames and starts
    // at most one frame after its second. Videos' seconds bar counts on that.
    const v = index.tracks.find((t) => t.kind === 'video');
    const frame = v.segments[0].duration / v.segments[0].samples;
    v.segments.forEach((s, i) => assert.ok(s.start >= i - 1e-6 && s.start - i < frame + 1e-6, `video piece ${i} starts at ${s.start} s, not on second ${i}`));
    for (const s of v.segments.slice(0, -1)) assert.ok(Math.abs(s.duration - 1) <= frame + 1e-6, `video piece at ${s.start} lasts ${s.duration} s, more than a frame off a second`);
  });

  test(`${name}: the poster and the card picture, 960 x 540, light`, { skip }, () => {
    for (const f of ['poster.jpg', 'card.jpg']) {
      const b = read(f);
      assert.deepEqual(jpegSize(b), { width: 960, height: 540 }, f);
      assert.ok(b.length < 200 * 1024, `${f} is ${b.length} bytes`);
    }
  });
}
