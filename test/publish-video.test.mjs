// Publishing a video record (scripts/publish-video.mjs) against a stand-in account server. Uses the media
// make-media.mjs made for the concert (skipped until it has been run).
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runPublish, recordFields, readVideoFiles, buildRecord, blobsIn, rakuLink, ACCOUNT, COLLECTION } from '../scripts/publish-video.mjs';
import { readVideoJson } from '../scripts/make-media.mjs';
import { rawCid } from '../scripts/lib/raw-cid.js';

const NAME = 'waxahatchee-fruits';
const DIR = fileURLToPath(new URL(`../videos/${NAME}/`, import.meta.url));
const skip = existsSync(join(DIR, 'media', 'index.json')) && existsSync(join(DIR, 'card.jpg')) ? false : `no media yet: run make-media.mjs ${NAME}`;
const index = skip ? null : JSON.parse(readFileSync(join(DIR, 'media', 'index.json'), 'utf8'));
const FILES = skip ? 0 : 1 + 1 + index.tracks.reduce((n, t) => n + 1 + t.segments.length, 0) + 2;   // index, header, inits and pieces, poster, card

const PDS = 'https://meadow.us-east.host.bsky.network';
const PASSWORD = 'abcd-efgh-ijkl-mnop';
const quiet = () => {};
const yes = async () => 'y';
const KEY = '3n3cvideotst2';

// What a PDS stores a file as: by its contents where it can tell (an MP4 with ftyp is video/mp4, whatever it was sent
// as; JPEG by its bytes; MUXL's pieces, which start with a uuid box, as plain bytes), otherwise as it was sent.
const sniffDefault = (bytes, sent) => {
  if (bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70) return 'video/mp4';
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return 'image/jpeg';
  if (bytes[4] === 0x75 && bytes[5] === 0x75 && bytes[6] === 0x69 && bytes[7] === 0x64) return 'application/octet-stream';
  return sent;
};

