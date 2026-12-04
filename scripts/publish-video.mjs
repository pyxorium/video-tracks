// Publishes a video as a cafe.thunderbird.video.track record in pyxorium.com's account, its MUXL media as the record's
// blobs. After muxl-tile's scripts/publish-tile.mjs (claude/muxl-publish-plan.md), for a record instead of a tile.
// Node 22, no packages. Run in C:\thunderbird-cafe\video-tracks, after make-media.mjs:
//
//   node scripts/publish-video.mjs waxahatchee-fruits --dry-run    show what would happen; ask nothing, write nothing
//   node scripts/publish-video.mjs waxahatchee-fruits              publish (the first time: a new record) or update it
//
// The first run makes a new record and writes its address into videos\<name>\published.json (commit that file). Later runs update
// that same record in place (swapRecord), uploading only files it doesn't already list. A tile post names the record by
// address and CID, but Raku (and the blog) play a video post's latest version by its address, reading the CID only as a
// note (checked Dec 4 for the BLAKE3 round, claude/muxl-blake3-round-notes.md, B4).
// The app password comes from $env:BSKY_APP_PASSWORD, or is asked for (hidden as you type); it must be pyxorium.com's.
//
// Before anything is sent it refuses if a file index.json lists doesn't have the size and address index.json gives
// it, if header.mp4 and the pieces don't join into MUXL's flat MP4, if a file is over 1 MB, or if the poster or the
// card picture is missing. After writing, it reads the record back, then index.json and the first video piece from
// the account server (their addresses checked).
import readline from 'node:readline';
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { rawCid } from './lib/raw-cid.js';
import { videoDir, readVideoJson, MAX_PIECE_BYTES } from './make-media.mjs';

export const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
export const ACCOUNT = Object.freeze({ did: 'did:plc:rqbqpaaluty5v47jwciowpik', handle: 'pyxorium.com' });
export const COLLECTION = 'cafe.thunderbird.video.track';
/** Each video's published.json sits in its own folder (the lexicons' published.json, at the top, is thunderbird.cafe's). */
export const publishedFile = (dir) => join(dir, 'published.json');
const BACKUP_DIR = join(ROOT, 'backups');
const AT_ONCE = 4;   // uploads in flight together

/** A raku.lexicographer.space link that opens a record (Raku's own link shape). */
export const rakuLink = (uri) => `https://raku.lexicographer.space/#t=${encodeURIComponent(uri)}&a=0`;

/** A new record key (a TID: microseconds since 1970 and a clock id, in atproto's sortable base32). */
export function newTid(nowMs = Date.now(), clockId = Math.floor(Math.random() * 1024)) {
  const S32 = '234567abcdefghijklmnopqrstuvwxyz';
  let n = (BigInt(Math.floor(nowMs)) * 1000n) << 10n | BigInt(clockId & 1023);
  let out = '';
  for (let i = 0; i < 13; i += 1) { out = S32[Number(n & 31n)] + out; n >>= 5n; }
  return out;
}

async function getJson(fetchImpl, url, init) {
  const res = await fetchImpl(url, init);
  const text = await res.text();
  let body = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = null; }
  if (!res.ok) {
    const err = new Error((body && (body.message || body.error)) || `Request failed (${res.status})`);
    err.status = res.status; err.error = body && body.error;
    throw err;
  }
  return body;
}
/** Parses "Expected: X, Got: Y" from a PDS InvalidMimeType message (as the Foundry's publish.js). */
const mimeMismatch = (message) => { const m = /Expected:\s*([^,\s]+)\s*,\s*Got:\s*([^\s,]+)/i.exec(message || ''); return m ? { expected: m[1], got: m[2] } : null; };
// The same object, whatever the order of its keys (a server hands records back in its own key order).
const canon = (v) => (Array.isArray(v) ? v.map(canon) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canon(v[k])])) : v);
export const same = (a, b) => JSON.stringify(canon(a)) === JSON.stringify(canon(b));

