// Cache the app shell only. No user-selected file or generated audio is cached.
// The web packaging script derives the build identifier from all runtime files.
const version = 'development';
const prefix = 'effbandlab-' + self.registration.scope + '-';
const cacheName = prefix + version;
const assets = [
  './index.html', './style.css', './app.js', './visuals.js', './audio.js', './presets.js', './bandlab.js', './bandlab-link.js', './demo/dream.flac',
  './mixer/surf.flac', './mixer.js', './rack.js', './recorder.js', './engine/recording.js', './engine/layers.js',
  './engine/live.js', './engine/live-resample.js', './live.js', './engine/sampler.js', './sampler.js', './sample-wave.js',
  './engine/stem-archive.js', './stem-import.js',
  './engine/checksum.js', './engine/stems.js', './stems.js', './guide.js',
  './session.css', './arrange.css', './engine/tempo.js', './tempo.js', './engine/arrange.js', './arrange.js',
  './engine/project.js', './engine/recovery.js', './backups.js',
  './manifest.webmanifest', './icon-192.png', './icon-180.png', './icon-512.png',
  './engine/index.js', './engine/worker.js', './engine/runtime.js', './engine/media-info.js',
  './engine/wav-reader.js', './engine/wav-writer.js', './engine/aiff-reader.js', './engine/effbandlab.wasm',
  './codecs/encoder.js', './codecs/m4a.js', './codecs/wasm.js', './codecs/alac-reader.js',
  './codecs/m4a-edit.js', './codecs/lame-data.js', './codecs/aac-data.js', './codec-notices.txt'
].map(s => new URL(s, self.registration.scope).href);
// Some static hosts redirect index.html to the directory. Cache the final
// URL directly so the browser can use it for a manual-redirect navigation.
const home = self.registration.scope;
const canonical = url => url === assets[0] ? home : url;
self.addEventListener('install', event => event.waitUntil((async () => {
  const cache = await caches.open(cacheName);
  await cache.addAll(assets.map(url => new Request(canonical(url), {cache: 'reload'})));
  // All imported code is eagerly loaded. Replace the cache for the next
  // navigation without reloading an active edit or touching a user's audio.
  await self.skipWaiting();
})()));
self.addEventListener('activate', event => event.waitUntil((async () => {
  for (const name of await caches.keys()) {
    if (name.startsWith(prefix) && name !== cacheName) await caches.delete(name);
  }
  await self.clients.claim();
})()));
self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET' || version === 'development') return;
  const url = canonical(request.url);
  if (url !== home && !assets.includes(url)) return;
  event.respondWith((async () => {
    const cache = await caches.open(cacheName);
    return await cache.match(url) || fetch(request);
  })());
});
