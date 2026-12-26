#!/usr/bin/env python3
"""Build the two metadata readers with ASan/UBSan and check generated files.

Run python3 validation/check-media-metadata.py with FFmpeg, a C++20 compiler
and its sanitizer runtimes installed. CXX can select a specific compiler.
"""
import os
from pathlib import Path
import runpy
import shlex
import struct
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[1]
CORE = ROOT / "Sources/EffBandLabCore"
fixtures = runpy.run_path(str(ROOT / "Tests/codecs/generate-fixtures.py"))

HARNESS = r"""
#include "effbandlab.h"
#include <cassert>
#include <fstream>
#include <iostream>
#include <iterator>
#include <string>
#include <vector>

int main() {
    ebl_mp3_metadata m{};
    assert(!ebl_mp3_inspect(nullptr, &m) && !ebl_mp3_inspect(nullptr, nullptr));
    assert(!ebl_m4a_is_truncated(nullptr));
    size_t mp3 = 0, m4a = 0;
    std::string path;
    long long expected;
    int rate;
    while (std::cin >> path >> expected >> rate) {
        if (rate == 0) {
            assert(ebl_m4a_is_truncated(path.c_str()) == expected);
            ++m4a;
            continue;
        }
        std::ifstream source(path, std::ios::binary);
        std::vector<char> data((std::istreambuf_iterator<char>(source)), std::istreambuf_iterator<char>());
        assert(data.size() > 2048);
        auto test = [&](size_t size) {
            std::ofstream out("scratch.mp3", std::ios::binary | std::ios::trunc);
            out.write(data.data(), size);
            out.close();
            assert(out);
            ++mp3;
            return ebl_mp3_inspect("scratch.mp3", &m);
        };
        assert(test(data.size()) == 1 && m.pcm_frames == expected && !m.truncated);
        assert(m.sample_rate == rate && m.samples_per_packet == (rate >= 32000 ? 1152 : 576));
        assert(m.pcm_frames == m.packet_count * m.samples_per_packet - m.delay - m.padding);
        for (size_t cut : {1, 128, 1024})
            assert(test(data.size() - cut) == 1 && m.truncated && !m.pcm_frames);
        for (size_t n = 0; n < 300; ++n) {
            test(n);
            assert(!m.pcm_frames);
        }
        data.insert(data.end(), 32, 0);
        assert(!test(data.size()) && !m.pcm_frames && !m.truncated);
    }
    assert(mp3 == 9150 && m4a > 100);
    std::cout << mp3 << " MP3 and " << m4a << " M4A metadata checks passed under ASan and UBSan.\n";
}
"""


def mp3_files():
    for channels in (1, 2):
        source = Path("source.wav")
        fixtures["signal"](source, 48000, channels, 96000 + 137 + 11 * channels)
        for rate in (8000, 11025, 12000, 16000, 22050, 24000, 32000, 44100, 48000):
            for mode in (["vbr", "cbr"] if rate >= 44100 else ["vbr"]):
                out = Path(f"{rate}-{channels}-{mode}.mp3")
                opts = ["-q:a", "2"] if mode == "vbr" else ["-b:a", "320k"]
                fixtures["run"]("ffmpeg", "-nostdin", "-v", "error", "-xerror", "-threads", "1",
                                "-i", source, "-threads", "1", "-ar", rate, "-c:a", "libmp3lame",
                                *opts, "-metadata", "title=Impulse test", out)
                files = [out]
                if mode == "cbr":
                    data = out.read_bytes()
                    if not data.startswith(b"ID3"):
                        raise ValueError("Expected tagged MP3 fixture")
                    length = sum(byte << shift for byte, shift in zip(data[6:10], [21, 14, 7, 0]))
                    body = data[10+length:]
                    prefix = b"ID3\x04\0\0\0\0\x02\x01" + bytes(257)
                    for label, head in [("plain", b""), ("retagged", prefix)]:
                        variation = Path(f"{label}-{out}")
                        variation.write_bytes(head + body)
                        files.append(variation)
                for file in files:
                    pcm, _ = fixtures["pcm"](file)
                    yield file, len(pcm) // channels, rate


def box(kind, size, wide=False):
    return struct.pack(">I4sQ", 1, kind, size) if wide else struct.pack(">I4s", size, kind)


def m4a_cases():
    for wide in (False, True):
        overhead = 16 if wide else 8
        ftyp = box(b"ftyp", overhead + 12, wide) + b"M4A " + bytes(4) + b"isom"
        free = box(b"free", 8)
        for first, last in [(b"moov", b"mdat"), (b"mdat", b"moov")]:
            start = ftyp + free + box(first, overhead + 20, wide) + bytes(20)
            end = box(last, overhead + 64, wide) + bytes(64)
            yield start + end, 0
            for n in range(len(end)):
                # At least 8 header bytes are needed to identify the short atom.
                yield start + end[:n], int(n >= 8)
            yield start + box(last, 0) + bytes(17), 0
            yield start + box(last, 4, wide), 0
            yield start + end + bytes(7), 0
            yield start + box(b"abcd", 4096, wide), 0
            yield box(last, 4096, wide), 0
            yield start + box(last, 2**64 - 1, True), 1
            yield ftyp + free * 4096 + box(last, 4096), 0


def verify():
    Path("check.cpp").write_text(HARNESS)
    compiler = shlex.split(os.environ.get("CXX", "clang++"))
    env = os.environ.copy()
    xcode = Path("/Applications/Xcode.app/Contents/Developer")
    if sys.platform == "darwin" and xcode.exists() and "CXX" not in env:
        env.setdefault("DEVELOPER_DIR", str(xcode))
        compiler = ["xcrun", "clang++"]
    subprocess.run([*compiler, "-std=c++20", "-Wall", "-Wextra", "-Wpedantic", "-Werror", "-g", "-O1",
                    "-fsanitize=address,undefined", "-fno-sanitize-recover=all", "-I", CORE / "include",
                    "check.cpp", CORE / "src/mp3_metadata.cpp", CORE / "src/m4a_metadata.cpp", "-o", "check"],
                   check=True, env=env, timeout=90)
    manifest = list(mp3_files())
    for i, (data, expected) in enumerate(m4a_cases()):
        atom = Path(f"box-{i}.m4a")
        atom.write_bytes(data)
        manifest.append((atom, expected, 0))
    text = "".join(f"{file} {expected} {rate}\n" for file, expected, rate in manifest)
    subprocess.run(["./check"], check=True, text=True, input=text, env=env, timeout=60)


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as directory:
        os.chdir(directory)
        try:
            verify()
        finally:
            os.chdir(ROOT)