/** A stand-in account server for pyxorium.com. echo: uploadBlob answers with the type it was sent, not the one it stored. */
function server({ password = PASSWORD, sessionDid = ACCOUNT.did, echo = false, sniff = sniffDefault, blobBack = null, swapFails = false } = {}) {
  const records = new Map();
  const blobs = new Map();
  const calls = [];
  let n = 0;
  const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const fetchImpl = async (url, init = {}) => {
    const u = new URL(url);
    calls.push(u.host === 'plc.directory' ? 'plc' : u.pathname.split('.').pop());
    if (u.host === 'plc.directory') return json({ id: ACCOUNT.did, alsoKnownAs: [`at://${ACCOUNT.handle}`], service: [{ id: '#atproto_pds', type: 'AtprotoPersonalDataServer', serviceEndpoint: PDS }] });
    if (u.pathname.endsWith('createSession')) return JSON.parse(init.body).password === password ? json({ did: sessionDid, accessJwt: 'jwt' }) : json({ error: 'AuthenticationRequired', message: 'Invalid identifier or password' }, 401);
    if (u.pathname.endsWith('getRecord')) {
      const k = `${u.searchParams.get('collection')}/${u.searchParams.get('rkey')}`;
      const r = records.get(k);
      if (!r) return json({ error: 'RecordNotFound', message: 'Could not locate record' }, 400);
      return json({ uri: `at://${ACCOUNT.did}/${k}`, cid: r.cid, value: Object.fromEntries(Object.entries(r.value).reverse()) });
    }
    if (u.pathname.endsWith('getBlob')) {
      const b = blobs.get(u.searchParams.get('cid'));
      if (!b) return json({ error: 'BlobNotFound' }, 400);
      return new Response(blobBack ? blobBack(b.bytes) : b.bytes, { status: 200, headers: { 'content-type': b.stored } });
    }
    if (u.pathname.endsWith('uploadBlob')) {
      const bytes = new Uint8Array(init.body);
      const cid = await rawCid(bytes);
      const sent = init.headers['Content-Type'];
      const stored = sniff(bytes, sent);
      blobs.set(cid, { bytes, stored });
      return json({ blob: { $type: 'blob', ref: { $link: cid }, mimeType: echo ? sent : stored, size: bytes.length } });
    }
    if (u.pathname.endsWith('createRecord') || u.pathname.endsWith('putRecord')) {
      const b = JSON.parse(init.body);
      const k = `${b.collection}/${b.rkey}`;
      const had = records.get(k);
      if (u.pathname.endsWith('createRecord') && had) return json({ error: 'InvalidRequest', message: 'Record already exists' }, 400);
      if (u.pathname.endsWith('putRecord') && (swapFails || !had || b.swapRecord !== had.cid)) return json({ error: 'InvalidSwap', message: 'Record was at bafy…' }, 400);
      // As a PDS does: every blob the record names must be stored, with the label it was stored with (the first wrong one is named).
      const walk = (v) => {
        if (Array.isArray(v)) { for (const x of v) { const e = walk(x); if (e) return e; } return null; }
        if (v && typeof v === 'object') {
          if (v.$type === 'blob') {
            const blob = blobs.get(v.ref.$link);
            if (!blob) return json({ error: 'BlobNotFound', message: 'Could not find blob' }, 400);
            if (blob.stored !== v.mimeType) return json({ error: 'InvalidMimeType', message: `Referenced Mimetype does not match stored blob. Expected: ${blob.stored}, Got: ${v.mimeType}` }, 400);
            return null;
          }
          for (const x of Object.values(v)) { const e = walk(x); if (e) return e; }
        }
        return null;
      };
      const refused = walk(b.record);
      if (refused) return refused;
      const cid = `bafyreivideo${++n}aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa`;
      records.set(k, { cid, value: b.record });
      return json({ uri: `at://${ACCOUNT.did}/${k}`, cid });
    }
    return json({ error: 'NotFound' }, 404);
  };
  return { fetchImpl, calls, blobs, records };
}
function store(initial = null) {
  let pub = initial;
  return { readPublished: () => pub, writePublished: (o) => { pub = structuredClone(o); }, get published() { return pub; } };
}
const base = (s, st, over = {}) => ({ name: NAME, dir: DIR, fetchImpl: s.fetchImpl, ask: yes, askHidden: async () => PASSWORD, log: quiet, env: {}, saveBackup: () => {},
  readPublished: st.readPublished, writePublished: st.writePublished, tid: () => KEY, now: () => new Date('2026-11-28T20:00:00Z'), ...over });
const count = (s, c) => s.calls.filter((x) => x === c).length;

test('the record\'s own fields come from video.json, checked', () => {
  const f = recordFields(readVideoJson(DIR));
  assert.deepEqual(f, {
    title: 'Fruits of My Labor', artist: 'Waxahatchee', album: 'Saint Cloud tour',
    credits: [{ role: 'Written by', name: 'Lucinda Williams' }, { role: 'Opening for', name: 'Jason Isbell and the 400 Unit' }],
    links: [{ label: 'Waxahatchee', url: 'https://www.waxahatchee.com/' }, { label: 'Red Rocks Amphitheatre', url: 'https://www.redrocksonline.com/' }],
    recording: { date: '2022-05-03', venue: 'Red Rocks Amphitheatre', place: 'Morrison, CO', source: 'A phone in the audience' },
    tags: ['event:concert', 'lang:en'],
    contentRights: { creditLine: 'Filmed by @pyxorium.com from the audience' },
  });
  assert.deepEqual(recordFields({ record: { title: 'x', contentRights: { license: 'place.stream.metadata.contentRights#cc-by_4__0', copyrightYear: 2026, creator: ' Me ' } } }).contentRights,
    { license: 'place.stream.metadata.contentRights#cc-by_4__0', copyrightYear: 2026, creator: 'Me' });
  assert.throws(() => recordFields({ record: { title: 'x', contentRights: { copyrightYear: '2022' } } }), /whole year/);
  assert.throws(() => recordFields({ record: { title: 'x', links: [{ label: 'a', url: 'http://plain.example/' }] } }), /https address/);
  assert.throws(() => recordFields({ record: { title: 'x', links: Array(5).fill({ label: 'a', url: 'https://a.example/' }) } }), /at most 4 links/);
  assert.throws(() => recordFields({ record: { title: 'x', credits: [{ role: 'Written by' }] } }), /role and a name/);
  assert.throws(() => recordFields({ record: { title: 'x', recording: { date: 'May 3' } } }), /YYYY-MM-DD/);
  assert.equal(ACCOUNT.handle, 'pyxorium.com');
  assert.equal(COLLECTION, 'cafe.thunderbird.video.track');
});

