// Make a video's media with MUXL, for a cafe.thunderbird.video.track record. After muxl-tile's scripts/make-media.mjs
// (the squirrel tile, claude/muxl-publish-plan.md), for a record instead of a tile. Node 22, no packages; ffmpeg on the
// path. Run in C:\thunderbird-cafe\video-tracks:
//
//   node --no-warnings scripts/make-media.mjs waxahatchee-fruits            make videos\waxahatchee-fruits\'s media
//   node --no-warnings scripts/make-media.mjs waxahatchee-fruits --check    run MUXL twice; say whether every byte matched
//
// videos\<name>\video.json names the clip (`clip`, relative to that folder; already encoded: H.264 with a keyframe
// every second, see claude/video-tile-lessons.md) and the second the card picture comes from (`cardAt`). It writes,
// in videos\<name>\:
//   media\        video\ and audio\ (init.mp4 + segment_NNNN.m4s), header.mp4 (header + the segments in GoP order is
//                 exactly MUXL's flat MP4) and index.json (times, sizes, sha-256 addresses: the addresses the files
//                 get as blobs; and each file's BLAKE3, so an iroh node holding the files can be asked for them);
//   poster.jpg    960 x 540, the clip's first frame (shown before play; a later frame would jump when it starts);
//   card.jpg      960 x 540, the frame at cardAt (the card picture: the record's imageBlob).
// --wasm sets where muxl.wasm is (default ..\s2pa-muxl\go\muxl.wasm).
//
// Signed videos (S2PA, claude/s2pa-video-plan.md): video.json's "signed" names a folder of the same clip's pieces,
// each signed (track<id>-0001.m4s …, as C:\thunderbird-cafe\muxl-signed\sign-pieces.mjs writes them). Each must be
// exactly a C2PA box followed by this script's own unsigned piece, byte for byte (so they are this clip's pieces);
// the signed bytes are then used everywhere, and the flat MP4's header is made for them with muxl metafile and
// flat-header (muxl wrap crashes on a clip this long; the header is the same as segment --flat's).

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { runMuxl } from './lib/muxl-wasi.mjs';
import { readInit, readSegment } from './lib/mp4.mjs';
import { cidFromDigest, hex, sha256 } from './lib/cid.js';
import { blake3Hex } from './lib/blake3.js';

export const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
/** The largest piece the publish script sends; the media script says so early. */
export const MAX_PIECE_BYTES = 1024 * 1024;

export function videoDir(name) {
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(name || '')) throw new Error(`name a video folder in videos\\, e.g. waxahatchee-fruits (got ${JSON.stringify(name)})`);
  return path.join(REPO, 'videos', name);
}

/** videos\<name>\video.json, checked. */
export function readVideoJson(dir) {
  const file = path.join(dir, 'video.json');
  if (!fs.existsSync(file)) throw new Error(`no ${path.relative(REPO, file)}`);
  const v = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (typeof v.clip !== 'string' || !v.clip) throw new Error('video.json needs "clip": the encoded clip, relative to its folder');
  if (!Number.isFinite(v.cardAt) || v.cardAt < 0) throw new Error('video.json needs "cardAt": the second the card picture comes from');
  if (!v.record || typeof v.record.title !== 'string' || !v.record.title.trim()) throw new Error('video.json needs "record" with a title');
  if (v.signed !== undefined && (typeof v.signed !== 'string' || !v.signed)) throw new Error('video.json\'s "signed", if given, names the folder of signed pieces, relative to its folder');
  return { ...v, clipPath: path.resolve(dir, v.clip), signedPath: v.signed ? path.resolve(dir, v.signed) : null };
}

/** The C2PA manifest box's uuid (the box an S2PA-signed piece starts with). */
export const C2PA_UUID = 'd8fec3d61b0e483c92975828877ec481';

/** A signed piece split into its C2PA box and the rest; null if it doesn't start with one. */
export function splitSigned(bytes) {
  if (bytes.length < 24 || bytes.toString('latin1', 4, 8) !== 'uuid' || bytes.toString('hex', 8, 24) !== C2PA_UUID) return null;
  const size = bytes.readUInt32BE(0);
  if (size < 24 || size > bytes.length) return null;
  return { box: bytes.subarray(0, size), rest: bytes.subarray(size) };
}

/**
 * Swap each piece of `result` (from muxClip) for its signed copy in `signedDir` (track<id>-NNNN.m4s, numbered from
 * 1). Each signed copy must be a C2PA box + exactly the unsigned piece; any missing, extra or different file stops
 * it. A track<id>-init.mp4 there, if any, must equal MUXL's own init. Returns { pieces, boxBytes: [min, max] }.
 */
