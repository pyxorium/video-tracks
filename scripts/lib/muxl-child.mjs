// One MUXL command in a process of its own (scripts/lib/muxl-wasi.mjs starts it):
//   node --no-warnings scripts/lib/muxl-child.mjs <muxl.wasm> <work folder> <muxl args…>
// Streamplace's prebuilt muxl.wasm (C:\thunderbird-cafe\s2pa-muxl\go\muxl.wasm) under Node's built-in WASI: no Rust,
// no Go. The work folder is visible to muxl as /w. The wasm imports two host functions for S2PA host signing; they're
// stubbed, because nothing here signs. Its exit code is muxl's. With MUXL_STDOUT set (a file path), muxl's stdout is
// written to that file as bytes (metafile and flat-header write binary data there).
import fs from 'node:fs';
import { WASI } from 'node:wasi';

const [wasmPath, dir, ...args] = process.argv.slice(2);
const stdout = process.env.MUXL_STDOUT ? fs.openSync(process.env.MUXL_STDOUT, 'w') : undefined;
const wasi = new WASI({ version: 'preview1', args: ['muxl', ...args], env: {}, preopens: { '/w': dir }, returnOnExit: true, stdout });
const mod = await WebAssembly.compile(fs.readFileSync(wasmPath));
const stub = () => { throw new Error('host signing is not available here'); };
const inst = await WebAssembly.instantiate(mod, { ...wasi.getImportObject(), muxl: { host_sign: stub, host_get_manifest: stub } });
process.exitCode = wasi.start(inst);
if (stdout !== undefined) fs.closeSync(stdout);
