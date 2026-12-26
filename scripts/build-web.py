#!/usr/bin/env python3
"""Package the local WebAssembly studio. Only Python's standard library is needed."""
import base64
import hashlib
import json
import posixpath
import re
import sys
import tempfile
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

ROOT = Path(__file__).resolve().parent.parent
WEB, DIST = ROOT / 'Web', ROOT / 'dist'
NATIVE = ROOT / 'Sources/EffBandLabStudio/Resources/Codecs'
FILES = (
    'index.html', 'style.css', 'app.js', 'audio.js', 'visuals.js', 'presets.js', 'bandlab.js', 'bandlab-link.js', 'demo/dream.flac',
    'mixer/surf.flac', 'mixer.js', 'rack.js', 'recorder.js', 'engine/recording.js', 'engine/layers.js',
    'engine/live.js', 'engine/live-resample.js', 'live.js', 'engine/sampler.js', 'sampler.js', 'sample-wave.js',
    'engine/stem-archive.js', 'stem-import.js',
    'engine/checksum.js', 'engine/stems.js', 'stems.js', 'guide.js',
    'session.css', 'arrange.css', 'engine/tempo.js', 'tempo.js', 'engine/arrange.js', 'arrange.js',
    'engine/project.js', 'engine/recovery.js', 'backups.js',
    'manifest.webmanifest', 'icon-180.png', 'icon-192.png', 'icon-512.png',
    'engine/index.js', 'engine/worker.js', 'engine/runtime.js', 'engine/media-info.js',
    'engine/wav-reader.js', 'engine/wav-writer.js', 'engine/aiff-reader.js', 'engine/effbandlab.wasm',
    'codecs/encoder.js', 'codecs/m4a.js', 'codecs/wasm.js', 'codecs/alac-reader.js',
    'codecs/m4a-edit.js', 'codecs/lame-data.js', 'codecs/aac-data.js', 'codec-notices.txt',
)
IMPORT = re.compile(r"^import \{ ([\w, ]+) \} from '([^']+)';$", re.M)
EXPORT = re.compile(r'^export ((?:async )?(?:function|const|class) (\w+))', re.M)


def read(name):
    if name not in FILES:
        raise ValueError(f"Unexpected file {name}")
    return (WEB / name).read_text(encoding='utf-8')


def encoded(name):
    return base64.b64encode((WEB / name).read_bytes()).decode('ascii')


def once(source, old, new):
    if source.count(old) != 1:
        raise ValueError(f'Expected one occurrence of {old!r}')
    return source.replace(old, new)


def bundle(entry):
    """Resolve the project's static named imports. Wrap each module in its own scope."""
    modules, output = {}, ["'use strict';"]

    def include(name):
        if name in modules:
            return modules[name]
        source = read(name)
        if name == 'audio.js':
            for audio in ['demo/dream.flac', 'mixer/surf.flac']:
                start = source.index("  const response = await fetch(new URL('./" + audio + "'")
                end = source.index('\n}', start)
                code = ("  const data = '" + encoded(audio) + "';\n"
                        "  const bytes = Uint8Array.fromBase64 ? Uint8Array.fromBase64(data) :\n"
                        "    Uint8Array.from(atob(data), c => c.charCodeAt(0));\n"
                        "  return new Blob([bytes], {type: 'audio/flac'});")
                source = source[:start] + code + source[end:]
        if name == 'engine/index.js':
            start = source.index('  const response = await fetch(')
            end = source.index('  const module = await WebAssembly.compile', start)
            code = "  const bytes = Uint8Array.from(atob('" + encoded('engine/effbandlab.wasm') + "'), c => c.charCodeAt(0)).buffer;\n"
            source = source[:start] + code + source[end:]
            worker = json.dumps(bundle('engine/worker.js'))
            source = once(source, "  const worker = new Worker(new URL('./worker.js', import.meta.url), {",
                          "  const blobURL = URL.createObjectURL(new Blob([" + worker +
                          "], {type: 'text/javascript'}));\n  const worker = new Worker(blobURL, {")
            source = once(source, "type: 'module', name: 'EffBandLab mastering'", "name: 'EffBandLab mastering'")
            source = once(source, '    worker.terminate();', '    worker.terminate();\n    URL.revokeObjectURL(blobURL);')
            source = once(source, "    await request({ op: 'init', bytes });",
                          "    await request({ op: 'init', bytes });\n    URL.revokeObjectURL(blobURL);")
        if name == 'app.js':
            start = source.index("    if (['https:', 'http:'].includes(location.protocol)")
            end = source.index('\n  } catch (error)', start)
            source = source[:start] + source[end:]

        def require(match):
            dep = posixpath.normpath(posixpath.join(posixpath.dirname(name), match[2]))
            return 'const { ' + match[1] + ' } = ' + include(dep) + ';'

        source = IMPORT.sub(require, source)
        exports = [match[2] for match in EXPORT.finditer(source)]
        source = EXPORT.sub(r'\1', source)
        if re.search(r'^(?:import|export)\b|import\.meta', source, re.M):
            raise ValueError(f'Unexpected module syntax in {name}')
        key = 'mod' + str(len(modules))
        modules[name] = key
        output.append(f'// {name}\nconst {key} = (() => {{\n{source}\nreturn {{ ' +
                      ', '.join(exports) + ' };\n})();\n')
        return key

    main = include(entry)
    if entry == 'bandlab.js':
        output.append('Object.assign(globalThis, ' + main + ');')
    if entry == 'codecs/encoder.js':
        reader = include('codecs/alac-reader.js')
        output.append('globalThis.createEncoder = ' + main + '.createEncoder;')
        output.append('globalThis.decodePlainAlac = ' + reader + '.decodePlainAlac;')
    return '\n'.join(output)


