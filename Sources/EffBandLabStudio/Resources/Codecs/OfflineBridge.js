// Transfer only PCM and encoded byte chunks to the private WebKit content world.
// The app never interpolates user data into executable code or passes file URLs.
globalThis.offlineCodec = (() => {
  let encoder, result;
  function samples(text) {
    const raw = atob(text);
    if (!raw.length || raw.length % 4 || raw.length > 131072) throw new Error('Invalid PCM block.');
    const bytes = new Uint8Array(raw.length);
    for (let i = 0; i < bytes.length; ++i) bytes[i] = raw.charCodeAt(i);
    return new Float32Array(bytes.buffer);
  }
  return {
    begin(codec, rate, frames) {
      result = null;
      encoder = globalThis.createEncoder(codec, rate, frames);
      return true;
    },
    push(left, right) {
      encoder.push(samples(left), samples(right));
      return true;
    },
    finish() {
      result = encoder.finish();
      encoder = null;
      return result.byteLength;
    },
    chunk(start) {
      if (!Number.isSafeInteger(start) || start < 0 || start >= result.length) throw new Error('Invalid output offset.');
      let text = '';
      const end = Math.min(start + 196608, result.length);
      for (let i = start; i < end; i += 8192)
        text += String.fromCharCode(...result.subarray(i, Math.min(i + 8192, end)));
      return btoa(text);
    }
  };
})();