test('the record: format muxl, every piece a blob in order, the flat MP4\'s address, poster and card picture', { skip }, async () => {
  const { files, index: ix, width, height } = await readVideoFiles(DIR);
  assert.equal(files.length, FILES);
  const rec = buildRecord({ fields: recordFields(readVideoJson(DIR)), files, index: ix, width, height, labels: {}, createdAt: '2026-11-28T20:00:00.000Z' });
  assert.equal(rec.$type, COLLECTION);
  assert.equal(rec.format, 'muxl');
  assert.deepEqual([rec.width, rec.height, rec.durationMs], [1280, 720, 80000]);
  assert.equal(rec.duration, undefined);
  assert.deepEqual(rec.muxl.flat, { cid: ix.flat.cid, size: ix.flat.bytes });
  assert.deepEqual(rec.muxl.tracks.map((t) => [t.kind, t.codec, t.segments.length]), ix.tracks.map((t) => [t.kind, t.codec, ix.gops]));
  for (const [ti, t] of rec.muxl.tracks.entries()) {
    assert.equal(t.init.ref.$link, ix.tracks[ti].init.cid);
    assert.deepEqual(t.segments.map((s) => s.ref.$link), ix.tracks[ti].segments.map((s) => s.cid), 'the pieces in order');
    assert.deepEqual(t.segments.map((s) => s.size), ix.tracks[ti].segments.map((s) => s.bytes));
  }
  assert.equal(rec.muxl.header.ref.$link, ix.header.cid);
  assert.equal(rec.muxl.index.ref.$link, await rawCid(new Uint8Array(readFileSync(join(DIR, 'media', 'index.json')))));
  assert.equal(rec.poster.ref.$link, await rawCid(new Uint8Array(readFileSync(join(DIR, 'poster.jpg')))));
  assert.equal(rec.imageBlob.ref.$link, await rawCid(new Uint8Array(readFileSync(join(DIR, 'card.jpg')))));
  assert.equal(blobsIn(rec).size, FILES, 'every file is a blob the record lists (so the server keeps it)');
  const size = new TextEncoder().encode(JSON.stringify(rec)).length;
  assert.ok(size < 100 * 1024, `the record is ${size} bytes (Raku reads records up to 2 MB)`);
});

test('a dry run, the first time: what it would do, nothing asked or written', { skip }, async () => {
  const s = server(); const st = store();
  const lines = [];
  const r = await runPublish(base(s, st, { dryRun: true, log: (l) => lines.push(l), askHidden: async () => assert.fail('asked') }));
  assert.equal(r.changed, false);
  assert.equal(r.uploads.length, FILES);
  const text = lines.join('\n');
  assert.match(text, /makes a new record/);
  assert.match(text, /Fruits of My Labor · Waxahatchee {2}\(@pyxorium\.com, cafe\.thunderbird\.video\.track\)/);
  assert.match(text, /MUXL, 80 pieces per track .*80 s, 1280 x 720/);
  assert.match(text, /credits: Written by Lucinda Williams, Opening for Jason Isbell and the 400 Unit; links: Waxahatchee, Red Rocks Amphitheatre/);
  assert.deepEqual(s.calls, ['plc']);
  assert.equal(st.published, null);
});

