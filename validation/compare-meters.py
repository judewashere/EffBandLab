#!/usr/bin/env python3
"""Measure synthetic float masters with EffBandLab and FFmpeg ebur128."""
import argparse
import csv
import io
import math
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[1]
CORE = ROOT / "Sources" / "EffBandLabCore" / "src"


def fixtures(folder, tool, core):
    binary = folder / "meter-fixtures"
    subprocess.run([tool, "-std=c++20", "-O2", "-I", str(core),
                    str(ROOT / "validation" / "meter-fixtures.cpp"),
                    *(str(core / (name + ".cpp")) for name in ("analysis", "audio", "engine", "profiles")),
                    "-o", str(binary)], check=True)
    raw = subprocess.check_output([str(binary), str(folder)], text=True)
    return csv.DictReader(io.StringIO(raw))


def external(path, ffmpeg):
    lines = subprocess.check_output([
        ffmpeg, "-nostdin", "-hide_banner", "-v", "error", "-threads", "1",
        "-filter_threads", "1", "-i", str(path), "-af",
        "ebur128=metadata=1:peak=true,ametadata=mode=print:file=-", "-f", "null", "-"
    ], text=True).splitlines()
    # FFmpeg prints three decimals of linear peak amplitude. Near -1 dBTP
    # its rounding uncertainty is approximately +/-0.005 dB.
    levels = dict(line.split("=", 1) for line in lines if line.startswith("lavfi.r128."))
    return float(levels["lavfi.r128.I"]), 20 * math.log10(float(levels["lavfi.r128.true_peak"]))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, help="CSV path, defaults to stdout")
    parser.add_argument("--core", type=Path, default=CORE, help="C++ src directory for historical checks")
    parser.add_argument("--check", action="store_true", help="Enforce fixture-specific tolerances")
    args = parser.parse_args()
    clang = shutil.which("clang++")
    ffmpeg = shutil.which("ffmpeg")
    if not clang or not ffmpeg:
        parser.error("clang++ and ffmpeg with ebur128 are required")
    rows, failures = [], []
    with tempfile.TemporaryDirectory(prefix="effbandlab-meters-") as directory:
        folder = Path(directory)
        for row in fixtures(folder, clang, args.core):
            loudness, peak = external(folder / row.pop("file"), ffmpeg)
            row.update(ffmpeg_lufs=f"{loudness:.3f}", ffmpeg_dbtp=f"{peak:.3f}",
                       delta_lu=f"{loudness - float(row['core_lufs']):.3f}",
                       delta_tp_db=f"{peak - float(row['core_dbtp']):.3f}")
            rows.append(row)
            if (abs(loudness - float(row["core_lufs"])) > .05 or
                    abs(peak - float(row["core_dbtp"])) > .25 or
                    peak > float(row["ceiling_db"]) + .01 or
                    float(row["core_dbtp"]) > float(row["ceiling_db"]) + .00001):
                failures.append(f"{row['rate']} Hz {row['signal']}")
    output = io.StringIO()
    writer = csv.DictWriter(output, fieldnames=rows[0], lineterminator="\n")
    writer.writeheader()
    writer.writerows(rows)
    if args.output:
        args.output.write_text(output.getvalue(), encoding="utf-8")
    else:
        sys.stdout.write(output.getvalue())
    print(f"{len(rows)} comparisons, max absolute LUFS difference "
          f"{max(abs(float(r['delta_lu'])) for r in rows):.3f} LU, highest FFmpeg "
          f"true peak {max(float(r['ffmpeg_dbtp']) for r in rows):.3f} dBTP", file=sys.stderr)
    if args.check and (len(rows) != 18 or failures):
        raise SystemExit("Meter checks failed for " + ", ".join(failures or ["missing fixtures"]))


if __name__ == "__main__":
    main()
