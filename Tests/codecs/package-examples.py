#!/usr/bin/env python3
"""Verify and package the exact Swift workflow test outputs for listening checks."""
import argparse
import csv
import hashlib
import io
import json
import math
from pathlib import Path
import re
import runpy
import tempfile
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED

HERE = Path(__file__).resolve().parent
TOOLS = runpy.run_path(str(HERE / 'generate-fixtures.py'))
meter = runpy.run_path(str(HERE.parents[1] / 'validation/compare-meters.py'))['external']
run, pcm, require = TOOLS['run'], TOOLS['pcm'], TOOLS['require']
FILES = {
    'Master.wav': 'pcm_s24le',
    'Master-MP3.mp3': 'mp3',
    'Master-AAC.m4a': 'aac',
    'Master-ALAC.m4a': 'alac',
}
NOTE = """EffBandLab codec check

These four copies of a 12-second test signal contain filtered stereo noise.
They have the same reference match, controls, duration and sample rate.
Start at a comfortable playback level.

The studio loaded an MP3 source, matched an AAC reference, then exported
the completed master at 44.1 kHz while Original and Match level were enabled.
The controls affect preview only. The reference WAV is dithered 24-bit PCM.
The Apple Lossless file decodes to the same 24-bit samples as the WAV.
The MP3 and AAC encoders are lossy. AAC targets 256 kbps and its average
depends on the audio. Playback level and peaks may differ after encoding.

Measurements.csv reports the actual files. The durations and samples come
from FFmpeg decoding. Apple afinfo checks packet counts on macOS.
The decoded PCM checksum uses stereo interleaved little-endian Float32.
"""


VOICE_NOTE = """A Dream Within a Dream

Start with Original.wav or choose Try vocal demo in EffBandLab.
Under Profile, open My presets. Import Shoreline-Voice.effbandlab.json and
recall it (Apply on the web). Choose Match level and alternate Original
and Master. Listen for the centered voice and the width of the water.
Change a setting and save a new preset to keep both versions.

The Master files are real exports of that preset at 44.1 kHz. Their names
identify the codec. Master.wav and Master-ALAC.m4a decode to identical
24-bit PCM. Measurements.csv compares the four master files to one another.
Playback levels can differ between Original and the exported master files.

Edgar Allan Poe read by Kristin Hughes. Edited excerpts of LibriVox take 10.
https://librivox.org/a-dream-within-a-dream-by-edgar-allan-poe/
https://librivox.org/pages/public-domain/
Stereo water from Vagues et Sternes by Denis Chardonnet (CC0 1.0).
https://commons.wikimedia.org/wiki/File:DenisChardonnet_-_Vagues_et_Sternes.ogg
Two excerpts were cut and mixed with the field recording for EffBandLab.
The edit adds stereo delays and reverberation, with the opening kept dry.
"""


def voice_files(folder, stage):
    root = HERE.parents[1]
    preset = root / 'docs/Shoreline-Voice.effbandlab.json'
    require(json.loads(preset.read_bytes()) == json.loads((folder / 'preset.json').read_bytes()),
            'Preset changed between import and export')
    sample = root / 'Web/demo/dream.flac'
    wav = stage / 'A-Dream-Within-a-Dream.wav'
    mp3 = wav.with_suffix('.mp3')
    run('ffmpeg', '-v', 'error', '-n', '-i', sample, '-map_metadata', '-1', '-bitexact', '-c:a', 'pcm_s16le', wav)
    require(pcm(sample)[1] == pcm(wav)[1], 'Demo FLAC and WAV differ')
    run('ffmpeg', '-v', 'error', '-n', '-i', wav, '-codec:a', 'libmp3lame', '-q:a', '2', mp3)
    require(len(pcm(mp3)[0]) == 2 * 44100 * 24, 'Listening MP3 length differs')
    (stage / preset.name).write_bytes(preset.read_bytes())
    return {'Original.wav': wav.read_bytes(), preset.name: preset.read_bytes()}


