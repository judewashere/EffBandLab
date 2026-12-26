#!/bin/sh
# Synthetic PCM only. No microphones, permissions or audio services required.
set -eu
cd "$(dirname "$0")/.."
src=Sources/EffBandLabCore/src
scratch=$(mktemp -d "${TMPDIR:-/tmp}/effbandlab-recording.XXXXXX")
trap 'rm -rf "$scratch"' EXIT
trap 'exit 1' HUP INT TERM

"${CC:-clang}" -std=c11 -Wall -Wextra -Werror -x c -fsyntax-only "$src/../include/effbandlab.h"
build_recording_check() {
    "${CXX:-clang++}" -std=c++20 -Wall -Wextra -Wpedantic -Werror -Wno-pass-failed \
        -I "$src" "$@" "$src"/*.cpp validation/check-recording.cpp -pthread -o "$scratch/recording"
}
case "${1:-release}" in
    release)
        build_recording_check -O3 -DNDEBUG -DEBL_RECORDING_WATCH_ALLOCATIONS
        "$scratch/recording"
        ;;
    sanitizers)
        build_recording_check -O1 -g -fno-omit-frame-pointer \
            -fsanitize=address,undefined,float-cast-overflow -fno-sanitize-recover=all
        "$scratch/recording"
        build_recording_check -O1 -g -fno-omit-frame-pointer -fsanitize=thread
        TSAN_OPTIONS=halt_on_error=1 "$scratch/recording"
        ;;
    *) echo "Usage: $0 [release | sanitizers]" >&2; exit 2 ;;
esac