export function useSignedPieces(result, signedDir) {
  if (!fs.existsSync(signedDir)) throw new Error(`no folder of signed pieces at ${signedDir} (video.json's "signed")`);
  const name = (id, n) => `track${id}-${String(n).padStart(4, '0')}.m4s`;
  let pieces = 0, min = Infinity, max = 0;
  for (const t of result.tracks) {
    const init = path.join(signedDir, `track${t.trackId}-init.mp4`);
    if (fs.existsSync(init) && !fs.readFileSync(init).equals(t.init)) throw new Error(`${path.basename(init)} in the signed folder isn't MUXL's init for track ${t.trackId}: were the pieces made from another clip?`);
    t.segments.forEach((s, g) => {
      const file = path.join(signedDir, name(t.trackId, g + 1));
      if (!fs.existsSync(file)) throw new Error(`the signed folder has no ${path.basename(file)} (${t.kind}, second ${g + 1})`);
      const signed = fs.readFileSync(file);
      const parts = splitSigned(signed);
      if (!parts) throw new Error(`${path.basename(file)} doesn't start with a C2PA box: it isn't signed`);
      if (!parts.rest.equals(s.bytes)) throw new Error(`${path.basename(file)} isn't this clip's ${t.kind} piece ${g + 1} with a signature in front: were the pieces made from another clip?`);
      s.bytes = signed;
      pieces++; min = Math.min(min, parts.box.length); max = Math.max(max, parts.box.length);
    });
    const extra = path.join(signedDir, name(t.trackId, t.segments.length + 1));
    if (fs.existsSync(extra)) throw new Error(`the signed folder has more ${t.kind} pieces than the clip (${path.basename(extra)})`);
  }
  return { pieces, boxBytes: [min, max] };
}

/** The flat MP4's header for the pieces as they now are (signed): muxl metafile over them in GoP order, then
 *  flat-header. Sets result.header and result.flat (header + the pieces). */
export function headerForPieces(result, wasm, workDir) {
  const body = [];
  for (let g = 0; g < result.gops; g++) for (const t of result.tracks) body.push(t.segments[g].bytes);
  fs.writeFileSync(path.join(workDir, 'pieces.m4s'), Buffer.concat(body));
  runMuxl(wasm, workDir, ['metafile', '/w/pieces.m4s'], { stdoutFile: path.join(workDir, 'pieces.drisl') });
  runMuxl(wasm, workDir, ['flat-header', '/w/pieces.drisl'], { stdoutFile: path.join(workDir, 'header.mp4') });
  const header = fs.readFileSync(path.join(workDir, 'header.mp4'));
  if (header.length < 16 || header.toString('latin1', 4, 8) !== 'ftyp') throw new Error('muxl flat-header gave no header');
  result.header = header;
  result.flat = Buffer.concat([header, ...body]);
}

function parseArgs(argv) {
  const opts = { name: null, check: false, wasm: path.resolve(REPO, '..', 's2pa-muxl', 'go', 'muxl.wasm') };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--check') opts.check = true;
    else if (a === '--wasm') opts.wasm = path.resolve(argv[++i]);
    else if (!opts.name) opts.name = a;
    else throw new Error(`unexpected argument: ${a}`);
  }
  if (!opts.name) throw new Error('name the video, e.g. node --no-warnings scripts/make-media.mjs waxahatchee-fruits');
  return opts;
}

/** Parse `muxl catalog` lines: video "video1": avc1.64001f 1280x720 (track 1, 56 desc bytes) */
export function parseCatalog(text) {
  const tracks = [];
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^(video|audio) "[^"]*": (\S+) (.*?)\s*\(track (\d+),/);
    if (m) tracks.push({ kind: m[1], codec: m[2], detail: m[3].trim(), trackId: Number(m[4]) });
  }
  return tracks;
}

/** One line of index.json: where the file is, its size, its sha-256 (hex and as the blob's CID) and, since the BLAKE3
 *  round (claude/muxl-blake3-round-notes.md, B2), its BLAKE3 (hex, as iroh names the same bytes). */
export async function fileEntry(bytes, relPath) {
  const digest = await sha256(bytes);
  return { path: relPath, bytes: bytes.length, sha256: hex(digest), blake3: blake3Hex(bytes), cid: cidFromDigest(digest) };
}

const round6 = (x) => Math.round(x * 1e6) / 1e6;

