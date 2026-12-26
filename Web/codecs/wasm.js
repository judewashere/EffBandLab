// Synchronous bindings for the two published Mediabunny encoder bridges.
// No Emscripten loader site, network, user environment, timers, or file system.
import { lameData } from './lame-data.js';
import { aacData } from './aac-data.js';

function decodeBase64(text) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const map = new Int16Array(128).fill(-1);
  for (let i = 0; i < alphabet.length; ++i) map[alphabet.charCodeAt(i)] = i;
  const bytes = new Uint8Array(text.length / 4 * 3 - (text.endsWith('==') ? 2 : text.endsWith('=') ? 1 : 0));
  let bits = 0, count = 0, at = 0;
  for (let i = 0; i < text.length && at < bytes.length; ++i) {
    const value = map[text.charCodeAt(i)];
    if (!(value >= 0)) throw new Error('Invalid encoder data.');
    bits = (bits << 6) | value;
    count += 6;
    if (count >= 8) {
      count -= 8;
      bytes[at++] = bits >>> count;
    }
  }
  if (at !== bytes.length) throw new Error('Incomplete encoder data.');
  return bytes;
}

let mp3Module, aacModule;

function instantiate(mp3) {
  if (typeof WebAssembly !== 'object') throw new Error('Encoding requires WebAssembly.');
  // Each stream has its own state. Compiled, immutable code can be reused.
  const module = mp3
    ? (mp3Module ??= new WebAssembly.Module(decodeBase64(lameData)))
    : (aacModule ??= new WebAssembly.Module(decodeBase64(aacData)));
  let memory;
  function grow(bytes) {
    if ((bytes >>> 0) > 64 * 1024 * 1024) return 0;
    try {
      const pages = Math.ceil((bytes - memory.buffer.byteLength) / 65536);
      if (pages > 0) memory.grow(pages);
      return 1;
    } catch { return 0; }
  }
  function abort() { throw new Error('The audio encoder stopped unexpectedly.'); }
  // The native bridges encode memory buffers only. Do not expose host I/O.
  const noFile = () => 8; // WASI EBADF
  const denied = () => -1;
  const empty = () => 0;
  function environment(count, size) {
    const data = new DataView(memory.buffer);
    data.setUint32(count, 0, true);
    data.setUint32(size, 0, true);
    return 0;
  }
  function clock(id, precision, p) {
    new DataView(memory.buffer).setBigUint64(p, BigInt(Date.now()) * 1000000n, true);
    return 0;
  }
  // Import and export names are from each package's dist/modules/build/*.js
  // for the pinned binary. Update both mappings when replacing either build.
  const imports = mp3 ? { a: abort, b: noFile, c: grow, d: noFile } : {
    a: denied, b: empty, c: environment, d: Date.now, e: clock,
    f: abort, g: noFile, h: noFile, i: noFile, j: abort, k: empty,
    l: denied, m: grow, n: denied, o: noFile, p: noFile, q: denied
  };
  const e = new WebAssembly.Instance(module, {a: imports}).exports;
  memory = mp3 ? e.e : e.r;
  (mp3 ? e.f : e.s)();
  return e;
}

export function lameEncoder(rate) {
  const e = instantiate(true);
  const handle = e.g(2, rate, 320000);
  if (!handle) throw new Error('Could not initialize the MP3 encoder.');
  const capacity = 8192, maximum = 7200 + capacity * 5 / 4;
  const input = e.l(capacity * 4), output = e.l(maximum);
  if (!input || !output) throw new Error('Insufficient MP3 encoder memory.');
  function copy(n) {
    if (n < 0 || n > maximum) throw new Error('MP3 frame encoding failed.');
    return new Uint8Array(e.e.buffer, output, n).slice();
  }
  return {
    capacity,
    get samples() { return new Int16Array(e.e.buffer, input, capacity * 2); },
    encode(n) { return copy(e.h(handle, input, input + capacity * 2, n, output, maximum)); },
    flush() { return copy(e.i(handle, output, maximum)); },
    close() { e.k(input); e.k(output); e.j(handle); }
  };
}

export function aacEncoder(rate) {
  const e = instantiate(false);
  const handle = e.t(2, rate, 256000);
  if (!handle) throw new Error('Could not initialize the AAC encoder.');
  const capacity = e.v(handle);
  const input = e.y(handle, capacity * 8);
  if (!input || capacity !== 1024) throw new Error('Invalid AAC input frame.');
  const config = new Uint8Array(e.r.buffer, e.w(handle), e.x(handle)).slice();
  return {
    capacity, config,
    get samples() { return new Float32Array(e.r.buffer, input, 2 * capacity); },
    encode(pts) {
      if (e.A(handle, BigInt(pts)) < 0) throw new Error('AAC frame encoding failed.');
    },
    receive() {
      const n = e.B(handle);
      if (n < 0) throw new Error('Could not read the encoded AAC frame.');
      if (!n) return null;
      const bytes = new Uint8Array(e.r.buffer, e.E(handle), n).slice();
      return {bytes, pts: Number(e.F(handle)), duration: e.G(handle)};
    },
    flush() { e.C(handle); },
    close() { e.H(handle); }
  };
}