const typeOf = (path, kind) => (path.endsWith('.json') ? 'application/json' : path.endsWith('.jpg') ? 'image/jpeg' : kind === 'audio' ? 'audio/mp4' : 'video/mp4');

/** The record's own fields from video.json, checked (the media, pictures and sizes are added by the script). */
export function recordFields(v) {
  const r = structuredClone(v.record || {});
  const out = { title: String(r.title).trim() };
  for (const k of ['artist', 'album', 'description']) if (typeof r[k] === 'string' && r[k].trim()) out[k] = r[k].trim();
  if (Array.isArray(r.tags) && r.tags.length) out.tags = r.tags.slice(0, 20).map(String);
  if (Array.isArray(r.credits) && r.credits.length) {
    out.credits = r.credits.map((c) => {
      if (!c || typeof c.role !== 'string' || typeof c.name !== 'string' || !c.role.trim() || !c.name.trim()) throw new Error('video.json: each credit needs a role and a name');
      return { role: c.role.trim(), name: c.name.trim() };
    });
  }
  if (Array.isArray(r.links) && r.links.length) {
    if (r.links.length > 4) throw new Error('video.json: at most 4 links');
    out.links = r.links.map((l) => {
      if (!l || typeof l.label !== 'string' || !l.label.trim() || typeof l.url !== 'string' || !/^https:\/\/[^\s]+$/.test(l.url)) throw new Error('video.json: each link needs a label and an https address');
      return { label: l.label.trim(), url: l.url };
    });
  }
  if (r.recording && typeof r.recording === 'object') {
    const rec = {};
    for (const k of ['date', 'venue', 'place', 'set', 'taper', 'source', 'archiveUrl', 'policyUrl']) if (typeof r.recording[k] === 'string' && r.recording[k].trim()) rec[k] = r.recording[k].trim();
    if (rec.date && !/^\d{4}(-\d{2}(-\d{2})?)?$/.test(rec.date)) throw new Error('video.json: recording.date is YYYY-MM-DD, YYYY-MM or YYYY');
    if (Object.keys(rec).length) out.recording = rec;
  }
  // Copyright and licensing, in Streamplace's contentRights shape (all optional).
  if (r.contentRights && typeof r.contentRights === 'object') {
    const c = {};
    for (const k of ['creator', 'copyrightNotice', 'license', 'creditLine']) if (typeof r.contentRights[k] === 'string' && r.contentRights[k].trim()) c[k] = r.contentRights[k].trim();
    if (r.contentRights.copyrightYear !== undefined) {
      if (!Number.isInteger(r.contentRights.copyrightYear)) throw new Error('video.json: contentRights.copyrightYear is a whole year, for example 2022');
      c.copyrightYear = r.contentRights.copyrightYear;
    }
    if (Object.keys(c).length) out.contentRights = c;
  }
  return out;
}

