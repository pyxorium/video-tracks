import test from 'node:test';
import assert from 'node:assert/strict';
import { cidFromDigest, hex, sha256 } from '../scripts/lib/cid.js';
import { rawCid } from '../scripts/lib/raw-cid.js';

test('the raw sha-256 CID of no bytes is the well-known one', async () => {
  const d = await sha256(new Uint8Array(0));
  assert.equal(hex(d), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  assert.equal(cidFromDigest(d), 'bafkreihdwdcefgh4dqkjv67uzcmw7ojee6xedzdetojuzjevtenxquvyku');
});

test('CIDs start bafkrei and change with the bytes', async () => {
  const a = cidFromDigest(await sha256(new TextEncoder().encode('red rocks')));
  const b = cidFromDigest(await sha256(new TextEncoder().encode('red rocks!')));
  assert.match(a, /^bafkrei[a-z2-7]{52}$/);
  assert.notEqual(a, b);
});

test('a digest that is not 32 bytes is refused', () => {
  assert.throws(() => cidFromDigest(new Uint8Array(31)));
});

test('the two copies (the media script\'s and the publish script\'s) give the same address', async () => {
  const bytes = new TextEncoder().encode('Fruits of My Labor');
  assert.equal(await rawCid(bytes), cidFromDigest(await sha256(bytes)));
});
