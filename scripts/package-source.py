#!/usr/bin/env python3
"""Make a reproducible archive of just the independent studio and its tests."""
from pathlib import Path
import runpy
import tempfile
from zipfile import ZIP_DEFLATED, ZIP_STORED, ZipFile, ZipInfo

ROOT = Path(__file__).resolve().parent.parent
DIST = ROOT / 'dist'
CODECS = runpy.run_path(str(ROOT / 'scripts/stage-site.py'))
VENDOR_FILES = {'vendor/codec-sources/' + name for name in [*CODECS['libraries'], 'SHA256SUMS']}
TOP = ['.gitignore', '.gitattributes', '.github', 'README.md', 'LICENSE', 'THIRD_PARTY.md',
       'CONTRIBUTING.md', 'SECURITY.md', 'Package.swift', 'project.yml', 'Apple', 'EffBandLab.xcodeproj',
       'Sources', 'Tests', 'Web', 'scripts', 'validation', 'docs', 'vendor']
EXCLUDE = {'.DS_Store', '__pycache__', 'xcuserdata', 'node_modules', '.taste-skill', '.build', '.git',
           '.swiftpm', 'DerivedData', 'private', 'dist', '.openai', '.vercel', '.venv', '.playwright'}
PUBLIC_JSON = {'Apple/Assets.xcassets/AppIcon.appiconset/Contents.json', 'Apple/Assets.xcassets/Contents.json',
               'Web/codecs/package.json', 'Web/engine/package.json', 'Web/package.json', 'Web/tests/package.json',
               'Web/tests/package-lock.json', 'docs/Shoreline-Voice.effbandlab.json'}
ALLOWED = {'.md', '.txt', '.js', '.mjs', '.py', '.sh', '.swift', '.c', '.cpp', '.h', '.hpp',
           '.html', '.css', '.webmanifest', '.json', '.yml', '.csv', '.xcworkspacedata', '.pbxproj',
           '.xcscheme', '.entitlements', '.plist', '.png', '.wasm'}


def sources():
    CODECS['verify_archives'](CODECS['VENDOR'])
    for name in TOP:
        parent = ROOT / name
        if parent.is_symlink():
            raise ValueError(f'Review symlink before packaging {name}')
        if not parent.exists():
            raise FileNotFoundError(name)
        for path in sorted(parent.rglob('*')) if parent.is_dir() else [parent]:
            rel = path.relative_to(ROOT)
            if EXCLUDE.intersection(rel.parts) or path.suffix in ('.pyc', '.xcuserstate'):
                continue
            if path.is_symlink():
                raise ValueError(f'Review symlink before packaging {rel}')
            if not path.is_file():
                continue
            if name == 'vendor' and rel.as_posix() not in VENDOR_FILES:
                raise ValueError(f'Review unexpected vendor file {rel}')
            if path.suffix == '.json' and rel.as_posix() not in PUBLIC_JSON:
                raise ValueError(f'Review unexpected JSON file {rel}')
            if (path.suffix not in ALLOWED and rel.as_posix() not in VENDOR_FILES
                    and rel.as_posix() not in {'Web/demo/dream.flac', 'Web/mixer/surf.flac', '.gitattributes', '.gitignore'}
                    and path.name not in {'COPYING', 'COPYING.LGPLv2.1', 'MPL-2.0', 'LICENSE'}):
                raise ValueError(f'Review unexpected source file {rel}')
            if path.suffix == '.wasm' and rel.as_posix() != 'Web/engine/effbandlab.wasm':
                raise ValueError(f'Unexpected binary {rel}')
            yield 'EffBandLab/' + rel.as_posix(), path


def main():
    DIST.mkdir(exist_ok=True)
    entries = list(sources())
    with tempfile.TemporaryDirectory(dir=DIST) as stage:
        target = Path(stage) / 'EffBandLab-Source.zip'
        with ZipFile(target, 'w') as output:
            for name, path in entries:
                info = ZipInfo(name)
                info.create_system = 3
                info.external_attr = (0o100755 if path.stat().st_mode & 0o111 else 0o100644) << 16
                if path.name.endswith('.tar.gz'):
                    output.writestr(info, path.read_bytes(), compress_type=ZIP_STORED)
                else:
                    output.writestr(info, path.read_bytes(), compress_type=ZIP_DEFLATED, compresslevel=9)
        with ZipFile(target) as result:
            if result.testzip() is not None or len(result.namelist()) != len(entries):
                raise ValueError('Source archive validation failed')
            for name, path in entries:
                if result.read(name) != path.read_bytes():
                    raise ValueError('File changed while packaging ' + name)
        libraries = Path(stage) / 'EffBandLab-Codec-Source.zip'
        CODECS['source_pack'](CODECS['VENDOR'], libraries)
        target.replace(DIST / target.name)
        libraries.replace(DIST / libraries.name)
    print(f'Verified {len(entries)} files in {target.name}')
    print(f'Packaged both upstream archives and the encoder bridges in {libraries.name}')


if __name__ == '__main__':
    main()
