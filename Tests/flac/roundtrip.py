#!/usr/bin/env python3
"""Cross-check native 24-bit FLAC against WAV, FFprobe and FFmpeg.

No dependency is added to the app. These tools are used for verification only.
"""
from pathlib import Path
import ctypes as c
import array
import json
import math
import os
import random
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[2]
CORE = ROOT / "Sources/EffBandLabCore"
FLOATS = c.POINTER(c.c_float)
BLOCK = 4096


def build(folder):
    out = folder / "native"
    option = "-dynamiclib" if sys.platform == "darwin" else "-shared"
    subprocess.run([os.getenv("CXX", "clang++"), "-std=c++20", "-O3", "-fPIC", option,
                    *sorted((CORE / "src").glob("*.cpp")), "-o", out], check=True)
    lib = c.CDLL(str(out))
    lib.ebl_audio_create.argtypes = [FLOATS, FLOATS, c.c_int64, c.c_double]
    lib.ebl_audio_create.restype = c.c_void_p
    lib.ebl_audio_free.argtypes = [c.c_void_p]
    lib.ebl_audio_free.restype = None
    error = [c.c_char_p, c.c_int32]
    lib.ebl_wav_write.argtypes = [c.c_void_p, c.c_char_p, c.c_int32, *error]
    lib.ebl_flac_write.argtypes = [c.c_void_p, c.c_char_p, *error]
    lib.ebl_flac_write_planar.argtypes = [FLOATS, FLOATS, c.c_int64, c.c_double, c.c_char_p, *error]
    lib.ebl_flac_read.argtypes = [c.c_char_p, c.c_int64, c.POINTER(c.c_int32),
                                  c.c_void_p, c.c_void_p, *error]
    lib.ebl_flac_read.restype = c.c_void_p
    lib.ebl_audio_frames.argtypes = [c.c_void_p]
    lib.ebl_audio_frames.restype = c.c_int64
    lib.ebl_audio_sample_rate.argtypes = [c.c_void_p]
    lib.ebl_audio_sample_rate.restype = c.c_double
    lib.ebl_audio_channel.argtypes = [c.c_void_p, c.c_int32]
    lib.ebl_audio_channel.restype = FLOATS
    return lib


def checksum(data, width, polynomial):
    result = 0
    top = 1 << (width - 1)
    mask = 2 * top - 1
    for byte in data:
        result ^= byte << (width - 8)
        for _ in range(8):
            result = ((result << 1) ^ (polynomial if result & top else 0)) & mask
    return result


def verify_frames(path, n, rate):
    probe = json.loads(subprocess.check_output([
        "ffprobe", "-v", "error", "-select_streams", "a:0", "-show_entries",
        "stream=codec_name,sample_rate,channels,duration_ts,bits_per_raw_sample:packet=size,pos,duration",
        "-of", "json", path]))
    meta = probe["streams"][0]
    assert meta["codec_name"] == "flac" and int(meta["sample_rate"]) == rate, meta
    assert int(meta["duration_ts"]) == n and int(meta["bits_per_raw_sample"]) == 24, meta
    assert int(meta["channels"]) == 2
    data = path.read_bytes()
    assert data[:8] == bytes.fromhex("66 4c 61 43 80 00 00 22")
    assert int.from_bytes(data[18:26], "big") == rate << 44 | 1 << 41 | 23 << 36 | n
    assert len(probe["packets"]) == (n + BLOCK - 1) // BLOCK
    offset, modes = 42, set()
    for index, packet in enumerate(probe["packets"]):
        assert int(packet["pos"]) == offset
        size = int(packet["size"])
        frame = data[offset:offset + size]
        offset += size
        assert frame[0:2] == b"\xff\xf8"
        assert frame[3] & 15 == 12
        modes.add(frame[3] >> 4)
        length = min(BLOCK, n - index * BLOCK)
        # FFprobe may omit per-packet timestamps if the rate exists only
        # in STREAMINFO. The actual block length is also decoded below.
        if "duration" in packet:
            assert int(packet["duration"]) == length, packet
        else:
            assert frame[2] & 15 == 0 and rate > 65535 and rate % 10
        assert size <= 6 * length + 24, "Frame grew larger than verbatim plus header"
        # Decode FLAC's extended UTF-8 frame counter independently.
        head = frame[4]
        count = 0
        while head & (128 >> count):
            count += 1
        assert count == 0 or 2 <= count <= 6
        counter = head & (127 >> count)
        for j in range(1, count):
            assert frame[4 + j] & 192 == 128
            counter = (counter << 6) | (frame[4 + j] & 63)
        assert counter == index, (index, counter)
        p = 4 + max(1, count)
        block_code, rate_code = frame[2] >> 4, frame[2] & 15
        if block_code in (6, 7):
            width = block_code - 5
            assert int.from_bytes(frame[p:p + width], "big") + 1 == length
            p += width
        else:
            assert block_code == 12 and length == BLOCK
        if rate_code < 12:
            assert rate == [rate, 88200, 176400, 192000, 8000, 16000, 22050, 24000,
                            32000, 44100, 48000, 96000][rate_code]
            if not rate_code:
                assert rate > 65535 and rate % 10
        else:
            width = {12: 1, 13: 2, 14: 2}[rate_code]
            assert int.from_bytes(frame[p:p + width], "big") * {12: 1000, 13: 1, 14: 10}[rate_code] == rate
            p += width
        assert checksum(frame[:p + 1], 8, 0x07) == 0
        assert checksum(frame, 16, 0x8005) == 0
    assert offset == len(data)
    return modes


