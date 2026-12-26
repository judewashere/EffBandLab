#!/usr/bin/env python3
"""Stage a self-contained public site separately from the source repository."""
import argparse
import hashlib
import json
from pathlib import Path
import re
import runpy
import tempfile
from zipfile import ZIP_DEFLATED, ZIP_STORED, ZipInfo, ZipFile

ROOT = Path(__file__).resolve().parent.parent
WEB = ROOT / 'Web'
VENDOR = ROOT / 'vendor/codec-sources'
files = runpy.run_path(str(ROOT/'scripts/build-web.py'))['FILES']
libraries = {
    'lame-3.100.tar.gz': 'ddfe36cab873794038ae2c1210557ad34857a4b6bdc515785d1da9e175b1da1e',
    'FFmpeg-60a2818f76dcd1fee3155b1791304af104a0fc1b.tar.gz':
        '50cac4cd224ec15e613b2180e654466a2ee25f86dde77c88228b80cda69f7351',
}
bridge_files = {
    'aac': ['COPYING.LGPLv2.1', 'LICENSE.md', 'MPL-2.0', 'UPSTREAM.md', 'bridge.c'],
    'lame': ['COPYING', 'LICENSE', 'MPL-2.0', 'UPSTREAM.md', 'lame-bridge.c'],
}


def source_hashes():
    return ''.join(sha+'  '+name+'\n' for name, sha in libraries.items()).encode()


def verify_archives(directory):
    for name, sha in libraries.items():
        archive = directory / name
        if archive.is_symlink() or hashlib.sha256(archive.read_bytes()).hexdigest() != sha:
            raise ValueError('Unexpected source archive ' + name)
    if directory == VENDOR and (directory / 'SHA256SUMS').read_bytes() != source_hashes():
        raise ValueError('Stale vendor checksums')


def source_pack(directory, target):
    # Never zip an arbitrary directory. Only official codec archives, notices,
    # their adaptation code and replacement instructions are download assets.
    verify_archives(directory)
    with ZipFile(target, 'w') as output:
        def put(name, data, compression=ZIP_DEFLATED):
            entry = ZipInfo(name)
            entry.external_attr = 0o100644 << 16
            output.writestr(entry, data, compress_type=compression)

        for name in libraries:
            put(name, (directory/name).read_bytes(), ZIP_STORED)
        put('SHA256SUMS', source_hashes())
        put('LICENSE', (ROOT/'LICENSE').read_bytes())
        put('README.md', (ROOT/'docs/CODEC-SOURCE.md').read_bytes())
        for lib, names in bridge_files.items():
            for name in names:
                path = WEB / 'codecs/third-party' / lib / name
                put(path.relative_to(ROOT).as_posix(), path.read_bytes())
        for name in ['wasm.js','encoder.js','aac-data.js','lame-data.js','m4a.js']:
            path = WEB/'codecs'/name
            put(path.relative_to(ROOT).as_posix(), path.read_bytes())
    with ZipFile(target) as check:
        if check.testzip() is not None:
            raise ValueError('Invalid source pack')


def stage(root, directory, *, standalone=False):
    if standalone:
        if root.exists():
            raise ValueError('Choose a new output directory to avoid overwriting files.')
        root.mkdir(parents=True)
        public = root
    else:
        public = sites_output(root)
    allowed = set(files) | {'service-worker.js','codec-source.zip'}
    with ZipFile(ROOT/'dist/EffBandLab-Web.zip') as archive:
        if set(archive.namelist()) != allowed - {'codec-source.zip'} or archive.testzip():
            raise ValueError('Unexpected web archive contents')
        assets = {name:archive.read(name) for name in files}
        for name, data in assets.items():
            if (WEB/name).read_bytes() != data:
                raise ValueError('Rebuild the web archive after changing '+name)
        service = archive.read('service-worker.js')
    link = b'<a id="sourcePack" download="EffBandLab-Codec-Source.zip" href="./codec-source.zip">Codec sources</a>'
    anchor = b'Credits and licenses</a>'
    if assets['index.html'].count(anchor) != 1:
        raise ValueError('Missing credits link')
    assets['index.html'] = assets['index.html'].replace(anchor,anchor+b'\n      '+link)
    tag = hashlib.sha256(service + assets['index.html']).hexdigest()[:16].encode()
    service, n = re.subn(rb"const version = '[0-9a-f]{16}';", b"const version = '"+tag+b"';", service)
    if n != 1:
        raise ValueError('Missing service worker version')
    assets['service-worker.js'] = service
    with tempfile.TemporaryDirectory(dir=root) as work:
        source = Path(work)/'codec-source.zip'
        source_pack(directory,source)
        public.mkdir(exist_ok=True,parents=True)
        source.replace(public/source.name)
    for name, data in assets.items():
        path = public/name
        path.parent.mkdir(exist_ok=True,parents=True)
        path.write_bytes(data)
    if standalone:
        (public/'.nojekyll').touch()
    else:
        sites_build(root)
    print('Staged',len(assets),'studio files and a separately downloadable codec archive. Build',tag.decode())


def sites_output(root):
    if root in (ROOT, WEB) or not (root/'.openai/hosting.json').is_file():
        raise ValueError('Select the dedicated Sites checkout.')
    config = json.loads((root/'.openai/hosting.json').read_bytes())
    if not config.get('project_id') or config.get('static',{}).get('directory') != 'dist':
        raise ValueError('This checkout is not configured as a static site with dist output.')
    public = root/'public'
    allowed = set(files) | {'service-worker.js','codec-source.zip'}
    for path in [public, root/'dist', root/'.gitignore', root/'build.mjs', *public.rglob('*')]:
        if path.is_symlink() or (path.is_file() and path.is_relative_to(public)
                                  and path.relative_to(public).as_posix() not in allowed):
            raise ValueError('Review unrecognized site file '+str(path))
    return public


def sites_build(root):
    (root/'.gitignore').write_text('dist/\n.DS_Store\n')
    (root/'build.mjs').write_text("""import {cpSync, rmSync} from 'node:fs';
const here = name => new URL(name, import.meta.url);
rmSync(here('dist'), {force:true, recursive:true});
cpSync(here('public'), here('dist'), {recursive:true, errorOnExist:true});
""")


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('checkout',type=Path, help='Sites checkout or new directory with --static')
    parser.add_argument('codec_source',type=Path,nargs='?',default=VENDOR)
    parser.add_argument('--static',action='store_true',help='Write a portable site for GitHub Pages or an HTTPS server')
    args = parser.parse_args()
    stage(args.checkout.resolve(),args.codec_source.resolve(),standalone=args.static)
