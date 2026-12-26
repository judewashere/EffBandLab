#!/bin/sh
# Rebuild local tests in isolation. Each compiler invocation is single-job.
set -eu
cd "$(dirname "$0")/.."
CXX=${CXX:-clang++}
src=Sources/EffBandLabCore/src
scratch=$(mktemp -d "${TMPDIR:-/tmp}/effbandlab-core.XXXXXX")
trap 'rm -rf "$scratch"' EXIT
trap 'exit 1' HUP INT TERM

build_test_binary() {
    "$CXX" -std=c++20 -Wall -Wextra -Wpedantic -Werror -Wno-pass-failed \
        -I "$src" "$@" "$src"/*.cpp Sources/effbandlab-tests/*.cpp -o "$scratch/check"
}
release_checks() {
    build_test_binary -O3 -DNDEBUG
    "$scratch/check" "$@"
}
sanitizer_checks() {
    build_test_binary -O1 -g -fno-omit-frame-pointer \
        -fsanitize=address,undefined,float-cast-overflow -fno-sanitize-recover=all
    "$scratch/check"
    build_test_binary -O1 -g -fno-omit-frame-pointer -fsanitize=thread
    TSAN_OPTIONS=halt_on_error=1 "$scratch/check" transport comparison concurrency
}
match_timings() {
    "$CXX" -std=c++20 -O3 -I "$src" "$src"/analysis.cpp "$src"/audio.cpp \
        "$src"/engine.cpp "$src"/match.cpp "$src"/profiles.cpp \
        validation/match-benchmark.cpp -o "$scratch/benchmark"
    "$scratch/benchmark"
}
meter_checks() {
    python3 validation/compare-meters.py --check
}
reference_checks() {
    "$CXX" -std=c++20 -O3 -I "$src" "$src"/analysis.cpp "$src"/audio.cpp \
        "$src"/engine.cpp "$src"/profiles.cpp \
        Sources/effbandlab-lab/main.cpp -o "$scratch/lab"
    "$scratch/lab" compare validation/reference-targets.csv
}

case "${1:-release}" in
    release) if [ "$#" -gt 0 ]; then shift; fi; release_checks "$@" ;;
    sanitizers) sanitizer_checks ;;
    meters) meter_checks ;;
    reference) reference_checks ;;
    benchmark) match_timings ;;
    all) release_checks; reference_checks; meter_checks; match_timings; sanitizer_checks ;;
    *) echo "Usage: $0 [release [groups...] | sanitizers | meters | reference | benchmark | all]" >&2; exit 2 ;;
esac
