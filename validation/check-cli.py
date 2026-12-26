#!/usr/bin/env python3
"""End-to-end CLI tests using generated stereo noise and local temporary files."""
import hashlib
import os
from pathlib import Path
import random
import re
import struct
import subprocess
import sys
import tempfile
import wave

ROOT = Path(__file__).resolve().parent.parent
BIN = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else ROOT / 'dist/effbandlab'
calls = 0


def run(*args, status=0):
    global calls
    result = subprocess.run([BIN, *map(str, args)], capture_output=True, text=True, timeout=60)
    calls += 1
    assert result.returncode == status, (args, result.returncode, result.stdout, result.stderr)
    return result.stdout if not status else result.stderr + result.stdout


def signal(filename, rate, seconds, seed):
    rng = random.Random(seed)
    buf = bytearray()
    for i in range(rate * seconds):
        a = .04 + .25 * (1 - ((i % rate) / rate) ** .5)
        left = int(a * rng.uniform(-32767, 32767))
        right = int(.6 * left + rng.uniform(-1240, 1240))
        buf.extend(struct.pack('<hh', left, right))
    with wave.open(str(filename), 'wb') as f:
        f.setparams((2, 2, rate, 0, 'NONE', 'not compressed'))
        f.writeframes(buf)
    return buf


def bytes_of(path):
    return Path(path).read_bytes()


def verify():
    assert 'effbandlab render' in run('--help')
    profiles = [line.split()[0] for line in run('profiles').splitlines()]
    assert profiles == ['Universal', 'Fire', 'Clarity', 'Tape', 'Natural', 'Spatial', 'Cinematic', 'Punch']
    source = signal('source.wav', 44100, 4, 3601)
    signal('reference.wav', 48000, 4, 1785)
    before = [bytes_of(name) for name in ('source.wav', 'reference.wav')]
    assert 'LUFS' in run('analyze', 'source.wav')
    output_hashes = set()
    for i, name in enumerate(profiles):
        log = run('render', 'source.wav', 'master.WAV', '--profile', name.lower(), '--intensity', 62,
                  '--input-gain', 12, '--low', -3, '--mid', 1.5, '--high', 1, '--ceiling', -1.5)
        with wave.open('master.WAV', 'rb') as f:
            assert f.getparams()[:4] == (2, 3, 44100, 176400)
        peak = float(re.search(r'master.*true peak ([-\d.]+) dBTP', log)[1])
        assert peak <= -1.5
        output_hashes.add(hashlib.sha256(bytes_of('master.WAV')).digest())
    assert len(output_hashes) == len(profiles)
    run('render', 'source.wav', 'dry.wave', '--bypass', '--bits', 32)
    floats = bytes_of('dry.wave')
    assert struct.unpack_from('<HHI', floats, 20) == (3, 2, 44100)
    assert len(floats) == 44 + len(source) * 2
    for (expected,), (actual,) in zip(struct.iter_unpack('<h', source), struct.iter_unpack('<f', floats[44:])):
        assert expected / 32768 == actual
    run('render', 'source.wav', 'master.flac', '--rate', 48000)
    assert bytes_of('master.flac')[:4] == b'fLaC'
    assert 'integrated' in run('analyze', 'master.flac')
    run('render', 'source.wav', 'converted.wav', '--rate', 48000)
    run('render', 'master.flac', 'dry-flac.wav', '--bits', 32, '--bypass')
    run('render', 'converted.wav', 'dry-wav.wav', '--bits', 32, '--bypass')
    assert bytes_of('dry-flac.wav') == bytes_of('dry-wav.wav')
    assert 'match EQ' in run('match', 'master.flac', 'reference.wav', 'matched.wav',
                             '--rate', 44100, '--bits', 16, '--amount', .8)
    with wave.open('matched.wav', 'rb') as f:
        assert f.getparams()[:4] == (2, 2, 44100, 176400)
    Path('--example.wav').write_bytes(before[0])
    run('analyze', '--', '--example.wav')
    os.link('source.wav', 'same.wav')
    os.symlink('source.wav', 'alias.wav')
    for output in ('source.wav', 'same.wav', 'alias.wav'):
        assert 'overwrite' in run('render', 'source.wav', output, status=2)
    assert 'overwrite' in run('match', 'source.wav', 'reference.wav', 'reference.wav', status=2)
    for flag, value in [('--profile', 'absent'), ('--intensity', 101), ('--ceiling', 1),
                        ('--rate', 7999), ('--rate', 44100.1), ('--rate', 'NaN'), ('--bits', '24x'),
                        ('--bits', 8), ('--input-gain', float('inf')), ('--low', -7), ('--high', -6.1),
                        ('--mid', 7), ('--amount', .5), ('--unknown', 1)]:
        run('render', 'source.wav', 'bad.wav', flag, value, status=2)
    run('render', 'source.wav', 'bad.flac', '--bits', 16, status=2)
    run('render', 'source.wav', 'bad.ogg', status=2)
    run('render', 'source.wav', 'bad.m4a', '--m4a-codec', 'other', status=2)
    run('render', 'source.wav', 'bad.wav', '--m4a-codec', 'alac', status=2)
    run('render', 'source.wav', 'bad.m4a', '--m4a-codec', 'alac', '--bits', 16, status=2)
    run('render', 'source.wav', 'bad.mp3', '--bits', 24, status=2)
    run('render', 'source.wav', 'bad.mp3', '--rate', 96000, status=2)
    run('match', 'source.wav', 'reference.wav', 'bad.wav', '--amount', -1, status=2)
    run('match', 'source.wav', 'reference.wav', 'bad.wav', '--bypass', status=2)
    run('render', 'missing.wav', 'bad.wav', status=1)
    run('render', 'source.wav', 'missing/bad.wav', status=1)
    Path('broken.wav').write_bytes(b'RIFF' + b'\xff' * 40)
    Path('broken.flac').write_bytes(bytes_of('master.flac')[:-100])
    run('analyze', 'broken.wav', status=1)
    run('analyze', 'broken.flac', status=1)
    assert [bytes_of(name) for name in ('source.wav', 'reference.wav')] == before
    assert not list(Path().glob('bad.*'))
    print(f'Passed {calls} command invocations, all eight profiles, {len(source) // 2:,} exact float bypass samples,')
    print('44.1/48 kHz resampling, WAV/FLAC agreement, reference matching and error handling.')


if __name__ == '__main__':
    if not __debug__:
        raise RuntimeError('Remove -O to enable test assertions.')
    with tempfile.TemporaryDirectory() as directory:
        os.chdir(directory)
        try:
            verify()
        finally:
            os.chdir(ROOT)