test('the first publish: every file uploaded, the record written with the labels the server stored, read back; published.json', { skip }, async () => {
  const s = server(); const st = store();
  const r = await runPublish(base(s, st));
  assert.equal(r.changed, true);
  assert.equal(r.uri, `at://${ACCOUNT.did}/${COLLECTION}/${KEY}`);
  assert.equal(count(s, 'createRecord'), 1, 'written the first time: the labels the server gave were used');
  assert.equal(count(s, 'putRecord'), 0);
  assert.equal(count(s, 'uploadBlob'), FILES);
  assert.equal(count(s, 'getBlob'), 2, 'index.json and the first video piece read back');
  const rec = s.records.get(`${COLLECTION}/${KEY}`).value;
  assert.equal(rec.muxl.tracks[0].segments[0].mimeType, 'application/octet-stream', 'a piece carries the label it was stored with');
  assert.equal(rec.muxl.tracks.find((t) => t.kind === 'audio').init.mimeType, 'video/mp4', 'the audio init starts with ftyp');
  assert.equal(rec.createdAt, '2026-11-28T20:00:00.000Z');
  const p = st.published;
  assert.equal(p.uri, r.uri);
  assert.deepEqual(p.account, { handle: 'pyxorium.com', did: ACCOUNT.did });
  assert.equal(p.files, FILES);
  assert.equal(p.flat, index.flat.cid);
  assert.equal(p.raku, rakuLink(r.uri));
  assert.equal(p.publishedAt, '2026-11-28T20:00:00.000Z');
  assert.deepEqual(p.earlier, []);

  // Again, unchanged: nothing to do, no password asked.
  const again = await runPublish(base(s, st, { askHidden: async () => assert.fail('asked'), writePublished: () => assert.fail('wrote') }));
  assert.equal(again.changed, false);
});

test('a revise (a credit changed): the same address, nothing uploaded again, swapRecord, a backup', { skip }, async () => {
  const s = server(); const st = store();
  await runPublish(base(s, st));
  const v = readVideoJson(DIR);
  v.record.credits = [{ role: 'Written by', name: 'Lucinda Williams' }];
  const backups = [];
  const before = count(s, 'uploadBlob');
  const r = await runPublish(base(s, st, { readVideo: () => v, saveBackup: (f) => backups.push(f), now: () => new Date('2026-11-29T10:00:00Z') }));
  assert.equal(r.changed, true);
  assert.equal(r.uri, `at://${ACCOUNT.did}/${COLLECTION}/${KEY}`);
  assert.equal(count(s, 'uploadBlob'), before, 'no file uploaded again');
  assert.equal(count(s, 'putRecord'), 1);
  assert.equal(backups.length, 1);
  const rec = s.records.get(`${COLLECTION}/${KEY}`).value;
  assert.deepEqual(rec.credits, [{ role: 'Written by', name: 'Lucinda Williams' }]);
  assert.equal(rec.createdAt, '2026-11-28T20:00:00.000Z', 'createdAt kept');
  assert.equal(st.published.earlier.length, 1);
  assert.equal(st.published.revisedAt, '2026-11-29T10:00:00.000Z');
});

test('the seatbelt: a server that answers uploads with the type sent, then refuses the label at the record write', { skip }, async () => {
  const s = server({ echo: true, sniff: (bytes, sent) => (bytes[4] === 0x66 && bytes[5] === 0x74 ? 'video/mp4' : sent) });
  const st = store();
  const r = await runPublish(base(s, st));
  assert.equal(r.changed, true);
  assert.ok(count(s, 'createRecord') >= 2, 'refused once, then written');
  const rec = s.records.get(`${COLLECTION}/${KEY}`).value;
  assert.equal(rec.muxl.tracks.find((t) => t.kind === 'audio').init.mimeType, 'video/mp4');
  assert.equal(rec.muxl.tracks.find((t) => t.kind === 'audio').segments[0].mimeType, 'audio/mp4', 'the others keep theirs');
});