/** Run MUXL on the clip; returns everything the record needs, in memory. */
async function muxClip(clip, wasm, workDir) {
  fs.rmSync(workDir, { recursive: true, force: true });
  fs.mkdirSync(workDir, { recursive: true });
  fs.copyFileSync(clip, path.join(workDir, 'input.mp4'));
  // muxl prints the catalog to stderr (stdout is kept for data).
  const said = runMuxl(wasm, workDir, ['catalog', '/w/input.mp4']);
  const catalog = parseCatalog(`${said.stdout}\n${said.stderr}`);
  if (!catalog.some((t) => t.kind === 'video')) {
    throw new Error('MUXL found no video track it can use. HEVC (H.265) is not supported: convert the clip to H.264 with ffmpeg first.');
  }
  runMuxl(wasm, workDir, ['segment', '/w/input.mp4', '--flat', '/w/flat.mp4']);
  runMuxl(wasm, workDir, ['unwrap', '/w/flat.mp4', '--dir', '/w/segments']);

  const flat = fs.readFileSync(path.join(workDir, 'flat.mp4'));
  const segRoot = path.join(workDir, 'segments');
  const trackDirs = fs.readdirSync(segRoot).filter((d) => /^track\d+$/.test(d));
  const tracks = [];
  for (const dir of trackDirs) {
    const init = fs.readFileSync(path.join(segRoot, dir, 'init.mp4'));
    const info = readInit(init);
    const cat = catalog.find((t) => t.trackId === info.trackId);
    if (!cat) throw new Error(`track ${info.trackId} is not in MUXL's catalog`);
    const names = fs.readdirSync(path.join(segRoot, dir)).filter((n) => /^segment_\d+\.m4s$/.test(n)).sort();
    const segments = names.map((n) => {
      const bytes = fs.readFileSync(path.join(segRoot, dir, n));
      const t = readSegment(bytes);
      if (t.trackId !== info.trackId) throw new Error(`${dir}/${n} belongs to track ${t.trackId}`);
      return { name: n, bytes, start: t.firstDecodeTime / info.timescale, duration: t.duration / info.timescale, samples: t.samples };
    });
    tracks.push({ ...cat, timescale: info.timescale, init, segments });
  }
  tracks.sort((a, b) => a.trackId - b.trackId);

  // GoP order: for each GoP, each track's segment by track id. The flat MP4's body is exactly that; its header is
  // what comes before.
  const gops = Math.max(...tracks.map((t) => t.segments.length));
  for (const t of tracks) {
    if (t.segments.length !== gops) throw new Error(`track ${t.trackId} has ${t.segments.length} segments, not ${gops}`);
  }
  const body = [];
  for (let g = 0; g < gops; g++) for (const t of tracks) body.push(t.segments[g].bytes);
  const bodyLength = body.reduce((n, b) => n + b.length, 0);
  const header = flat.subarray(0, flat.length - bodyLength);
  let at = header.length;
  for (const b of body) {
    if (!flat.subarray(at, at + b.length).equals(b)) throw new Error('the flat MP4 is not its header plus the segments in GoP order');
    at += b.length;
  }
  return { catalog, tracks, header: Buffer.from(header), flat, gops };
}

/** Write <dir>\media\ and index.json; returns the index. */
async function writeMedia(result, dir, sourceName) {
  const mediaDir = path.join(dir, 'media');
  fs.rmSync(mediaDir, { recursive: true, force: true });
  fs.mkdirSync(mediaDir, { recursive: true });
  const write = async (rel, bytes) => {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), bytes);
    return fileEntry(bytes, rel);
  };
  const index = {
    muxl: 1,
    about: 'MUXL media for a cafe.thunderbird.video.track record: each track as an init segment plus canonical segments (one per GoP). header.mp4 followed by the segments in GoP order (for each GoP, every track by track id) is exactly MUXL\'s flat MP4. Each file is a blob of the record; cid is its address.',
    source: sourceName,
    gops: result.gops,
    duration: 0,
    ...(result.signed ? { signed: 's2pa' } : {}),
    header: await write('media/header.mp4', result.header),
    flat: await fileEntry(result.flat, null),
    tracks: [],
  };
  delete index.flat.path;
  const usedKinds = new Set();
  for (const t of result.tracks) {
    const folder = usedKinds.has(t.kind) ? `${t.kind}${t.trackId}` : t.kind;
    usedKinds.add(t.kind);
    const container = t.kind === 'video' ? 'video/mp4' : 'audio/mp4';
    const track = {
      kind: t.kind,
      trackId: t.trackId,
      codec: t.codec,
      detail: t.detail,
      mime: `${container}; codecs="${t.codec}"`,
      timescale: t.timescale,
      init: await write(`media/${folder}/init.mp4`, t.init),
      segments: [],
    };
    for (const s of t.segments) {
      const entry = await write(`media/${folder}/${s.name}`, s.bytes);
      track.segments.push({ ...entry, start: round6(s.start), duration: round6(s.duration), samples: s.samples });
      index.duration = Math.max(index.duration, round6(s.start + s.duration));
    }
    index.tracks.push(track);
  }
  fs.writeFileSync(path.join(mediaDir, 'index.json'), JSON.stringify(index, null, 2) + '\n');
  return index;
}