def signal(n, kind):
    left = (c.c_float * n)()
    right = (c.c_float * n)()
    rng = random.Random(7163 + n)
    if kind == "silence":
        return left, right
    if kind == "saturated":
        # Large constant frame-counter tests need no Python sample loop.
        c.memmove(left, bytes(c.c_float(2.0)) * n, n * 4)
        c.memmove(right, bytes(c.c_float(-2.0)) * n, n * 4)
        return left, right
    if kind == "sparse":
        left[n // 3], right[-1] = -1.0, 1.0
        return left, right
    if kind == "nonfinite":
        left[:3] = [math.nan, math.inf, -math.inf]
        right[:3] = [-0.0, -4.0, 4.0]
        return left, right
    for i in range(n):
        x = rng.uniform(-0.99, 0.99)
        if kind == "noise":
            left[i], right[i] = x, rng.uniform(-0.99, 0.99)
        elif kind == "mono":
            left[i] = right[i] = x
        elif kind == "anti":
            left[i], right[i] = x, -x
        elif kind in ("left", "right"):
            a = 0.7 * math.sin(0.2 * i)
            b = a + x * 0.01
            left[i], right[i] = (a, b) if kind == "left" else (b, a)
        else:
            left[i] = 0.79 * math.sin(i * 0.104)
            right[i] = 0.27 * math.cos(i * 0.017)
    return left, right


def roundtrip(lib, folder, n, rate, kind):
    l, r = signal(n, kind)
    audio = lib.ebl_audio_create(l, r, n, rate)
    assert audio
    err = c.create_string_buffer(256)
    flac, wav = folder / "master.flac", folder / "master.wav"
    try:
        assert lib.ebl_flac_write(audio, bytes(flac), err, len(err)) == 0, err.value
        assert lib.ebl_wav_write(audio, bytes(wav), 24, err, len(err)) == 0, err.value
    finally:
        lib.ebl_audio_free(audio)
    if n < 1_000_000:
        alt = folder / "planar.flac"
        assert lib.ebl_flac_write_planar(l, r, n, rate, bytes(alt), err, len(err)) == 0, err.value
        assert flac.read_bytes() == alt.read_bytes()
    modes = verify_frames(flac, n, rate)
    raw = folder / "decoded.raw"
    with raw.open("wb") as output:
        subprocess.run(["ffmpeg", "-hide_banner", "-v", "error", "-xerror", "-err_detect",
                        "crccheck+explode", "-i", flac, "-f", "s24le", "-"], stdout=output, check=True)
    assert raw.stat().st_size == n * 6
    with wav.open("rb") as want, raw.open("rb") as got:
        header = want.read(44)
        assert header[36:40] == b"data"
        while block := want.read(131072):
            assert got.read(len(block)) == block, (kind, n, rate, "PCM mismatch")
        assert not got.read(1)
    if n < 1_000_000:
        frames, sample_rate, channels, actual = decode(lib, flac, n)
        assert (frames, sample_rate, channels) == (n, rate, 2)
        pcm = raw.read_bytes()
        for ch in (0, 1):
            expected = array.array("f", (int.from_bytes(pcm[i:i+3], "little", signed=True) / 8388608
                                         for i in range(3 * ch, len(pcm), 6)))
            assert actual[ch] == expected.tobytes(), "Native FLAC decoder differs from FFmpeg"
    return modes


def decode(lib, path, limit, expect_error=False, callback=None):
    channels = c.c_int32(-1)
    err = c.create_string_buffer(256)
    audio = lib.ebl_flac_read(bytes(path), limit, c.byref(channels), callback, None, err, len(err))
    if expect_error:
        assert not audio and channels.value == 0 and err.value, "Expected decode rejection"
        return err.value
    assert audio and not err.value, (path, err.value)
    try:
        n = lib.ebl_audio_frames(audio)
        rate = lib.ebl_audio_sample_rate(audio)
        data = [c.string_at(lib.ebl_audio_channel(audio, ch), n * 4) for ch in (0, 1)]
        return n, rate, channels.value, data
    finally:
        lib.ebl_audio_free(audio)


def independent_files(lib, folder):
    # FFmpeg supplies independent streams with padding, Vorbis comments,
    # different sample widths, predictor orders and partitioned Rice coding.
    count = 0
    n = 32791
    for channels in (1, 2):
        samples = array.array("i")
        for i in range(n):
            samples.append(int((0.6 * math.sin(i * 0.13) + 0.2 * math.cos(i * 0.031)) * 2**31))
            if channels == 2:
                samples.append(int((0.5 * math.sin(i * 0.13) - 0.3 * math.cos(i * 0.17)) * 2**31))
        for predictor in ("none", "fixed", "levinson", "cholesky"):
            for bits in (16, 24, 32):
                path = folder / f"{channels}-{predictor}-{bits}.flac"
                subprocess.run(["ffmpeg", "-v", "error", "-f", "s32le", "-ar", "48000", "-ac",
                                str(channels), "-i", "-", "-strict", "experimental", "-c:a", "flac",
                                "-sample_fmt", "s16" if bits == 16 else "s32", "-bits_per_raw_sample",
                                str(bits), "-lpc_type", predictor, "-exact_rice_parameters", "1",
                                "-frame_size", "1152", path], check=True, input=samples.tobytes())
                expected = array.array("f", subprocess.check_output([
                    "ffmpeg", "-v", "error", "-i", path, "-f", "f32le", "-"]))
                assert len(expected) == n * channels
                frames, rate, got_channels, data = decode(lib, path, n)
                assert (frames, rate, got_channels) == (n, 48000, channels)
                for ch in (0, 1):
                    assert data[ch] == expected[ch % channels::channels].tobytes(), path
                count += 1
    return count


def custom_files(lib, folder):
    # Small synthetic streams for fields that ordinary encoders rarely emit.
    def pack(binary):
        binary += "0" * (-len(binary) % 8)
        return int(binary, 2).to_bytes(len(binary) // 8, "big")

    def stream(depth, channels, length):
        config = 48000 << 44 | (channels - 1) << 41 | (depth - 1) << 36 | length
        return (bytes.fromhex("66 4c 61 43 80 00 00 22 00 10 00 13") +
                bytes(6) + config.to_bytes(8, "big") + bytes(16))

    def frame(offset, length, channels, binary):
        header = bytes([255, 249, 96, channels << 4, offset, length - 1])
        body = header + bytes([checksum(header, 8, 7)]) + pack(binary)
        return body + checksum(body, 16, 0x8005).to_bytes(2, "big")

    path = folder / "fields.flac"
    # 12-bit mono. First-order fixed predictor, three wasted bits, one
    # escaped partition with zero-width residuals, then two variable blocks.
    fixed = "00010011" + "001" + "000000101" + "000000" + "1111" + "00000"
    negative = "00000000" + "111111111111"
    samples = frame(0, 16, 0, fixed) + frame(16, 19, 0, negative) + frame(35, 1, 0, negative)
    for length in (0, 36):
        path.write_bytes(stream(12, 1, length) + samples)
        n, rate, channels, data = decode(lib, path, 36)
        assert (n, rate, channels) == (36, 48000, 1)
        assert array.array("f", data[0]).tolist() == [40 / 2048] * 16 + [-1 / 2048] * 20
        assert data[1] == data[0]
        decode(lib, path, 35, expect_error=True)

    # Extremal 32-bit mid/side samples need a 33-bit side subframe.
    mid_side = "00000000" + "1" * 32 + "00000000" + "0" + "1" * 32
    path.write_bytes(stream(32, 2, 16) + frame(0, 16, 10, mid_side))
    _, _, _, data = decode(lib, path, 16)
    assert array.array("f", data[0]).tolist() == [1] * 16
    assert array.array("f", data[1]).tolist() == [-1] * 16
    # Corruptions include valid CRCs on malformed subframes, independent
    # length/count checks, reserved fields, missing packets and truncation.
    valid = stream(12, 1, 36) + samples
    invalid = [
        valid + b"x", stream(12, 1, 35) + samples, stream(12, 1, 37) + samples,
        stream(12, 1, 1) + frame(0, 1, 0, "00000100"),
        stream(12, 1, 1) + frame(0, 1, 0, "00010010"),
        stream(12, 1, 8) + frame(0, 8, 0, "00010010" + "0" * 12 + "110000"),
        stream(12, 1, 1) + frame(0, 1, 0, "00000001" + "0" * 12 + "1"),
        stream(12, 1, 16) + frame(1, 16, 0, negative),
        stream(12, 1, 16) + frame(0, 16, 1, negative + negative),
        stream(24, 2, 99999999) + samples,
        valid[:4] + bytes(4) + valid[8:],
        valid[:47] + bytes([valid[47] ^ 1]) + valid[48:],
        valid[:-1] + bytes([valid[-1] ^ 1])
    ]
    for data in [valid[:i] for i in range(len(valid))] + invalid:
        path.write_bytes(data)
        decode(lib, path, 100, expect_error=True)
    path.write_bytes(valid)
    cancel = c.CFUNCTYPE(c.c_int32, c.c_double, c.c_void_p)(lambda p, _: int(p == 0))
    assert b"cancelled" in decode(lib, path, 36, expect_error=True, callback=cancel)
    return len(valid) + len(invalid)


def failure_paths(lib, folder):
    l, r = signal(1, "silence")
    err = c.create_string_buffer(80)
    destination = folder / "preserve.flac"
    destination.write_bytes(b"previous result")
    write = lib.ebl_flac_write_planar
    for n, rate in [(0, 44100), (-1, 44100), (1 << 36, 44100), (1, 7999),
                    (1, 384001), (1, 44100.5), (1, math.nan), (1, math.inf)]:
        assert write(l, r, n, rate, bytes(destination), err, len(err)) == 1
        assert err.value and destination.read_bytes() == b"previous result"
    assert write(None, r, 1, 44100, bytes(destination), err, 1) == 1 and not err.value
    assert write(l, r, 1, 44100, bytes(folder), None, 0) == 1
    assert write(l, r, 1, 44100, bytes(folder / "missing" / "file"), err, len(err)) == 1
    assert lib.ebl_flac_write(None, bytes(destination), err, len(err)) == 1
    assert destination.read_bytes() == b"previous result"
    assert not list(folder.glob(".effbandlab-flac-*"))


def main():
    with tempfile.TemporaryDirectory(prefix="effbandlab-flac-") as tmp:
        folder = Path(tmp)
        lib = build(folder)
        failure_paths(lib, folder)
        cases = [(n, 44100, "noise") for n in list(range(1, 17)) +
                 [17, 191, 192, 255, 256, 257, 4095, 4096, 4097, 4111, 8192, 8193]]
        rates = [8000, 11025, 16000, 22050, 24000, 32000, 40000, 44117, 48000, 88200,
                 96000, 96001, 176400, 192000, 384000]
        cases += [(5421, rate, "tones") for rate in rates]
        cases += [(3 * BLOCK + 11, 44100, kind) for kind in
                  ("silence", "sparse", "nonfinite", "mono", "anti", "left", "right", "saturated")]
        cases += [(2048 * BLOCK + 1, 48000, "saturated")]
        modes = set()
        for args in cases:
            try:
                modes |= roundtrip(lib, folder, *args)
            except Exception:
                print("Failed", args, file=sys.stderr)
                raise
        assert modes == {1, 8, 9, 10}, modes
        print(f"Passed {len(cases)} native FLAC round trips covering {sum(n for n, _, _ in cases):,} stereo frames.")
        print("All stereo transforms, CRCs, sample rates, lengths and PCM bytes matched. Failure paths passed.")
        external = independent_files(lib, folder)
        rejected = custom_files(lib, folder)
        print(f"Decoded {external} independent FFmpeg streams sample-for-sample.")
        print("Passed variable blocking, unknown length, wasted bits, escaped Rice, 33-bit side and cancellation.")
        print(f"Rejected {rejected} invalid or truncated streams.")


if __name__ == "__main__":
    main()
