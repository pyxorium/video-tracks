// Run one MUXL command (Streamplace's prebuilt muxl.wasm) in a Node process of its own (muxl-child.mjs).
// After muxl-tile's scripts/lib/muxl-wasi.mjs. The difference: each command gets a fresh process, and one that
// crashes (Node itself, a segmentation fault: seen now and then in the chat's sandbox with this 36 MB clip, Nov 27)
// is run again, up to `tries` times. MUXL makes the same bytes every time, so running it again is safe.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const CHILD = fileURLToPath(new URL('./muxl-child.mjs', import.meta.url));

/** Run one muxl command; returns { code, stdout, stderr, tries }. With stdoutFile, muxl's stdout goes to that file
 *  as bytes instead (for its binary output: metafile, flat-header). */
export function runMuxl(wasmPath, workDir, args, { tries = 3, spawn = spawnSync, stdoutFile = null } = {}) {
  const env = stdoutFile ? { ...process.env, MUXL_STDOUT: stdoutFile } : process.env;
  let last = null;
  for (let attempt = 1; attempt <= tries; attempt++) {
    const r = spawn(process.execPath, ['--no-warnings', CHILD, wasmPath, workDir, ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, env });
    if (r.error) throw new Error(`could not start Node for muxl (${r.error.message})`);
    last = r;
    if (r.status === 0) return { code: 0, stdout: r.stdout || '', stderr: r.stderr || '', tries: attempt };
    // A crash (killed by a signal, or Windows' access-violation code) is tried again; muxl's own error isn't.
    const crashed = r.signal || r.status === 3221225477 || r.status === -1073741819 || r.status === 139 || r.status === 134;
    if (!crashed) break;
  }
  const said = ((last.stderr || '') || (last.stdout || '')).trim();
  throw new Error(`muxl ${args[0]} failed (${last.signal ? `crashed: ${last.signal}` : `exit ${last.status}`}${tries > 1 && (last.signal || last.status > 128) ? `, ${tries} tries` : ''}): ${said}`);
}
