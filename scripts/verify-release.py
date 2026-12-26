#!/usr/bin/env python3
"""Check a local EffBandLab build and optionally write its SHA-256 manifest."""
import argparse
import csv
import hashlib
import io
import json
from pathlib import Path
import plistlib
import runpy
import subprocess
import tempfile
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parent.parent
DIST = ROOT / 'dist'
APP = 'EffBandLab.app'
SAMPLES = 'EffBandLab-Codec-Check.zip'
VOCAL = 'EffBandLab-Vocal-Demo.zip'
DEMO = 'A-Dream-Within-a-Dream'
PRESET = 'Shoreline-Voice.effbandlab.json'
ARCHIVE = 'EffBandLab-macOS.zip'
SOURCE = 'EffBandLab-Source.zip'
CODEC_SOURCE = 'EffBandLab-Codec-Source.zip'
WEB = 'EffBandLab-Web.zip'
PAGE = 'EffBandLab.html'
FILES = [ARCHIVE, SOURCE, CODEC_SOURCE, WEB, PAGE, SAMPLES, VOCAL, DEMO + '.wav', DEMO + '.mp3', PRESET, 'effbandlab']


def require(condition, message):
    if not condition:
        raise ValueError(message)


def sha(data):
    return hashlib.sha256(data).hexdigest()


def capture(*args):
    return subprocess.run(args, check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE).stdout


def contents(archive):
    with ZipFile(DIST / archive) as z:
        names = z.namelist()
        require(len(names) == len(set(names)), f'Duplicate names in {archive}')
        return {name: z.read(name) for name in names if not name.endswith('/')}


def check_binary(path, executable):
    capture('codesign', '--verify', '--deep', '--strict', '--all-architectures', path)
    capture('lipo', executable, '-verify_arch', 'arm64', 'x86_64')
    rows = capture('otool', '-arch', 'all', '-L', executable).decode().splitlines()
    dependencies = [line.strip().split(' (compatibility')[0] for line in rows if line.startswith('\t')]
    require(dependencies and all(p.startswith(('/System/Library/', '/usr/lib/')) for p in dependencies),
            f'Unexpected library in {executable}')
    print(f'Checked both architectures, code signatures and system libraries for {path.name}')


def check_app():
    app = DIST / APP
    files = {p.relative_to(DIST).as_posix(): p.read_bytes() for p in app.rglob('*') if p.is_file()}
    require(files and files == contents(ARCHIVE), 'Application archive differs from dist app')
    with tempfile.TemporaryDirectory() as stage:
        capture('ditto', '-x', '-k', DIST / ARCHIVE, stage)
        restored = Path(stage) / APP
        check_binary(restored, restored / 'Contents/MacOS/EffBandLab')
        info = plistlib.loads((restored / 'Contents/Info.plist').read_bytes())
        require(info['CFBundleIdentifier'] == 'com.effbandlab.studio', 'Wrong app identifier')
        purpose = plistlib.loads((ROOT / 'Apple/Info.plist').read_bytes())['NSMicrophoneUsageDescription']
        require(purpose.strip() and info.get('NSMicrophoneUsageDescription') == purpose,
                'Mac recorder has no usage description')
        project_type = 'com.effbandlab.project'
        require(any(project_type in doc.get('LSItemContentTypes', [])
                    for doc in info.get('CFBundleDocumentTypes', [])),
                'Project backups are missing from the app document types')
        require(any(item.get('UTTypeIdentifier') == project_type
                    and 'eblproj' in item.get('UTTypeTagSpecification', {}).get('public.filename-extension', [])
                    for item in info.get('UTExportedTypeDeclarations', [])),
                'The app must register the .eblproj extension')
        signed = plistlib.loads(capture('codesign', '-d', '--entitlements', '-', '--xml', restored))
        expected = plistlib.loads((ROOT / 'Apple/Local.entitlements').read_bytes())
        require(signed == expected, 'Unexpected local sandbox entitlements')
        require(signed.get('com.apple.security.device.audio-input') is True,
                'Mac recorder has no audio input entitlement')
        resources = restored / 'Contents/Resources/Codecs'
        require((resources.parent / 'demo/dream.flac').read_bytes() == (ROOT / 'Web/demo/dream.flac').read_bytes(),
                'Missing or stale vocal demo in Mac app')
        source = ROOT / 'Sources/EffBandLabStudio/Resources/Codecs'
        for name in ['EffBandLabCodecs.js', 'OfflineBridge.js', 'ThirdPartyNotices.txt', 'BandLabImport.js',
                     'GitHub_Invertocat_White.png']:
            require((resources / name).read_bytes() == (source / name).read_bytes(),
                    f'Stale Apple resource {name}')


