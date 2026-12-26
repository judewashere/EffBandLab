#!/usr/bin/env python3
"""Generate diagnostic fixtures and verify the app's files independently.

Run from the project root with FFmpeg and ffprobe on PATH.

    export EBL_CODEC_FIXTURES="$(mktemp -d)"
    python3 Tests/codecs/generate-fixtures.py "$EBL_CODEC_FIXTURES"
    swift test -j 2 --filter CompressedAudioTests
    python3 Tests/codecs/generate-fixtures.py "$EBL_CODEC_FIXTURES" --verify-exports

The generated files contain only deterministic noise and isolated impulses.
Export checks decode the app's own encoder output with FFmpeg. On hosts
without system decoders, import checks also exercise the FFmpeg fallback.
"""
import argparse
import array
from fractions import Fraction
import json
import math
from pathlib import Path
import random
import shutil
import subprocess
import sys
import wave

CODECS = {"mp3": "mp3", "aac": "m4a", "alac": "m4a"}
SCALE = 1 << 23
EDGE = 1024


def require(condition, reason):
    if not condition:
        raise ValueError(reason)


def run(*args):
    return subprocess.check_output([str(a) for a in args], timeout=30, stdin=subprocess.DEVNULL)


def pcm(path):
    data = run("ffmpeg", "-nostdin", "-v", "error", "-xerror", "-threads", "1", "-i", path,
               "-map", "0:a:0", "-threads", "1", "-c:a", "pcm_f32le", "-f", "f32le", "-")
    y = array.array("f")
    y.frombytes(data)
    if sys.byteorder != "little":
        y.byteswap()
    require(y and all(map(math.isfinite, y)), f"Invalid decoded samples in {path.name}")
    return y, data


def signal(path, rate, channels, n):
    """24-bit source with nonzero low bits and unequal channel histories."""
    rng = random.Random(1979 + rate + channels)
    samples = []
    for side in range(channels):
        y, a, b = [], 0.0, 0.0
        for _ in range(n):
            noise = rng.uniform(-1, 1)
            a += 0.25 * (noise - a)
            b += 0.18 * (a - b)
            y.append(0.29 * b + 0.02 * a)
        # Beginning, both 32 Ki-frame boundaries and very end of the clip.
        # A missing partial packet or a channel swap moves a large peak.
        for index, center in enumerate((19 + 43*side, 32765 + 13*side,
                                        65541 + 17*side, n-20-43*side)):
            for j in range(-12, 13):
                y[center+j] += (-1 if (side+index) % 2 else 1)*0.63*(1-(j/13)**2)**2
        samples.append([round(x*SCALE) for x in y])
    with wave.open(str(path), "wb") as f:
        f.setparams((channels, 3, rate, 0, "NONE", "PCM"))
        f.writeframes(b"".join(x.to_bytes(3, "little", signed=True) for frame in zip(*samples) for x in frame))


def encode(source, path, codec, rate, channels, *, pns=True):
    # Exercise tagged VBR and CBR MP3. The AAC fixtures use the MP4 timebase
    # of the source to preserve the exact frame count in the edit list.
    options = {
        "mp3": ["-c:a", "libmp3lame", *(["-q:a","2"] if channels == 1 else ["-b:a","320k"])],
        "aac": ["-c:a", "aac", "-profile:a","aac_low", "-b:a", "160k" if channels == 1 else "256k"],
        "alac": ["-c:a","alac","-sample_fmt","s32p"],
    }[codec]
    if codec == "aac":
        options += ["-aac_pns", "1" if pns else "0"]
    if codec != "mp3":
        options += ["-movie_timescale", str(rate)]
    run("ffmpeg", "-nostdin", "-v", "error", "-xerror", "-threads", "1", "-i", source,
        "-map", "0:a:0", *options, "-threads", "1", "-metadata", "title=Diagnostic impulses", path)


def inspect(path, codec, rate, channels, n, exported):
    meta = json.loads(run("ffprobe", "-v", "error", "-show_entries",
        "stream=codec_name,codec_type,profile,sample_rate,channels,duration_ts,time_base,bit_rate,bits_per_raw_sample:format=format_name",
        "-of", "json", path))
    tracks = [s for s in meta["streams"] if s["codec_type"] == "audio"]
    require(len(tracks) == 1, path.name)
    s = tracks[0]
    types = meta["format"]["format_name"].split(",")
    require(CODECS[codec] in types and s["codec_name"] == codec, (path.name, types, s))
    require(int(s["sample_rate"]) == rate and int(s["channels"]) == channels, (path.name, s))
    if codec == "alac":
        require(int(s["bits_per_raw_sample"]) == 24, (path.name, s))
    if codec == "aac":
        require(s.get("profile") == "LC", (path.name, s))
    nominal = round(int(s["duration_ts"]) * Fraction(s["time_base"]) * rate)
    require(abs(nominal-n) <= 1, (path.name,"declared frames",nominal,n))
    bitrate = int(s.get("bit_rate", 0))
    if exported and codec == "mp3":
        require(abs(bitrate-320000) <= 1000, (path.name, "expected 320 kbps", bitrate))
    if exported and codec == "aac":
        # AAC's measured average on a short signal can differ from the target.
        require(184000 <= bitrate <= 312000, (path.name, "unexpected AAC average bitrate", bitrate))
    return bitrate