/** Every file the record will hold, read and checked; refuses (nothing sent yet) if anything is off. */
export async function readVideoFiles(dir, { readFile = (f) => new Uint8Array(readFileSync(join(dir, f))) } = {}) {
  let index;
  try { index = JSON.parse(new TextDecoder().decode(readFile('media/index.json'))); }
  catch { throw new Error('There is no media\\index.json in this video\'s folder: run make-media.mjs first. Nothing was sent.'); }
  const entries = [
    { role: 'index', path: 'media/index.json' },
    { role: 'header', path: index.header.path, listed: index.header },
    ...index.tracks.flatMap((t, ti) => [
      { role: 'init', track: ti, kind: t.kind, path: t.init.path, listed: t.init },
      ...t.segments.map((s, g) => ({ role: 'segment', track: ti, g, kind: t.kind, path: s.path, listed: s })),
    ]),
    { role: 'poster', path: 'poster.jpg' },
    { role: 'card', path: 'card.jpg' },
  ];
  const files = [];
  for (const e of entries) {
    if (!/^[a-z0-9_/.-]+$/.test(e.path) || e.path.includes('..')) throw new Error(`index.json lists a file this script won't send: ${e.path}`);
    let bytes;
    try { bytes = readFile(e.path); } catch { throw new Error(`${e.path.replaceAll('/', '\\')} is missing. Run make-media.mjs again; nothing was sent.`); }
    const cid = await rawCid(bytes);
    if (e.listed && (bytes.length !== e.listed.bytes || cid !== e.listed.cid)) throw new Error(`${e.path.replaceAll('/', '\\')} isn't the file index.json lists (size or address differs). Run make-media.mjs again; nothing was sent.`);
    if (bytes.length > MAX_PIECE_BYTES) throw new Error(`${e.path.replaceAll('/', '\\')} is ${(bytes.length / 1048576).toFixed(2)} MB, over the 1 MB this script sends per file. Nothing was sent.`);
    files.push({ ...e, type: typeOf(e.path, e.kind), bytes, cid });
  }
  // header.mp4 and the pieces in GoP order must be MUXL's own flat MP4.
  const byPath = new Map(files.map((f) => [f.path, f.bytes]));
  const parts = [byPath.get(index.header.path)];
  for (let g = 0; g < index.gops; g++) for (const t of index.tracks) parts.push(byPath.get(t.segments[g].path));
  const joined = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { joined.set(p, at); at += p.length; }
  if (joined.length !== index.flat.bytes || (await rawCid(joined)) !== index.flat.cid) throw new Error("header.mp4 and the pieces don't join into the flat MP4 index.json names. Run make-media.mjs again; nothing was sent.");
  const video = index.tracks.find((t) => t.kind === 'video');
  const size = /^(\d+)x(\d+)/.exec(video ? video.detail : '') || null;
  return { files, index, width: size ? Number(size[1]) : null, height: size ? Number(size[2]) : null };
}

const blobRef = (cid, mimeType, size) => ({ $type: 'blob', ref: { $link: cid }, mimeType, size });

/** The record, from its fields and the files (each file's blob label as the server stored it: labels[path]). */
export function buildRecord({ fields, files, index, width, height, labels, createdAt }) {
  const ref = (f) => blobRef(f.cid, labels[f.path] || f.type, f.bytes.length);
  const one = (role) => files.find((f) => f.role === role);
  return {
    $type: COLLECTION,
    ...fields,
    durationMs: Math.max(1, Math.round(index.duration * 1000)),
    ...(width && height ? { width, height } : {}),
    format: 'muxl',
    muxl: {
      index: ref(one('index')),
      header: ref(one('header')),
      flat: { cid: index.flat.cid, size: index.flat.bytes },
      tracks: index.tracks.map((t, ti) => ({
        kind: t.kind,
        codec: t.codec,
        init: ref(files.find((f) => f.role === 'init' && f.track === ti)),
        segments: files.filter((f) => f.role === 'segment' && f.track === ti).sort((a, b) => a.g - b.g).map(ref),
      })),
    },
    poster: ref(one('poster')),
    imageBlob: ref(one('card')),
    createdAt,
  };
}

/** Every blob a record lists (by CID). */
export function blobsIn(value, out = new Set()) {
  if (Array.isArray(value)) for (const v of value) blobsIn(v, out);
  else if (value && typeof value === 'object') {
    if (value.$type === 'blob' && value.ref && typeof value.ref.$link === 'string') out.add(value.ref.$link);
    else for (const v of Object.values(value)) blobsIn(v, out);
  }
  return out;
}
/** Each blob's stored label in a record, by CID. */
function labelsIn(value, out = new Map()) {
  if (Array.isArray(value)) for (const v of value) labelsIn(v, out);
  else if (value && typeof value === 'object') {
    if (value.$type === 'blob' && value.ref) out.set(value.ref.$link, value.mimeType);
    else for (const v of Object.values(value)) labelsIn(v, out);
  }
  return out;
}