def check_web():
    web = runpy.run_path(str(ROOT / 'scripts/build-web.py'))
    require((DIST / PAGE).read_bytes() == web['single_page'](), 'Stale standalone HTML')
    files = contents(WEB)
    service = (ROOT / 'Web/service-worker.js').read_text()
    build = hashlib.sha256(service.encode())
    require(set(files) == set(web['FILES']) | {'service-worker.js'}, 'Unexpected hosted files')
    manifest = json.loads(files['manifest.webmanifest'])
    require(manifest['display'] == 'standalone' and
            manifest['id'] == manifest['start_url'] == manifest['scope'] == './',
            'Unexpected web app launch settings')
    require(all(icon['src'].removeprefix('./') in files for icon in manifest['icons']),
            'Missing installable web app icon')
    controls = [
        'recordHome', 'recordPlayer', 'recordLayer', 'micSource', 'findMics',
        'recordStart', 'recordStop', 'keepTake', 'routeTrack', 'routeMaster',
        'addEffect', 'editInserts', 'showSampler', 'sampleRecord', 'sampleMonitor',
        'addKeys', 'backups', 'saveHere', 'backupAuto', 'downloadBackup', 'openBackup',
        'importStemsHome', 'importStemsLayer', 'stemImport', 'chooseTracks', 'applyTracks',
        'openTempo', 'tempoCount', 'toggleClick', 'showArrange', 'arrange', 'anotherTake',
        'keepAll', 'compTakes', 'openStems', 'layerStems', 'downloadStems', 'showGuide', 'guideDialog',
    ]
    for control in controls:
        require(files['index.html'].count(f'id="{control}"'.encode()) == 1, f'Missing control {control}')
    for url in ('https://github.com/judewashere/EffBandLab', 'https://buymeacoffee.com/judealxnder'):
        require(files['index.html'].count(f'href="{url}"'.encode()) == 1, 'Missing support link ' + url)
        require(url.encode() in (ROOT / 'Sources/EffBandLabStudio/StudioGuide.swift').read_bytes(),
                'Different Apple support link ' + url)
    for name in web['FILES']:
        data = (ROOT / 'Web' / name).read_bytes()
        require(files[name] == data, f'Stale hosted {name}')
        build.update(name.encode() + b'\0' + data)
    tag = build.hexdigest()[:16]
    require(files['service-worker.js'] == service.replace("const version = 'development';",
            f"const version = '{tag}';").encode(), 'Wrong service worker version')
    source = ROOT / 'Sources/EffBandLabStudio/Resources/Codecs'
    require((source / 'BandLabImport.js').read_bytes() == web['bundle']('bandlab.js').encode(),
            'Apple converter differs from browser converter')
    require((source / 'EffBandLabCodecs.js').read_bytes() == web['bundle']('codecs/encoder.js').encode(),
            'Apple codec bundle differs from browser modules')
    require(files['codec-notices.txt'] == (source / 'ThirdPartyNotices.txt').read_bytes(),
            'Codec notices differ')
    require((ROOT / 'LICENSE').read_bytes() in files['codec-notices.txt'], 'Missing project license')
    print(f'Verified offline HTML, {len(files)} hosted files and Apple codec bundle for {tag}')


def check_samples(archive):
    vocal = archive == VOCAL
    prefix = 'EffBandLab Vocal Demo/' if vocal else 'EffBandLab Codec Check/'
    files = contents(archive)
    if vocal:
        require(files[prefix + 'Original.wav'] == (DIST / (DEMO + '.wav')).read_bytes(), 'Vocal WAV differs')
        require(files[prefix + PRESET] == (ROOT / 'docs' / PRESET).read_bytes() == (DIST / PRESET).read_bytes(),
                'Vocal starter preset differs')
    rows = list(csv.DictReader(io.StringIO(files[prefix + 'Measurements.csv'].decode())))
    require(len(rows) == 4 and len(files) == (8 if vocal else 6), 'Incomplete codec samples')
    codecs = {row['codec']: row for row in rows}
    require(set(codecs) == {'aac', 'mp3', 'alac', 'pcm_s24le'}, 'Wrong sample formats')
    for row in rows:
        data = files[prefix + row['file']]
        require(sha(data) == row['sha256'] and len(data) == int(row['bytes']), 'Sample file mismatch')
        frames = '1058400' if vocal else '529200'
        require((row['rate_hz'], row['channels'], row['decoded_frames']) == ('44100', '2', frames),
                'Unexpected duration or rate')
    require(codecs['alac']['decoded_pcm_sha256'] == codecs['pcm_s24le']['decoded_pcm_sha256'],
            'Lossless sample measurements differ')
    print(f'Verified the four master files and their measurement records in {archive}')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--write', action='store_true', help='write SHA256SUMS after verification')
    args = parser.parse_args()
    check_app()
    check_binary(DIST / 'effbandlab', DIST / 'effbandlab')
    check_web()
    check_samples(SAMPLES)
    check_samples(VOCAL)
    source = runpy.run_path(str(ROOT / 'scripts/package-source.py'))
    expected = {name: path.read_bytes() for name, path in source['sources']()}
    require(contents(SOURCE) == expected, 'Source package is stale')
    print(f'Verified {len(expected)} files against the source package')
    codecs = source['CODECS']
    with tempfile.TemporaryDirectory() as stage:
        rebuilt = Path(stage) / CODEC_SOURCE
        codecs['source_pack'](codecs['VENDOR'], rebuilt)
        require(rebuilt.read_bytes() == (DIST / CODEC_SOURCE).read_bytes(), 'Stale codec source package')
    print('Verified the separate codec sources and build instructions')
    manifest = DIST / 'SHA256SUMS'
    data = ''.join(sha((DIST / name).read_bytes()) + '  ' + name + '\n' for name in FILES).encode()
    if args.write:
        with tempfile.TemporaryDirectory(dir=DIST) as stage:
            result = Path(stage) / manifest.name
            result.write_bytes(data)
            result.replace(manifest)
    require(manifest.read_bytes() == data, 'SHA256SUMS differs from the build')
    print(f'Verified SHA-256 records for {len(FILES)} release files')


if __name__ == '__main__':
    main()
