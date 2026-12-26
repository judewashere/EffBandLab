#!/usr/bin/env python3
"""Offline checks for the distributable source tree and an optional Git index."""
import argparse
import base64
import hashlib
from pathlib import Path
import re
import runpy
import subprocess
import sys

ROOT = Path(__file__).resolve().parent.parent
PACKAGE = runpy.run_path(str(ROOT / 'scripts/package-source.py'))
WEB = runpy.run_path(str(ROOT / 'scripts/build-web.py'))
# Catch accidental development material. This focused scan does not replace
# review of tracked files, recordings, screenshots or earlier Git history.
PRIVATE = [
    rb'/(?:Users|home)/[^/\s]+/', rb'/private/(?:var|tmp)/', rb'[A-Za-z]:\\Users\\[^\\\s]+\\',
    rb'-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----', rb'\b(?:gh[pousr]_|github_pat_)[A-Za-z0-9_]{25,}\b',
    rb'\b(?:sk-proj-|xox[baprs]-)[A-Za-z0-9_-]{20,}', rb'(?i)https?://[^\s/:@]+:[^\s/@]{3,}@',
    rb'\bDEVELOPMENT_TEAM\s*=\s*"?[A-Z0-9]{10}\b',
]


def require(ok, message):
    if not ok:
        raise ValueError(message)


def check_resources():
    credit = (ROOT / 'Web/codec-notices.txt').read_bytes()
    license_text = (ROOT / 'LICENSE').read_bytes()
    require(len(license_text) > 500 and license_text in credit, 'Check project license in notices')
    resources = ROOT / 'Sources/EffBandLabStudio/Resources/Codecs'
    require(hashlib.sha256((resources / 'GitHub_Invertocat_White.png').read_bytes()).hexdigest() ==
            '0d4c235fef9efec54174a7c005fc0fe0ce2d63d35c21898ab5148587111397a9', 'Verify GitHub mark')
    for file, expected in [('ThirdPartyNotices.txt', credit),
                           ('BandLabImport.js', WEB['bundle']('bandlab.js').encode()),
                           ('EffBandLabCodecs.js', WEB['bundle']('codecs/encoder.js').encode())]:
        require((resources / file).read_bytes() == expected, 'Regenerate Apple resource ' + file)
    recipe = (ROOT / 'Web/codecs/generate.mjs').read_text(encoding='utf-8')
    pins = dict(re.findall(r"module: '(\w+)',\s+integrity: '[^']+',\s+wasm: '([a-f0-9]{64})'", recipe))
    require(set(pins) == {'lame', 'aac'}, 'Missing encoder version pins')
    for module, digest in pins.items():
        source = (ROOT / 'Web/codecs' / (module + '-data.js')).read_text(encoding='utf-8')
        data = source.partition("Data = '")[2].partition("'")[0]
        require(hashlib.sha256(base64.b64decode(data, validate=True)).hexdigest() == digest,
                'Unexpected encoder bytes in ' + module)
    for path in (ROOT / 'Web/codecs/third-party').glob('*/*'):
        if path.is_file() and not path.name.startswith('.'):
            require(path.read_text(encoding='utf-8').encode() in credit, 'Regenerate credits for ' + path.name)


def check_index(files):
    def git(*args):
        return subprocess.check_output(['git', *args], cwd=ROOT)
    top = Path(git('rev-parse', '--show-toplevel').decode().strip()).resolve()
    require(top == ROOT, 'Use the project as its own Git repository')
    index = {}
    for item in git('ls-files', '--stage', '-z').split(b'\0'):
        if not item:
            continue
        header, name = item.split(b'\t', 1)
        mode, oid, stage = header.split()
        require(stage == b'0' and mode in (b'100644', b'100755'), 'Unexpected index entry')
        index[name.decode('utf-8')] = (mode, oid)
    extra = sorted(index.keys() - files.keys())
    missing = sorted(files.keys() - index.keys())
    require(not extra and not missing, f'Git differs from the source package. Extra {extra!r}, missing {missing!r}')
    paths = ''.join(name + '\n' for name in files).encode('utf-8')
    hashes = subprocess.check_output(['git', 'hash-object', '--no-filters', '--stdin-paths'],
                                     cwd=ROOT, input=paths).splitlines()
    require(len(hashes) == len(files), 'Incomplete Git object list')
    for (name, path), digest in zip(files.items(), hashes):
        mode = b'100755' if path.stat().st_mode & 0o111 else b'100644'
        require(index[name] == (mode, digest), 'Staged content or permissions differ for ' + name)
    print('The Git index matches every packaged path, executable bit and file.')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--git', action='store_true', help='compare the local Git index with the approved source tree')
    args = parser.parse_args()
    files = {}
    folded = set()
    sensitive = [re.compile(item) for item in PRIVATE]
    for item, path in PACKAGE['sources']():
        name = item.split('/', 1)[1]
        require(name.casefold() not in folded and not re.search(r'[\x00-\x1f\\]', name),
                'Ambiguous path in source package')
        folded.add(name.casefold())
        files[name] = path
        require(path.stat().st_size < 50 * 1024 * 1024, 'Check size of ' + name)
        if name in PACKAGE['VENDOR_FILES']:
            continue  # Pinned tarball bytes are checked against the approved hashes.
        data = path.read_bytes()
        require(not any(rule.search(data) for rule in sensitive), 'Review possible local or sensitive data in ' + name)
    check_resources()
    print(f'Checked {len(files)} source files, vendor archives, notices, Apple bundles and encoder hashes.')
    if args.git:
        check_index(files)


if __name__ == '__main__':
    try:
        main()
    except (OSError, ValueError, subprocess.CalledProcessError) as exc:
        sys.exit(str(exc))
