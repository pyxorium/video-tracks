// BLAKE3 (the default hash, 32-byte output), in plain JavaScript so this repo still needs no packages. The BLAKE3
// round (claude/muxl-blake3-round-notes.md, B2): each piece's line in index.json carries its BLAKE3 hash beside its
// sha-256, so anything holding the pieces (an iroh node such as sendme) can be asked for them by what they are.
// Written from the BLAKE3 paper's reference (chunks of 1024 bytes, 64-byte blocks, a binary tree of chaining values);
// checked against the official implementation in test/blake3.test.mjs. Not keyed, not derive_key, no longer outputs.

const IV = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
const PERMUTE = [2, 6, 3, 10, 7, 0, 4, 13, 1, 11, 12, 5, 9, 14, 15, 8];
const CHUNK_START = 1, CHUNK_END = 2, PARENT = 4, ROOT = 8;
const BLOCK = 64, CHUNK = 1024;

const rotr = (x, n) => (x >>> n) | (x << (32 - n));

function g(s, a, b, c, d, x, y) {
  s[a] = (s[a] + s[b] + x) | 0; s[d] = rotr(s[d] ^ s[a], 16);
  s[c] = (s[c] + s[d]) | 0;     s[b] = rotr(s[b] ^ s[c], 12);
  s[a] = (s[a] + s[b] + y) | 0; s[d] = rotr(s[d] ^ s[a], 8);
  s[c] = (s[c] + s[d]) | 0;     s[b] = rotr(s[b] ^ s[c], 7);
}

/** The compression function: 16 words out (the first 8 are the next chaining value). */
function compress(cv, m, counter, blockLen, flags) {
  const s = new Uint32Array(16);
  s.set(cv, 0); s.set(IV.subarray(0, 4), 8);
  s[12] = counter >>> 0; s[13] = Math.floor(counter / 0x100000000) >>> 0; s[14] = blockLen; s[15] = flags;
  let w = Uint32Array.from(m);
  for (let r = 0; r < 7; r++) {
    g(s, 0, 4, 8, 12, w[0], w[1]); g(s, 1, 5, 9, 13, w[2], w[3]); g(s, 2, 6, 10, 14, w[4], w[5]); g(s, 3, 7, 11, 15, w[6], w[7]);
    g(s, 0, 5, 10, 15, w[8], w[9]); g(s, 1, 6, 11, 12, w[10], w[11]); g(s, 2, 7, 8, 13, w[12], w[13]); g(s, 3, 4, 9, 14, w[14], w[15]);
    if (r < 6) w = Uint32Array.from(PERMUTE, (i) => w[i]);
  }
  for (let i = 0; i < 8; i++) { s[i] ^= s[i + 8]; s[i + 8] ^= cv[i]; }
  return s;
}

/** One 64-byte block (zero-padded) as 16 little-endian words. */
function words(bytes, at, len) {
  const block = new Uint8Array(BLOCK);
  block.set(bytes.subarray(at, at + len));
  const dv = new DataView(block.buffer);
  const m = new Uint32Array(16);
  for (let i = 0; i < 16; i++) m[i] = dv.getUint32(i * 4, true);
  return m;
}

/** A chunk's last compression, not yet done (it gets ROOT if the chunk is the whole input). */
function chunkOutput(bytes, start, end, counter) {
  let cv = IV;
  let at = start;
  const blocks = Math.max(1, Math.ceil((end - start) / BLOCK));
  for (let b = 0; b < blocks - 1; b++, at += BLOCK) cv = compress(cv, words(bytes, at, BLOCK), counter, BLOCK, b === 0 ? CHUNK_START : 0).subarray(0, 8);
  const len = end - at;
  return { cv, m: words(bytes, at, len), counter, len, flags: (blocks === 1 ? CHUNK_START : 0) | CHUNK_END };
}

const chainingValue = (o) => compress(o.cv, o.m, o.counter, o.len, o.flags).subarray(0, 8);
const parentOutput = (left, right) => {
  const m = new Uint32Array(16);
  m.set(left, 0); m.set(right, 8);
  return { cv: IV, m, counter: 0, len: BLOCK, flags: PARENT };
};

/** BLAKE3 of some bytes: a 32-byte Uint8Array. */
export function blake3(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const chunks = Math.max(1, Math.ceil(bytes.length / CHUNK));
  const stack = [];
  for (let c = 0; c < chunks - 1; c++) {
    let cv = chainingValue(chunkOutput(bytes, c * CHUNK, (c + 1) * CHUNK, c));
    // Merge finished subtrees: as many as the chunk count so far has trailing zero bits.
    for (let total = c + 1; (total & 1) === 0; total >>= 1) cv = chainingValue(parentOutput(stack.pop(), cv));
    stack.push(cv);
  }
  let out = chunkOutput(bytes, (chunks - 1) * CHUNK, bytes.length, chunks - 1);
  while (stack.length) out = parentOutput(stack.pop(), chainingValue(out));
  const root = compress(out.cv, out.m, 0, out.len, out.flags | ROOT);
  const digest = new Uint8Array(32);
  const dv = new DataView(digest.buffer);
  for (let i = 0; i < 8; i++) dv.setUint32(i * 4, root[i], true);
  return digest;
}

/** BLAKE3 as lower-case hex, the form iroh and sendme show (and index.json's "blake3"). */
export function blake3Hex(input) {
  return Array.from(blake3(input), (b) => b.toString(16).padStart(2, '0')).join('');
}
