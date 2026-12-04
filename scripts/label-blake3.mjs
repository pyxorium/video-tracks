// Adds each file's BLAKE3 to an existing video's media\index.json (the BLAKE3 round, claude/muxl-blake3-round-notes.md,
// B2 and B3). The pieces themselves are untouched: their sha-256 CIDs, their blobs on the PDS and the S2PA signatures
// inside them stay as they are; only index.json changes (one new blob for the record). make-media.mjs writes the same
// labels for every video it makes from now on, so a video made again gives the same index.json, byte for byte.
// Node 22, no packages. Run in C:\thunderbird-cafe\video-tracks:
//
//   node scripts/label-blake3.mjs doodle-oop --dry-run    check every file and say what would change; write nothing
//   node scripts/label-blake3.mjs doodle-oop              add the labels (a copy of the old index.json goes to backups\)
//
// Before writing it checks every file index.json lists (header, inits, pieces) against its line's size and sha-256,
// and that header.mp4 and the pieces join into the flat MP4 the line names; any difference stops it with nothing
// written. A line that already has a blake3 must be right, or it stops too. Then: publish-video.mjs updates the record.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cidFromDigest, hex, sha256 } from './lib/cid.js';
import { blake3Hex } from './lib/blake3.js';
import { REPO, videoDir } from './make-media.mjs';

const BACKUP_DIR = path.join(REPO, 'backups');

/** A line with its blake3 in place: after sha256, before cid (as make-media.mjs writes it); everything else kept. */
function withLabel(line, label) {
  const out = {};
  for (const [k, v] of Object.entries(line)) {
    if (k === 'blake3') continue;
    if (k === 'cid') out.blake3 = label;
    out[k] = v;
  }
  if (!('blake3' in out)) out.blake3 = label;
  return out;
}

/**
 * index (parsed index.json) and readFile(relPath) → Uint8Array. Returns { index, added, kept }: a new index with every
 * line labelled. Throws (nothing to write) if any file isn't the one its line names.
 */
export async function labelIndex(index, readFile) {
  if (!index || index.muxl !== 1 || !index.header || !index.flat || !Array.isArray(index.tracks)) throw new Error("index.json isn't MUXL's (no muxl: 1, header, flat and tracks). Nothing was written.");
  let added = 0, kept = 0;
  const label = async (line, bytes, name) => {
    if (bytes.length !== line.bytes) throw new Error(`${name} is ${bytes.length} bytes, but index.json says ${line.bytes}. Nothing was written.`);
    const digest = await sha256(bytes);
    if (hex(digest) !== line.sha256 || cidFromDigest(digest) !== line.cid) throw new Error(`${name} isn't the file index.json lists (its sha-256 differs). Nothing was written.`);
    const b3 = blake3Hex(bytes);
    if (line.blake3 !== undefined) {
      if (line.blake3 !== b3) throw new Error(`${name}'s blake3 in index.json is wrong (${line.blake3}, the file's is ${b3}). Nothing was written.`);
      kept++;
    } else added++;
    return withLabel(line, b3);
  };
  const read = (rel) => {
    if (typeof rel !== 'string' || !/^[a-z0-9_/.-]+$/.test(rel) || rel.includes('..')) throw new Error(`index.json lists a file this script won't read: ${rel}`);
    try { return readFile(rel); } catch { throw new Error(`${rel.replaceAll('/', '\\')} is missing. Nothing was written.`); }
  };
  const out = { ...index };
  const header = read(index.header.path);
  out.header = await label(index.header, header, index.header.path);
  out.tracks = [];
  const pieces = new Map();
  for (const t of index.tracks) {
    const track = { ...t, init: await label(t.init, read(t.init.path), t.init.path), segments: [] };
    for (const s of t.segments) {
      const bytes = read(s.path);
      pieces.set(s.path, bytes);
      track.segments.push(await label(s, bytes, s.path));
    }
    out.tracks.push(track);
  }
  // The flat MP4 is never a file of its own: header.mp4 and the pieces in GoP order (for each GoP, every track).
  const parts = [header];
  for (let g = 0; g < index.gops; g++) for (const t of index.tracks) parts.push(pieces.get(t.segments[g].path));
  out.flat = await label(index.flat, Buffer.concat(parts), 'the flat MP4 (header.mp4 and the pieces joined)');
  return { index: out, added, kept };
}