def verify(folder, archive, *, vocal=False):
    duration = 24 if vocal else 12
    frames = 44100 * duration
    prefix = 'EffBandLab Vocal Demo/' if vocal else 'EffBandLab Codec Check/'
    data = {}
    records = io.StringIO()
    rows = csv.writer(records, lineterminator='\n')
    rows.writerow(['file', 'codec', 'channels', 'rate_hz', 'decoded_frames', 'duration_s', 'bitrate_bps',
                   'bytes', 'sample_peak_dbfs', 'true_peak_dbtp', 'integrated_lufs',
                   'correlation_with_wav', 'sha256', 'decoded_pcm_sha256'])
    reference = reference_data = None
    for name, codec in FILES.items():
        path = folder / name
        info = json.loads(run('ffprobe', '-v', 'error', '-show_streams', '-of', 'json', path))['streams']
        require(len(info) == 1, name)
        stream = info[0]
        require(stream['codec_name'] == codec and stream['channels'] == 2 and int(stream['sample_rate']) == 44100, name)
        if codec == 'aac':
            require(stream['profile'] == 'LC', name)
        if codec == 'mp3':
            require(abs(int(stream['bit_rate']) - 320000) <= 1000, name)
        if codec != 'pcm_s24le' and Path('/usr/bin/afinfo').is_file():
            result = run('/usr/bin/afinfo', path).decode()
            require(re.search(rf'audio {frames} valid frames\b', result), result)
        samples, decoded = pcm(path)
        require(len(samples) == frames * 2, name)
        if reference is None:
            reference, reference_data = samples, decoded
        if codec == 'alac':
            require(reference_data == decoded, 'ALAC and WAV samples differ')
        power = sum(x*x for x in samples)
        dot = sum(x*y for x, y in zip(samples, reference))
        correlation = dot / math.sqrt(power * sum(x*x for x in reference))
        require(correlation > 0.94, f'{name} waveform or alignment differs')
        peak = 20 * math.log10(max(map(abs, samples)))
        loudness, true_peak = meter(path, 'ffmpeg')
        data[name] = path.read_bytes()
        rows.writerow([name, codec, 2, 44100, len(samples)//2, duration, stream['bit_rate'], len(data[name]),
                       f'{peak:.4f}', f'{true_peak:.3f}', f'{loudness:.3f}', f'{correlation:.8f}',
                       hashlib.sha256(data[name]).hexdigest(),
                       hashlib.sha256(decoded).hexdigest()])
        print(f'{name:<20} {frames:,} stereo frames   {int(stream["bit_rate"])/1000:.1f} kbps   '
              f'peak {true_peak:.3f} dBTP   {loudness:.3f} LUFS   correlation {correlation:.6f}')
    data['Measurements.csv'] = records.getvalue().encode()
    data['Read me.txt'] = (VOICE_NOTE if vocal else NOTE).encode()
    archive.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=archive.parent) as workspace:
        if vocal:
            data.update(voice_files(folder, Path(workspace)))
        new = Path(workspace) / archive.name
        with ZipFile(new, 'w') as z:
            for name, value in sorted(data.items()):
                meta = ZipInfo(prefix + name)
                meta.external_attr = 0o100644 << 16
                z.writestr(meta, value, compress_type=ZIP_DEFLATED)
        with ZipFile(new) as z:
            require(z.testzip() is None, 'Failed sample ZIP readback')
        if vocal:
            for path in Path(workspace).iterdir():
                if path != new:
                    path.replace(archive.parent / path.name)
        new.replace(archive)
    print(archive)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('fixtures', type=Path)
    parser.add_argument('--output', type=Path)
    parser.add_argument('--vocal', action='store_true', help='check and package the vocal demo and preset')
    args = parser.parse_args()
    name = 'EffBandLab-Vocal-Demo.zip' if args.vocal else 'EffBandLab-Codec-Check.zip'
    verify(args.fixtures / ('voice' if args.vocal else 'examples'),
           args.output or HERE.parents[1] / 'dist' / name, vocal=args.vocal)