def quality(path, source, samples, src_channels, dst_channels, n, lossless):
    require(len(samples) == dst_channels*n, (path.name,"decoded frames",len(samples)/dst_channels,n))
    maximum = 0.0
    snr = edges = 300.0
    shift = 0
    for channel in range(dst_channels):
        x, y = source[channel % src_channels::src_channels], samples[channel::dst_channels]
        worst = max(abs(a-b) for a,b in zip(x,y))
        maximum = max(maximum, worst)
        def ratio(i,j):
            power = sum(a*a for a in x[i:j])
            error = sum((a-b)**2 for a,b in zip(x[i:j],y[i:j]))
            return 10*math.log10(power/max(error,1e-30))
        snr = min(snr, ratio(0,n))
        for start in (0, 32768-EDGE//2, 65536-EDGE//2, n-EDGE):
            end = start+EDGE
            edges = min(edges, ratio(start,end))
            def peak(data):
                return max(range(start,end), key=lambda j: abs(data[j]))
            shift = max(shift,abs(peak(x)-peak(y)))
    print(f"{path.name:<27} {n:6} frames   worst {maximum:.3g}   "
          f"SNR {snr:5.1f} dB   edges {edges:5.1f} dB   peak shift {shift}")
    if lossless:
        require(maximum <= 1.5/SCALE, (path.name,"24-bit error",maximum))
    else:
        require(snr >= 17 and edges >= 13 and shift <= 4, (path.name,"content mismatch",snr,edges,shift))


def edits(folder):
    """Change presentation in a known sample-clock movie without touching its audio."""
    target = folder / "edits"
    target.mkdir()
    count = 0
    for codec in ("alac", "aac"):
        source = (folder / f"48000-2-{codec}.m4a").read_bytes()
        original = (folder / f"48000-2-{codec}.f32").read_bytes()
        n = len(original) // 8
        variants = [(0, 137), (0, 8192), (256, 137)]
        if codec == "alac":
            variants.extend([(4097, 4096), (44101, 20887)])
        for lead, tail in variants:
            data = bytearray(source)
            length = n - lead - tail
            def replace(tag, offset, before, after):
                require(data.count(tag) == 1, tag)
                index = data.index(tag) + offset
                require(int.from_bytes(data[index:index+4], "big") == before, (codec, tag, before))
                data[index:index+4] = after.to_bytes(4, "big")
            for tag, offset in [(b"mvhd", 20), (b"tkhd", 24), (b"elst", 12)]:
                replace(tag, offset, n, length)
            priming = 1024 if codec == "aac" else 0
            replace(b"elst", 16, priming, lead + priming)
            file = target / f"{codec}-{lead}-{tail}.m4a"
            file.write_bytes(data)
            require(pcm(file)[1] == original[lead*8:(n-tail)*8], f"Edited PCM differs in {file.name}")
            count += 1
    print(f"Verified {count} AAC and ALAC edits against exact original sample ranges")


def main(folder, verify):
    for tool in ("ffmpeg", "ffprobe"):
        require(shutil.which(tool), f"{tool} is required for fixture verification")
    if not verify:
        folder.mkdir(parents=True, exist_ok=True)
        require(not any(folder.iterdir()), "Choose an empty scratch directory for fixture generation")
        (folder/"exports").mkdir()
    for rate in (44100,48000):
        for channels in (1,2):
            name = f"{rate}-{channels}"
            n = rate*2 + 137 + 11*channels
            source = folder / f"{name}.wav"
            if not verify:
                signal(source,rate,channels,n)
            reference,_ = pcm(source)
            require(len(reference)==n*channels, (source.name,"frame count"))
            for codec, ext in CODECS.items():
                target = folder/"exports" if verify else folder
                file = target / f"{name}-{codec}.{ext}"
                if not verify:
                    encode(source,file,codec,rate,channels)
                dst = 2 if verify else channels
                bitrate = inspect(file,codec,rate,dst,n,verify)
                samples, data = pcm(file)
                print(f"{bitrate/1000:6.1f} kbps",end="   ")
                quality(file,reference,samples,channels,dst,n,codec=="alac")
                if not verify:
                    (target / f"{name}-{codec}.f32").write_bytes(data)
                    if codec == "aac":
                        # Keep the normal encoder settings above. Also isolate
                        # the effect of decoder-generated noise on PCM comparisons.
                        direct = target / "direct"
                        direct.mkdir(exist_ok=True)
                        control = direct / file.name
                        encode(source, control, codec, rate, channels, pns=False)
                        inspect(control, codec, rate, channels, n, False)
                        decoded, raw = pcm(control)
                        require(len(decoded) == n * channels, control.name)
                        (direct / f"{name}-aac.f32").write_bytes(raw)
    if not verify:
        edits(folder)
        (folder/"junk.mp3").write_bytes(b"invalid layer 3 data"*80)
        (folder/"empty.m4a").write_bytes(b"")
        for codec,ext in CODECS.items():
            raw = (folder / f"48000-2-{codec}.{ext}").read_bytes()
            (folder / f"truncated-{codec}.{ext}").write_bytes(raw[:48])
    print("Verified 12 independent " + ("application exports" if verify else "encoded input fixtures"))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("folder", type=Path, help="Empty scratch directory or existing fixture directory")
    parser.add_argument("--verify-exports", action="store_true", help="Check the exports created by CompressedAudioTests")
    args = parser.parse_args()
    main(args.folder,args.verify_exports)
