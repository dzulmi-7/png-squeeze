// Thin wrapper over @gfx/zopfli (Apache-2.0, dist/libzopfli.js + wasm, vendored):
// synchronous raw-zlib compression once the wasm runtime has initialised.
const z = require('./libzopfli.js');
let ready = false;
const waiting = [];
z.onRuntimeInitialized = () => { ready = true; for (const f of waiting.splice(0)) f(); };

function compressZlib(buf, iterations) {
  const run = () => {
    const ptr = z.allocate(buf, 'i8', z.ALLOC_NORMAL);
    const out = z.createZopfliJsOutput?.() ?? z._createZopfliJsOutput();
    z._compress(ptr, buf.length, out, 1 /* ZLIB */, 0, 0, iterations, 1, 15);
    const p = z._getBuffer(out), n = z._getBufferSize(out);
    const res = Buffer.from(z.HEAPU8.subarray(p, p + n));
    z._deallocate(p); z._deallocate(out); z._deallocate(ptr);
    return res;
  };
  if (!ready) throw new Error('zopfli not ready');
  return run();
}
module.exports = { compressZlib, isReady: () => ready, whenReady: () => new Promise(r => ready ? r() : waiting.push(r)) };
