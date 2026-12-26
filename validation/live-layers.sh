#!/bin/sh
# Synthetic audio only. Each compiler invocation is single-job.
set -eu
cd "$(dirname "$0")/.."
CXX=${CXX:-clang++}
src=Sources/EffBandLabCore/src
work=$(mktemp -d "${TMPDIR:-/tmp}/effbandlab-layers.XXXXXX")
trap 'rm -rf "$work"' EXIT
trap 'exit 1' HUP INT TERM
build() {
    "$CXX" -std=c++20 -Wall -Wextra -Wpedantic -Werror -Wno-pass-failed \
        -I "$src" "$@" "$src"/*.cpp validation/live-layers.cpp -pthread -o "$work/check"
}
case "${1:-}" in
    ""|--sanitizers) ;;
    *) echo "Usage: sh validation/live-layers.sh [--sanitizers]" >&2; exit 2 ;;
esac
build -O3 -DNDEBUG -DEBL_WATCH_LIVE
"$work/check"
if [ "$#" -gt 0 ]; then
    build -O1 -g -fno-omit-frame-pointer -fsanitize=address,undefined,float-cast-overflow \
        -fno-sanitize-recover=all
    "$work/check"
    build -O1 -g -fno-omit-frame-pointer -fsanitize=thread
    TSAN_OPTIONS=halt_on_error=1 "$work/check" --threads
fi