/** The index without its blake3 labels: what it was before (to show nothing else changed). */
export function withoutLabels(v) {
  if (Array.isArray(v)) return v.map(withoutLabels);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).filter(([k]) => k !== 'blake3').map(([k, x]) => [k, withoutLabels(x)]));
  return v;
}

export const indexText = (index) => JSON.stringify(index, null, 2) + '\n';

export async function runLabel({ name, dryRun = false, log = console.log, dir = videoDir(name), backupDir = BACKUP_DIR, now = () => new Date() }) {
  const file = path.join(dir, 'media', 'index.json');
  if (!fs.existsSync(file)) throw new Error(`There is no videos\\${name}\\media\\index.json: run make-media.mjs ${name} first. Nothing was written.`);
  const before = fs.readFileSync(file);
  const index = JSON.parse(before.toString('utf8'));
  const { index: labelled, added, kept } = await labelIndex(index, (rel) => new Uint8Array(fs.readFileSync(path.join(dir, rel))));
  const after = Buffer.from(indexText(labelled));
  if (indexText(index) !== before.toString('utf8')) {
    throw new Error("index.json isn't laid out as make-media.mjs writes it (two-space JSON with a final newline), so this script won't rewrite it. Nothing was written.");
  }
  const files = 1 + index.tracks.reduce((n, t) => n + 1 + t.segments.length, 0);
  const cidOf = async (b) => cidFromDigest(await sha256(b));
  log(`\nvideos\\${name}\\media\\index.json: ${files} files checked against their lines (size and sha-256), and the flat MP4.`);
  if (!added) { log(`Every line already has its BLAKE3 (${kept}). Nothing to change.`); return { changed: false, cid: await cidOf(before) }; }
  log(`${added} line${added === 1 ? '' : 's'} get a blake3${kept ? ` (${kept} already had the right one)` : ''}; nothing else changes.`);
  log(`index.json: ${before.length} -> ${after.length} bytes; its address ${await cidOf(before)} -> ${await cidOf(after)}.`);
  log(`A line now: ${JSON.stringify(labelled.tracks[0].segments[0])}`);
  if (dryRun) { log('\nDry run: nothing was written.'); return { changed: false, index: labelled }; }
  fs.mkdirSync(backupDir, { recursive: true });
  const backup = `index-${name}-${now().toISOString().replace(/[:.]/g, '-')}.json`;
  fs.writeFileSync(path.join(backupDir, backup), before);
  fs.writeFileSync(file, after);
  if (!fs.readFileSync(file).equals(after)) throw new Error('index.json was written but reads back differently. Restore it from backups\\' + backup + '.');
  log(`\nWrote videos\\${name}\\media\\index.json (the old one: backups\\${backup}).`);
  log(`Next: node scripts/publish-video.mjs ${name} --dry-run (it should upload only index.json), then without --dry-run.`);
  return { changed: true, index: labelled, cid: await cidOf(after) };
}

if (process.argv[1] && path.resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase()) {
  const args = process.argv.slice(2);
  const name = args.find((a) => !a.startsWith('--'));
  Promise.resolve()
    .then(() => { if (!name) throw new Error('name the video, e.g. node scripts/label-blake3.mjs doodle-oop --dry-run'); })
    .then(() => runLabel({ name, dryRun: args.includes('--dry-run') }))
    .catch((err) => { console.error(`\n${err.message}`); process.exitCode = 1; });
}
