// Extract only the published, hash-pinned WASM resources and their notices.
// No dependency installation, network requests or execution of package scripts.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(fileURLToPath(import.meta.url));
const check = process.argv.includes('--check');
const folder = process.argv.slice(2).find(arg => arg !== '--check');
const version = '1.66.0';
const packages = [
  {
    name: 'mp3', module: 'lame',
    integrity: 'Co1ChvNYWdjCAVCbbWRVu1PdpY8A7M85wVypc2rpKV3IFWzc/Y2C211BeAgMrk6rTi9DvluI0KuwxIEfAtFSlg==',
    wasm: '8cdb32adfc0fbf02bf530e1510c26d8f461d00ab763b76aa04e9df8db8563f6f',
    files: {'src/lame-bridge.c': 'lame-bridge.c', 'licenses/lame/LICENSE': 'LICENSE',
            'licenses/lame/COPYING': 'COPYING'}
  }, {
    name: 'aac', module: 'aac',
    integrity: '46RM06RQGIqC+HQI30e2HR2JTgk6dzyD/ybD23E6zuc7R22/x1XIQHghJDkfKnHF72ztJBZxNbt/NncH7SrvYQ==',
    wasm: '023cd419e4cf6d95ca3342f0d5b5e0ee3678bef3c393bc1bf7a8fa94f2a33b0f',
    files: {'src/bridge.c': 'bridge.c', 'licenses/ffmpeg/LICENSE.md': 'LICENSE.md',
            'licenses/ffmpeg/COPYING.LGPLv2.1': 'COPYING.LGPLv2.1'}
  }
];
function output(name, contents) {
  const file = join(root, name);
  if (check) {
    if (!readFileSync(file).equals(Buffer.from(contents))) throw Error('Generated file differs: ' + file);
  } else {
    mkdirSync(dirname(file), {recursive: true});
    writeFileSync(file, contents);
  }
}
function archive(entry) {
  const hex = Buffer.from(entry.integrity, 'base64').toString('hex');
  const filename = 'mediabunny-' + entry.name + '-encoder-' + version + '.tgz';
  const file = folder ? resolve(folder, filename)
    : join(execFileSync('npm', ['config', 'get', 'cache'], {encoding: 'utf8'}).trim(),
           '_cacache/content-v2/sha512', hex.slice(0, 2), hex.slice(2, 4), hex.slice(4));
  const bytes = readFileSync(file);
  if (createHash('sha512').update(bytes).digest('base64') !== entry.integrity)
    throw Error('Unexpected npm tarball checksum: ' + filename);
  return name => execFileSync('tar', ['-xOzf', '-', 'package/' + name],
                             {input: bytes, maxBuffer: 4 * 1024 * 1024});
}

for (const entry of packages) {
  const read = archive(entry);
  const pkg = JSON.parse(read('package.json'));
  if (pkg.name !== '@mediabunny/' + entry.name + '-encoder' || pkg.version !== version)
    throw Error('Unexpected package');
  // Emscripten's single-file build uses a JavaScript byte string. Decode it
  // as data only, without evaluating the generated glue or altering the WASM.
  const src = read('dist/modules/build/' + entry.module + '.js').toString('utf8');
  const marker = "return binaryDecode('";
  const start = src.indexOf(marker) + marker.length;
  const end = src.indexOf("'); }\n", start);
  if (start < marker.length || end < start) throw Error('Missing WASM resource');
  const literal = src.slice(start, end).replace(/\\([rn'\\])/g, (_, c) => c === 'r' ? '\r' : c === 'n' ? '\n' : c);
  const binary = Buffer.from(literal, 'latin1');
  if (createHash('sha256').update(binary).digest('hex') !== entry.wasm || !WebAssembly.validate(binary))
    throw Error('Incorrect WASM resource: ' + entry.name);
  output(entry.module + '-data.js',
         '// Unmodified WASM from ' + pkg.name + '@' + version + '.\n' +
         '// See third-party/' + entry.module + '/ and README.md for licenses, sources and build details.\n' +
         'export const ' + entry.module + 'Data = \'' + binary.toString('base64') + '\';\n');
  for (const [file, dest] of Object.entries({...entry.files, LICENSE: 'MPL-2.0', 'README.md': 'UPSTREAM.md'}))
    output('third-party/' + entry.module + '/' + dest, read(file));
  console.log((check ? 'Verified ' : 'Extracted ') + pkg.name + ' ' + version + ' WASM SHA-256 ' + entry.wasm);
}
