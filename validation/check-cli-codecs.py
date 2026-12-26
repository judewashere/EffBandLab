#!/usr/bin/env python3
"""Check the CLI's optional local codecs. Usage: python3 validation/check-cli-codecs.py [binary]

The CLI looks for FFmpeg at its documented absolute paths. The measurement
tools ffmpeg and ffprobe must also be available on PATH to this script.
Everything generated here is diagnostic noise or isolated impulses.
"""
import array
import os
from pathlib import Path
import runpy
import struct
import subprocess
import sys
import tempfile
import wave

ROOT = Path(__file__).resolve().parent.parent
BIN = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else ROOT / 'dist/effbandlab'
fixtures = runpy.run_path(str(ROOT / 'Tests/codecs/generate-fixtures.py'))
calls = 0


def run(*args, status=0):
    global calls
    # A restricted PATH must still resolve the documented absolute executable.
    # Private scratch files and FFmpeg environment overrides cannot leak.
    env = dict(os.environ, PATH='/usr/bin:/bin', TMPDIR=str(Path.cwd()), FFREPORT='file=unexpected.log:level=8')
    p = subprocess.run([BIN, *map(str, args)], capture_output=True, text=True, env=env, timeout=60)
    calls += 1
    assert p.returncode == status, (args, status, p.returncode, p.stdout, p.stderr)
    assert not Path('unexpected.log').exists()
    assert not list(Path.cwd().rglob('.effbandlab-*')), 'leftover staging files'
    return p.stderr + p.stdout


def output_size(path, codec, rate, frames):
    path = path.resolve()
    fixtures['inspect'](path, codec, rate, 2, frames, False)
    samples, _ = fixtures['pcm'](path)
    assert len(samples) == 2 * frames, (path, len(samples), frames)


def matrix(folder):
    fixtures['main'](folder, False)
    edits = sorted((folder / 'edits').glob('*.m4a'))
    assert len(edits) == 8
    for edited in edits:
        codec, lead, tail = edited.stem.split('-')
        original = (folder / f'48000-2-{codec}.f32').read_bytes()
        run('render', edited, 'edit.wav', '--bits', 32, '--bypass')
        assert Path('edit.wav').read_bytes()[44:] == original[int(lead)*8:-int(tail)*8], edited
    for rate in (44100, 48000):
        for count in (1, 2):
            base = f'{rate}-{count}'
            for codec, ext in fixtures['CODECS'].items():
                name = f'{base}-{codec}'
                file = folder / f'{name}.{ext}'
                assert 'LUFS' in run('analyze', file)
                run('render', file, 'import.wav', '--bits', 32, '--bypass')
                wav = Path('import.wav').read_bytes()
                assert struct.unpack_from('<HHI', wav, 20) == (3, 2, rate)
                decoded = array.array('f', wav[44:])
                # Compare every frame, including exact unity duplication of mono.
                expected = array.array('f', (folder / f'{name}.f32').read_bytes())
                for side in (0, 1):
                    assert decoded[side::2] == expected[side % count::count], (name, side)
                dest = folder / 'exports' / file.name
                args = ['--m4a-codec', 'alac'] if codec == 'alac' else []
                run('render', folder / f'{base}.wav', dest, '--bypass', *args)
                if codec == 'alac':
                    run('render', folder / f'{base}.wav', 'quantized.wav', '--bits', 24, '--bypass')
                    assert fixtures['pcm'](dest)[1] == fixtures['pcm'](Path('quantized.wav'))[1]
    fixtures['main'](folder, True)


