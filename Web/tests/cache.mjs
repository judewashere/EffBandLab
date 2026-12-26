// Verify the published service worker and hosted ZIP without opening a network port.
import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';

const archive = fileURLToPath(new URL('../../dist/EffBandLab-Web.zip', import.meta.url));
const dir = mkdtempSync(join(tmpdir(), 'effbandlab-hosted-'));
try {
  execFileSync('python3', ['-m', 'zipfile', '-e', archive, dir]);
  const script = readFileSync(join(dir, 'service-worker.js'), 'utf8');
  const version = /const version = '([0-9a-f]{16})'/.exec(script)[1];
  const scope = 'https://localhost.invalid/studio/';
  const prefix = 'effbandlab-' + scope + '-';
  const handlers = {}, entries = new Map(), removed = [];
  let claimed = false, updated = false;
  const self = {
    registration: {scope},
    async skipWaiting() { assert(entries.size > 0); updated = true; },
    addEventListener(event, handler) { handlers[event] = handler; },
    clients: { async claim() { claimed = true; } }
  };
  const cache = {
    async addAll(files) {
      for (const file of files) {
        assert.equal(file.cache, 'reload');
        assert.ok(file.url.startsWith(scope));
        assert.notEqual(file.url, scope + 'index.html', 'avoid a redirect during navigation');
        const name = file.url === scope ? 'index.html' : file.url.slice(scope.length);
        assert.ok(name && !name.includes('..'));
        const data = readFileSync(join(dir, name));
        entries.set(file.url, data);
      }
    },
    async match(url) { return entries.get(url); }
  };
  const caches = {
    async open(name) { assert.equal(name, prefix + version); return cache; },
    async keys() { return [prefix + 'old', prefix + version, 'other', 'effbandlab-another-site-123']; },
    async delete(key) { removed.push(key); }
  };
  const fetch = () => { throw new Error('Unexpected network request'); };
  runInNewContext(script, {self, URL, Request, caches, fetch});
  for (const name of ['install', 'activate']) {
    let pending;
    handlers[name]({waitUntil(value) { pending = value; }});
    await pending;
  }
  assert.ok(claimed && updated);
  assert.deepEqual(removed, [prefix + 'old']);
  const files = readdirSync(dir, {recursive: true, withFileTypes: true}).filter(e => e.isFile());
  assert.equal(entries.size + 1, files.length);
  assert.ok(!files.some(f => /\.(cpp|hpp|mjs|swift)$/.test(f.name)));
  assert.deepEqual([...entries.keys()].filter(url => /\.(wav|flac|aiff?|mp3|m4a)$/i.test(url)),
    [scope + 'demo/dream.flac', scope + 'mixer/surf.flac']);
  assert.deepEqual(entries.get(scope + 'mixer/surf.flac'), readFileSync(new URL('../mixer/surf.flac', import.meta.url)));
  assert.deepEqual(entries.get(scope + 'demo/dream.flac'), readFileSync(new URL('../demo/dream.flac', import.meta.url)));
  function route(url, method = 'GET') {
    let pending;
    handlers.fetch({request: {url, method}, respondWith(task) { pending = task; }});
    return pending;
  }
  for (const [url, data] of entries) {
    assert.deepEqual(await route(url), data);
    assert.equal(route(url, 'POST'), undefined);
    assert.equal(route(url + '?other'), undefined);
  }
  const index = await route(scope);
  assert.deepEqual(index, entries.get(scope));
  assert.deepEqual(await route(scope + 'index.html'),index);
  const base = new URL(scope);
  for (const match of index.toString().matchAll(/(?:src|href)="(\.\/[^"#]+)"/g))
    assert.ok(entries.has(new URL(match[1], base).href), 'Missing ' + match[1]);
  for (const [url, data] of entries) {
    if (!url.endsWith('.js')) continue;
    for (const m of data.toString().matchAll(/(?:from |new URL\()'(\.\.?\/[^']+)'/g))
      assert.ok(entries.has(new URL(m[1], url).href), 'Missing ' + m[1]);
  }
  for (const other of ['blob:local-user-track', 'file:///mix.wav', scope + 'recording.wav', scope + 'demo/other.flac',
                        'https://www.bandlab.com/api/v1.3/effect-presets/example',
                        'https://github.com/judewashere/EffBandLab', 'https://buymeacoffee.com/judealxnder', 'https://effbandlab.lol/',
                        'https://effbandlab.nuttypitch64.chatgpt.site/',
                        scope + 'codec-source.zip', scope + 'voice.eblproj', 'https://unrelated.invalid/studio/engine/index.js']) {
    assert.equal(route(other), undefined);
  }
  console.log('Packaged service worker ' + version + ' verified with ' + entries.size +
    ' exact local assets, a nested install scope, no cached user files and scoped upgrade cleanup.');
} finally {
  rmSync(dir, {recursive: true, force: true});
}
