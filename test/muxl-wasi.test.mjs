// Running MUXL: each command in a process of its own, and one that crashes is run again (scripts/lib/muxl-wasi.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { runMuxl } from '../scripts/lib/muxl-wasi.mjs';

const answers = (...rs) => { const calls = []; return { calls, spawn: (cmd, args) => { calls.push(args); return rs[Math.min(calls.length - 1, rs.length - 1)]; } }; };

test('a crash (a segmentation fault) is run again; the second try counts', () => {
  const s = answers({ status: null, signal: 'SIGSEGV', stdout: '', stderr: '' }, { status: 0, signal: null, stdout: 'ok', stderr: 'catalog' });
  const r = runMuxl('muxl.wasm', '/w', ['catalog', '/w/input.mp4'], { spawn: s.spawn });
  assert.equal(r.tries, 2);
  assert.equal(r.stderr, 'catalog');
  assert.equal(s.calls.length, 2);
  assert.deepEqual(s.calls[0].slice(-4), ['muxl.wasm', '/w', 'catalog', '/w/input.mp4']);
});

test("Windows' crash code is run again too", () => {
  const s = answers({ status: 3221225477, signal: null, stdout: '', stderr: '' }, { status: 0, signal: null, stdout: '', stderr: '' });
  assert.equal(runMuxl('m', '/w', ['unwrap'], { spawn: s.spawn }).tries, 2);
});

test("muxl's own error isn't retried, and is shown", () => {
  const s = answers({ status: 1, signal: null, stdout: '', stderr: 'no such file' });
  assert.throws(() => runMuxl('m', '/w', ['segment'], { spawn: s.spawn }), /muxl segment failed \(exit 1\): no such file/);
  assert.equal(s.calls.length, 1);
});

test('three crashes in a row give up', () => {
  const s = answers({ status: null, signal: 'SIGSEGV', stdout: '', stderr: '' });
  assert.throws(() => runMuxl('m', '/w', ['unwrap'], { spawn: s.spawn }), /crashed: SIGSEGV/);
  assert.equal(s.calls.length, 3);
});