export async function runPublish({ name, fetchImpl = fetch, ask, askHidden, log = console.log, dryRun = false, env = process.env,
  dir = videoDir(name), readVideo = () => readVideoJson(dir), readFile,
  saveBackup = (file, text) => { mkdirSync(BACKUP_DIR, { recursive: true }); writeFileSync(join(BACKUP_DIR, file), text); },
  readPublished = () => (existsSync(publishedFile(dir)) ? JSON.parse(readFileSync(publishedFile(dir), 'utf8')) : null),
  writePublished = (o) => writeFileSync(publishedFile(dir), JSON.stringify(o, null, 2) + '\n'),
  now = () => new Date(), tid = () => newTid() } = {}) {
  const v = readVideo();
  const fields = recordFields(v);
  const { files, index, width, height } = await readVideoFiles(dir, readFile ? { readFile } : {});
  const published = readPublished();
  const doc = await getJson(fetchImpl, `https://plc.directory/${ACCOUNT.did}`);
  const svc = (doc.service || []).find((s) => s.type === 'AtprotoPersonalDataServer' || String(s.id).endsWith('#atproto_pds'));
  if (!svc) throw new Error(`Could not find ${ACCOUNT.handle}'s server.`);
  const pds = String(svc.serviceEndpoint).replace(/\/+$/, '');

  const rkey = published && published.uri ? published.uri.split('/').pop() : null;
  if (published && published.uri && !published.uri.startsWith(`at://${ACCOUNT.did}/${COLLECTION}/`)) throw new Error('published.json names a record of another account or kind; nothing was changed.');
  const recordUrl = (key) => `${pds}/xrpc/com.atproto.repo.getRecord?repo=${encodeURIComponent(ACCOUNT.did)}&collection=${COLLECTION}&rkey=${encodeURIComponent(key)}`;
  const current = rkey ? await getJson(fetchImpl, recordUrl(rkey)) : null;
  const had = current ? labelsIn(current.value) : new Map();
  const labels = Object.fromEntries(files.filter((f) => had.has(f.cid)).map((f) => [f.path, had.get(f.cid)]));
  const createdAt = current ? current.value.createdAt || now().toISOString() : now().toISOString();
  let record = buildRecord({ fields, files, index, width, height, labels, createdAt });
  const uploads = files.filter((f) => !had.has(f.cid));
  const total = files.reduce((n, f) => n + f.bytes.length, 0);
  const mb = (n) => `${(n / 1048576).toFixed(2)} MB`;
  const uri = rkey ? `at://${ACCOUNT.did}/${COLLECTION}/${rkey}` : null;

  log(`\nVideo: ${fields.title}${fields.artist ? ` · ${fields.artist}` : ''}  (@${ACCOUNT.handle}, ${COLLECTION})`);
  log(`Media: MUXL, ${index.gops} pieces per track (${index.tracks.map((t) => `${t.kind} ${t.codec}`).join(', ')}), ${Math.round(index.duration)} s${width ? `, ${width} x ${height}` : ''}; ${files.length} files, ${mb(total)} in all, every one checked against media\\index.json.`);
  log(uri ? `Address: ${uri}\nRecord now: ${current.cid}` : 'Not published yet: this makes a new record.');
  if (current && !uploads.length && same(current.value, record)) { log('\nThe record already says exactly this. Nothing to change.'); return { changed: false, uri }; }
  log('\nThis will:');
  if (uploads.length) log(`  - upload ${uploads.length} file${uploads.length === 1 ? '' : 's'}, ${mb(uploads.reduce((n, f) => n + f.bytes.length, 0))}${current ? ` (${files.length - uploads.length} already in the record)` : ''}`);
  log(`  - ${current ? 'replace the record, keeping its address' : 'write the record'}: "${fields.title}"${fields.credits ? `; credits: ${fields.credits.map((c) => `${c.role} ${c.name}`).join(', ')}` : ''}${fields.links ? `; links: ${fields.links.map((l) => l.label).join(', ')}` : ''}`);
  if (current) log('  - tile posts made before name the old version by its CID, as a note only: Raku and the blog play a video\'s latest version by its address');
  if (dryRun) { log('\nDry run: nothing was written.'); return { changed: false, uploads: uploads.map((f) => f.path), uri, record }; }

  let password = (env.BSKY_APP_PASSWORD || '').trim();
  if (password) log(`\nUsing the app password in $env:BSKY_APP_PASSWORD (${password.length} characters).`);
  else password = await askHidden(`\nApp password for @${ACCOUNT.handle} (hidden): `);
  if (!password) throw new Error('No app password given; nothing was changed.');
  const session = await getJson(fetchImpl, `${pds}/xrpc/com.atproto.server.createSession`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ identifier: ACCOUNT.did, password }),
  });
  if (session.did !== ACCOUNT.did) throw new Error(`That app password belongs to a different account (it must be ${ACCOUNT.handle}'s); nothing was changed.`);
  const auth = { Authorization: `Bearer ${session.accessJwt}` };
  const ok = (await ask(current ? `Update the record at ${uri}? [y/N] ` : `Publish "${fields.title}" as a new record from @${ACCOUNT.handle}? [y/N] `)).trim().toLowerCase();
  if (ok !== 'y' && ok !== 'yes') { log('Stopped; nothing was changed.'); return { changed: false, uri }; }
  if (current) {
    const file = `backup-${name}-${rkey}-${now().toISOString().replace(/[:.]/g, '-')}.json`;
    saveBackup(file, JSON.stringify(current, null, 2) + '\n');
    log(`Saved a backup of the current record: backups\\${file}`);
  }

  // Uploads, a few at a time. The label each blob gets in the record is the one the server says it stored (it may
  // label a file by its contents).
  let sent = 0, next = 0;
  const uploadOne = async (f) => {
    const res = await getJson(fetchImpl, `${pds}/xrpc/com.atproto.repo.uploadBlob`, { method: 'POST', headers: { ...auth, 'Content-Type': f.type }, body: f.bytes });
    const link = res && res.blob && res.blob.ref && res.blob.ref.$link;
    if (link !== f.cid) throw new Error(`The server stored ${f.path} under a different address than expected; ${current ? 'the record is unchanged' : 'nothing was published'}.`);
    labels[f.path] = res.blob.mimeType || f.type;
    sent += 1;
    if (sent === uploads.length || sent % 20 === 0) log(`Uploaded ${sent} of ${uploads.length}`);
  };
  const worker = async () => { while (next < uploads.length) await uploadOne(uploads[next++]); };
  await Promise.all(Array.from({ length: Math.min(AT_ONCE, uploads.length) }, worker));

  const key = rkey || tid();
  const target = `at://${ACCOUNT.did}/${COLLECTION}/${key}`;
  record = buildRecord({ fields, files, index, width, height, labels, createdAt });
  let put;
  // A seatbelt (as the tile scripts): should the server still refuse a label ("Expected: X, Got: Y", which doesn't say
  // which file), try X on each file carrying Y in turn; a file that answers back with the same two labels the other way
  // round was right before, and gets its label back.
  const settled = new Set();
  let trying = null;
  for (let attempt = 1; ; attempt++) {
    try {
      const body = { repo: ACCOUNT.did, collection: COLLECTION, rkey: key, record, validate: false };
      put = current
        ? await getJson(fetchImpl, `${pds}/xrpc/com.atproto.repo.putRecord`, { method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' }, body: JSON.stringify({ ...body, swapRecord: current.cid }) })
        : await getJson(fetchImpl, `${pds}/xrpc/com.atproto.repo.createRecord`, { method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      break;
    } catch (err) {
      let mm = err.error === 'InvalidMimeType' ? mimeMismatch(err.message) : null;
      if (mm && trying) {
        if (mm.expected === trying.from && mm.got === trying.to) { labels[trying.path] = trying.from; mm = { expected: trying.to, got: trying.from }; }
        settled.add(trying.path);
        trying = null;
      }
      const which = mm && files.find((f) => !settled.has(f.path) && (labels[f.path] || f.type) === mm.got);
      if (which && attempt <= 2 * files.length + 1) {
        trying = { path: which.path, from: mm.got, to: mm.expected };
        labels[which.path] = mm.expected;
        record = buildRecord({ fields, files, index, width, height, labels, createdAt });
        continue;
      }
      if (err.error === 'InvalidSwap') throw new Error('The record changed after it was read (someone else updated it?), so it was not replaced. Run this again.');
      throw new Error(`${current ? 'Replacing the record' : 'Publishing'} failed: ${err.message}.${current ? ' The old record is unchanged.' : ' Nothing was published (the uploaded files, with nothing pointing at them, are cleared away by the account server).'}`);
    }
  }
  const after = await getJson(fetchImpl, recordUrl(key));
  if (!after.value || !same(after.value, record) || after.cid !== put.cid) throw new Error(`The record was ${current ? 'replaced' : 'written'}, but reading it back didn't match. Check it${current ? ', and restore the backup if needed' : ''}.`);
  // Read back index.json and the first video piece from the account server: the bytes a player will get.
  const vt = index.tracks.findIndex((t) => t.kind === 'video');
  for (const f of [files.find((x) => x.role === 'index'), files.find((x) => x.role === 'segment' && x.track === vt && x.g === 0)]) {
    const res = await fetchImpl(`${pds}/xrpc/com.atproto.sync.getBlob?did=${encodeURIComponent(ACCOUNT.did)}&cid=${encodeURIComponent(f.cid)}`);
    const got = res.ok ? new Uint8Array(await res.arrayBuffer()) : null;
    if (!got || (await rawCid(got)) !== f.cid) throw new Error(`The record is ${current ? 'replaced' : 'written'}, but ${f.path} didn't come back from the account server as sent. Run this again.`);
  }
  log('Read back: the record, index.json and the first video piece, all as sent.');

  const entry = { uri: target, cid: put.cid, flat: index.flat.cid, files: files.length, bytes: total, [current ? 'revisedAt' : 'publishedAt']: now().toISOString() };
  const earlier = current ? [{ uri: target, cid: current.cid, replacedAt: now().toISOString() }, ...((published && published.earlier) || [])] : [];
  writePublished({ account: { handle: ACCOUNT.handle, did: ACCOUNT.did }, ...entry, raku: rakuLink(target), earlier });
  log(`\nDone. "${fields.title}" is at ${target}, record ${put.cid}.`);
  log(`  look: https://pdsls.dev/${target}`);
  log(`  in Raku (once Raku knows the video renderer): ${rakuLink(target)}`);
  log(`Commit videos\\${name}\\published.json.`);
  log('Delete this app password once you are done with it (Bluesky: Settings > Privacy and security > App passwords).');
  return { changed: true, record, cid: put.cid, uri: target };
}

function makeAsk() {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  let muted = false;
  const write = rl._writeToOutput.bind(rl);
  rl._writeToOutput = (s) => { if (!muted || s.includes('\n')) write(muted ? '\n' : s); };
  const ask = (q) => new Promise((r) => rl.question(q, r));
  const askHidden = (q) => new Promise((r) => { process.stdout.write(q); muted = true; rl.question('', (a) => { muted = false; r(a.trim()); }); });
  return { ask, askHidden, close: () => rl.close() };
}

if (process.argv[1] && resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase()) {
  const args = process.argv.slice(2);
  const name = args.find((a) => !a.startsWith('--'));
  const io = makeAsk();
  Promise.resolve()
    .then(() => { if (!name) throw new Error('name the video, e.g. node scripts/publish-video.mjs waxahatchee-fruits --dry-run'); })
    .then(() => runPublish({ name, ask: io.ask, askHidden: io.askHidden, dryRun: args.includes('--dry-run') }))
    .catch((err) => { console.error(`\n${err.message}`); process.exitCode = 1; })
    .finally(() => io.close());
}