def codec_resources():
    """Build a single script for JavaScriptCore. Keep the notices accessible offline."""
    notices = ['EffBandLab credits and licenses\n',
               'The license below covers original EffBandLab code and documentation.',
               'The audio and bundled encoders have separate terms and credits below.\n',
               (ROOT / 'LICENSE').read_text(encoding='utf-8'),
               'A Dream Within a Dream, vocal demo',
               'Edgar Allan Poe read by Kristin Hughes. Edited excerpts of LibriVox recording 10.',
               'https://librivox.org/a-dream-within-a-dream-by-edgar-allan-poe/',
               'https://librivox.org/pages/public-domain/',
               'Stereo surf from Vagues et Sternes by Denis Chardonnet, CC0 1.0.',
               'https://commons.wikimedia.org/wiki/File:DenisChardonnet_-_Vagues_et_Sternes.ogg',
               'https://creativecommons.org/publicdomain/zero/1.0/',
               'Edited, balanced and mixed with stereo vocal delays and reverb for EffBandLab.\n',
               'Audio codec acknowledgments\n',
               'MP3 encoding uses LAME 3.100, https://lame.sourceforge.io/',
               'AAC encoding uses FFmpeg, https://ffmpeg.org/',
               'Both WebAssembly builds and their C bridges come from Mediabunny 1.66.0.',
               'https://github.com/Vanilagy/mediabunny\n',
               'The following notices and source files are supplied by their respective projects.']
    base = WEB / 'codecs/third-party'
    for path in sorted(base.glob('*/*')):
        if path.is_file() and not path.name.startswith('.'):
            notices += ['\n----- ' + str(path.relative_to(base)) + ' -----\n', path.read_text(encoding='utf-8')]
    NATIVE.mkdir(parents=True, exist_ok=True)
    notice = '\n'.join(notices).encode('utf-8')
    for path, data in [(WEB / 'codec-notices.txt', notice), (NATIVE / 'ThirdPartyNotices.txt', notice),
                       (NATIVE / 'BandLabImport.js', bundle('bandlab.js').encode('utf-8')),
                       (NATIVE / 'EffBandLabCodecs.js', bundle('codecs/encoder.js').encode('utf-8'))]:
        if not path.exists() or path.read_bytes() != data:
            path.write_bytes(data)


def single_page():
    html = read('index.html')
    for stylesheet in ('style.css', 'session.css', 'arrange.css'):
        html = once(html, f'<link rel="stylesheet" href="./{stylesheet}">', '<style>\n' + read(stylesheet) + '</style>')
    html = once(html, '<link rel="manifest" href="./manifest.webmanifest">', '')
    html = once(html, './codec-notices.txt', 'data:text/plain;charset=utf-8;base64,' + encoded('codec-notices.txt'))
    for size in [180, 192]:
        name = f'icon-{size}.png'
        html = once(html, './' + name, 'data:image/png;base64,' + encoded(name))
    script = bundle('app.js').replace('</script', r'<\/script')
    # A classic script works from a local file without a server or module fetch.
    html = re.sub(r'<script id="source-note">.*?</script>', '', html, flags=re.S)
    html = once(html, '<script type="module" src="./app.js"></script>',
                '<script id="offline">\n' + script + '</script>')
    if 'src="./' in html or 'href="./' in html or 'fetch(' in script.replace('await fetch(endpoint, {', '', 1):
        raise RuntimeError('The offline edition has an unexpected dependency.')
    return html.encode('utf-8')


def package():
    DIST.mkdir(exist_ok=True)
    assets = {name: (WEB / name).read_bytes() for name in FILES}
    service = (WEB / 'service-worker.js').read_text(encoding='utf-8')
    cached = set(re.findall(r"'[.]/([^']+)'", service))
    if cached != set(assets):
        raise ValueError(f'Incorrect cache list: {cached ^ set(assets)}')
    digest = hashlib.sha256(service.encode())
    for name, data in assets.items():
        digest.update(name.encode() + b'\0' + data)
    build = digest.hexdigest()[:16]
    service = once(service, "const version = 'development';", f"const version = '{build}';")
    assets['service-worker.js'] = service.encode()
    with tempfile.TemporaryDirectory(dir=DIST) as folder:
        page = Path(folder) / 'EffBandLab.html'
        archive = Path(folder) / 'EffBandLab-Web.zip'
        page.write_bytes(single_page())
        with ZipFile(archive, 'w') as zipfile:
            for name, data in sorted(assets.items()):
                info = ZipInfo(name)
                info.external_attr = 0o100644 << 16
                zipfile.writestr(info, data, compress_type=ZIP_DEFLATED, compresslevel=9)
        with ZipFile(archive) as zipped:
            assert zipped.testzip() is None
            for name, data in assets.items():
                assert zipped.read(name) == data
        for output in (page, archive):
            print(f'{output.name}  {output.stat().st_size:,} bytes  web build {build}')
            output.replace(DIST / output.name)


if __name__ == '__main__':
    if sys.argv[1:] not in ([], ['--apple-only']):
        sys.exit('Usage: build-web.py [--apple-only]')
    codec_resources()
    if len(sys.argv) == 1:
        package()