def boundaries():
    # An unadjusted LAME Info tag can report up to 46 extra samples when
    # the true remainder is between 1 and 46 frames of a 1,152-frame block.
    for frames in (1, 46, 47, 48, 1024, 1152, 1153, 1198, 1199, 2304, 2305):
        with wave.open('ticks.wav', 'wb') as f:
            f.setparams((1, 2, 48000, 0, 'NONE', 'PCM'))
            x = [0] * frames
            x[0], x[-1] = 10000, -14000
            f.writeframes(struct.pack(f'<{frames}h', *x))
        for codec, ext in fixtures['CODECS'].items():
            out = Path(f'ticks.{ext}')
            opts = [] if codec == 'mp3' else ['--m4a-codec', codec]
            run('render', 'ticks.wav', out, '--bypass', *opts)
            output_size(out, codec, 48000, frames)
    wav = 'matrix/44100-1.wav'
    for codec, rates in [('mp3', [32000]), ('aac', [32000, 64000, 88200, 96000]),
                         ('alac', [8000, 96000, 384000])]:
        for rate in rates:
            out = Path(f"rate-{rate}.{fixtures['CODECS'][codec]}")
            opts = [] if codec == 'mp3' else ['--m4a-codec', codec]
            run('render', wav, out, '--rate', rate, '--bypass', *opts)
            output_size(out, codec, rate, (88348 * rate + 22050) // 44100)


def errors_and_paths(folder):
    source = folder / '48000-2-mp3.mp3'
    original = source.read_bytes()
    protected = Path('destination.m4a')
    protected.write_bytes(b'existing contents')
    for bad in ('junk.mp3', 'empty.m4a', 'truncated-mp3.mp3', 'truncated-aac.m4a', 'truncated-alac.m4a'):
        run('render', folder / bad, protected, status=1)
    for cut in [1, 1024]:
        Path('partial.mp3').write_bytes(original[:-cut])
        assert 'incomplete' in run('render', 'partial.mp3', protected, status=1)
    for codec in ['aac', 'alac']:
        name = f'48000-2-{codec}.m4a'
        fast = Path('fast.m4a')
        fixtures['run']('ffmpeg', '-nostdin', '-v', 'error', '-y', '-threads', '1',
                        '-i', folder / name, '-map', '0:a:0', '-c:a', 'copy', '-movie_timescale',
                        '48000', '-movflags', '+faststart', fast)
        assert 'LUFS' in run('analyze', fast)
        for file in [folder / name, folder / 'exports' / name, fast]:
            Path('partial.m4a').write_bytes(file.read_bytes()[:-1])
            assert 'incomplete' in run('render', 'partial.m4a', protected, status=1)
    run('render', source, protected, '--bits', 16, status=2)
    run('render', source, protected, '--rate', 192000, status=2)
    run('render', source, protected, '--m4a-codec', 'aac', '--m4a-codec', 'alac', status=2)
    run('render', source, 'absent/failure.mp3', status=1)
    run('render', source, source, status=2)
    os.link(source, 'same.mp3')
    os.symlink('destination.m4a', 'alias.m4a')
    os.symlink('missing.mp3', 'dangling.mp3')
    for name in ('same.mp3', 'alias.m4a', 'dangling.mp3'):
        assert 'overwrite' in run('render', source, name, status=2)
    assert protected.read_bytes() == b'existing contents'
    assert source.read_bytes() == original
    assert not Path('missing.mp3').exists()
    # A failed commit must clean up both the encoded and intermediate files.
    run('render', source, 'x' * 260 + '.m4a', status=1)
    odd = Path("--a 'test'; $TRACK.MP3")
    odd.write_bytes(original)
    dest = Path("--output name;.M4A")
    run('render', '--bypass', '--', odd, dest)
    output_size(dest, 'aac', 48000, 96159)


def matching():
    for rate, codec in [(44100, 'mp3'), (48000, 'alac')]:
        fixtures['signal'](Path('long.wav'), rate, 2, 4 * rate)
        opts = [] if codec == 'mp3' else ['--m4a-codec', 'alac']
        run('render', 'long.wav', 'long.' + fixtures['CODECS'][codec], '--bypass', *opts)
    reference = Path('long.m4a')
    original = reference.read_bytes()
    assert 'overwrite' in run('match', 'long.mp3', reference, reference, status=2)
    assert reference.read_bytes() == original
    assert 'match EQ' in run('match', 'long.mp3', reference, 'matched.m4a', '--rate', 48000)
    output_size(Path('matched.m4a'), 'aac', 48000, 192000)


if __name__ == '__main__':
    if not __debug__:
        raise RuntimeError('Remove -O to enable test assertions.')
    with tempfile.TemporaryDirectory() as d:
        os.chdir(d)
        try:
            matrix(Path('matrix'))
            boundaries()
            errors_and_paths(Path('matrix'))
            matching()
        finally:
            os.chdir(ROOT)
    print(f'Passed {calls} codec CLI checks including timing, matching, error cleanup and overwrite guards.')