test("refused: another account's password, a file that isn't index.json's, a piece that doesn't come back as sent", { skip }, async () => {
  await assert.rejects(runPublish(base(server({ sessionDid: 'did:plc:6vxjigxrqizmbo56gojxico3' }), store())), /different account \(it must be pyxorium\.com's\)/);
  await assert.rejects(runPublish(base(server(), store(), { askHidden: async () => 'wrong' })), /Invalid identifier or password/);
  const s = server();
  const swapped = (f) => {
    const b = new Uint8Array(readFileSync(join(DIR, ...f.split('/'))));
    if (f === 'media/video/segment_0003.m4s') b[100] ^= 1;
    return b;
  };
  await assert.rejects(runPublish(base(s, store(), { readFile: swapped })), /segment_0003\.m4s isn't the file index\.json lists/);
  assert.deepEqual(s.calls, [], 'nothing sent');
  await assert.rejects(runPublish(base(server({ blobBack: (b) => b.slice(1) }), store())), /didn't come back from the account server as sent/);
  const stop = server();
  const r = await runPublish(base(stop, store(), { ask: async () => 'n' }));
  assert.equal(r.changed, false);
  assert.equal(count(stop, 'uploadBlob'), 0);
});

// The BLAKE3 round (claude/muxl-blake3-round-notes.md, B4): Doodle-Oop's record updated in place once its index.json
// carries BLAKE3 labels. Only index.json is new; every piece is already a blob of the record. (Skipped without
// Doodle-Oop's media.)
const DOODLE = fileURLToPath(new URL('../videos/doodle-oop/', import.meta.url));
const skipDoodle = existsSync(join(DOODLE, 'media', 'index.json')) && existsSync(join(DOODLE, 'card.jpg')) ? false : 'no media for doodle-oop';
test('Doodle-Oop relabelled: the record updated in place, only index.json uploaded, swapRecord, every piece the same', { skip: skipDoodle }, async () => {
  const { labelIndex, withoutLabels, indexText } = await import('../scripts/label-blake3.mjs');
  const disk = (rel) => new Uint8Array(readFileSync(join(DOODLE, rel)));
  const onDisk = JSON.parse(readFileSync(join(DOODLE, 'media', 'index.json'), 'utf8'));
  const unlabelled = new TextEncoder().encode(indexText(withoutLabels(onDisk)));
  const labelled = new TextEncoder().encode(indexText((await labelIndex(withoutLabels(onDisk), disk)).index));
  const withIndex = (bytes) => (rel) => (rel === 'media/index.json' ? bytes : disk(rel));
  const s = server();
  const st = store();
  const backups = [];
  const opts = (bytes) => base(s, st, { name: 'doodle-oop', dir: DOODLE, readFile: withIndex(bytes), saveBackup: (f) => backups.push(f) });
  const first = await runPublish(opts(unlabelled));
  const uploadsBefore = count(s, 'uploadBlob');
  const old = s.records.get(`${COLLECTION}/${KEY}`);
  const second = await runPublish(opts(labelled));
  assert.equal(second.changed, true);
  assert.equal(second.uri, first.uri, 'the same address');
  assert.equal(count(s, 'uploadBlob') - uploadsBefore, 1, 'only index.json uploaded');
  assert.equal(count(s, 'putRecord'), 1, 'putRecord (with swapRecord: the stand-in refuses one without it)');
  assert.equal(backups.length, 1, 'a backup of the record first');
  const now = s.records.get(`${COLLECTION}/${KEY}`);
  assert.notEqual(now.cid, old.cid);
  assert.equal(now.value.muxl.index.ref.$link, await rawCid(labelled));
  assert.deepEqual({ ...now.value, muxl: { ...now.value.muxl, index: null } }, { ...old.value, muxl: { ...old.value.muxl, index: null } }, 'everything else as it was');
  assert.equal(st.published.earlier[0].cid, old.cid, 'published.json keeps the old version');
});