function ffmpeg(args) {
  const r = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args], { encoding: 'utf8' });
  if (r.error) throw new Error(`could not run ffmpeg (${r.error.code || r.error.message}); is it installed and on the path?`);
  if (r.status !== 0) throw new Error(`ffmpeg failed: ${r.stderr.trim()}`);
}

/** The poster (the first frame) and the card picture (the frame at cardAt), both 960 x 540 JPEG. */
export function pictureArgs(clip, dir, cardAt) {
  const common = ['-frames:v', '1', '-map_metadata', '-1', '-fflags', '+bitexact', '-flags:v', '+bitexact', '-vf', 'scale=960:540'];
  return [
    ['-ss', '0', '-i', clip, ...common, '-q:v', '6', path.join(dir, 'poster.jpg')],
    ['-ss', String(cardAt), '-i', clip, ...common, '-q:v', '4', path.join(dir, 'card.jpg')],
  ];
}

function filesUnder(dir, base = dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...filesUnder(p, base));
    else out.push(path.relative(base, p));
  }
  return out.sort();
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const dir = videoDir(opts.name);
  const v = readVideoJson(dir);
  if (!fs.existsSync(v.clipPath)) throw new Error(`no clip at ${v.clipPath} (video.json's "clip")`);
  if (!fs.existsSync(opts.wasm)) throw new Error(`no muxl.wasm at ${opts.wasm} (C:\\thunderbird-cafe\\s2pa-muxl\\go\\muxl.wasm, or name it with --wasm)`);
  const work = path.join(REPO, 'work', opts.name);
  // MUXL on the clip, then (for a signed video) the signed pieces in place of its own, with their header.
  const make = async (workDir) => {
    const result = await muxClip(v.clipPath, opts.wasm, workDir);
    if (v.signedPath) {
      result.signed = useSignedPieces(result, v.signedPath);
      headerForPieces(result, opts.wasm, workDir);
    }
    return result;
  };

  if (opts.check) {
    const dirs = [];
    for (const run of ['check-1', 'check-2']) {
      const result = await make(path.join(work, run, 'muxl'));
      await writeMedia(result, path.join(work, run, 'out'), path.basename(v.clipPath));
      dirs.push(path.join(work, run, 'out'));
    }
    const a = filesUnder(dirs[0]);
    const b = filesUnder(dirs[1]);
    const differ = a.length !== b.length || a.some((f, i) => f !== b[i] || !fs.readFileSync(path.join(dirs[0], f)).equals(fs.readFileSync(path.join(dirs[1], f))));
    console.log(differ ? 'DIFFERENT: two runs of MUXL did not give the same files.' : `Identical: two runs of MUXL gave the same ${a.length} files, byte for byte.`);
    process.exitCode = differ ? 1 : 0;
    return;
  }

  const result = await make(path.join(work, 'muxl'));
  const index = await writeMedia(result, dir, path.basename(v.clipPath));
  for (const args of pictureArgs(v.clipPath, dir, v.cardAt)) ffmpeg(args);

  const kb = (n) => `${Math.round(n / 1024)} KB`;
  console.log(`MUXL: ${result.catalog.map((t) => `${t.kind} ${t.codec} ${t.detail}`).join('; ')}`);
  if (result.signed) console.log(`Signed (S2PA): all ${result.signed.pieces} pieces are this clip's own with a C2PA box in front (${result.signed.boxBytes[0]} to ${result.signed.boxBytes[1]} bytes); the header made for them.`);
  console.log(`${index.gops} pieces per track, ${index.duration.toFixed(2)} s. Flat MP4 ${(index.flat.bytes / 1048576).toFixed(2)} MB = header ${kb(index.header.bytes)} + the pieces.`);
  let over = 0;
  for (const t of index.tracks) {
    const sizes = t.segments.map((s) => s.bytes);
    over += sizes.filter((b) => b > MAX_PIECE_BYTES).length;
    console.log(`  ${t.kind}: init ${t.init.bytes} bytes; ${sizes.length} pieces, ${kb(Math.min(...sizes))} to ${kb(Math.max(...sizes))} (${(sizes.reduce((a, b) => a + b, 0) / 1048576).toFixed(2)} MB)`);
  }
  console.log(`  index.json ${kb(fs.statSync(path.join(dir, 'media', 'index.json')).size)}; poster.jpg ${kb(fs.statSync(path.join(dir, 'poster.jpg')).size)}; card.jpg ${kb(fs.statSync(path.join(dir, 'card.jpg')).size)} (the frame at ${v.cardAt} s)`);
  if (over) console.log(`WARNING: ${over} piece${over === 1 ? ' is' : 's are'} over 1 MB; the publish script won't send them. Encode lighter, or with shorter pieces.`);
  console.log(`Wrote videos\\${opts.name}\\media\\, poster.jpg and card.jpg.`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    console.error(e.message);
    process.exitCode = 1;
  });
}
