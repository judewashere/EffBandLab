#!/bin/sh
# Build the same C++20 render, measuring and matching code used by Swift.
# Apple Clang can emit WebAssembly-targeted LLVM bitcode even in toolchains
# without a WebAssembly code generator. wasm-ld supplies the final backend.
set -eu
case "${1:-}" in
  ""|--check) ;;
  *) echo "Usage: $0 [--check]" >&2; exit 2 ;;
esac
cd "$(dirname "$0")/.."
CXX=${CXX:-clang++}
if [ -z "${WASM_LD:-}" ]; then
    if command -v wasm-ld >/dev/null 2>&1; then
        WASM_LD=$(command -v wasm-ld)
    elif command -v rustc >/dev/null 2>&1; then
        host=$(rustc -vV | sed -n 's/^host: //p')
        WASM_LD="$(rustc --print sysroot)/lib/rustlib/$host/bin/gcc-ld/wasm-ld"
    fi
fi
if [ -z "${WASM_LD:-}" ] || ! command -v "$WASM_LD" >/dev/null 2>&1; then
    echo 'Set WASM_LD to wasm-ld or use a Rust installation with rust-lld.' >&2
    exit 1
fi
tmp=$(mktemp -d "${TMPDIR:-/tmp}/effbandlab-wasm.XXXXXX")
trap 'rm -rf "$tmp"' EXIT HUP INT TERM
core=Sources/EffBandLabCore/src
dest=Web/engine
# Only expose the standard headers implemented by the freestanding runtime.
for header in algorithm array cmath complex cstddef cstdint functional limits string vector; do
    printf '#include "freestanding.hpp"\n' > "$tmp/$header"
done
for unit in "$core"/audio.cpp "$core"/analysis.cpp "$core"/engine.cpp "$core"/profiles.cpp "$core"/match.cpp "$core"/flac_writer.cpp "$core"/flac_reader.cpp "$dest"/bridge.cpp; do
    "$CXX" --target=wasm32-unknown-unknown -std=c++20 -ffreestanding -nostdinc++ \
      -fno-c++-static-destructors -fno-threadsafe-statics -fno-exceptions -fno-rtti \
      -O3 -mbulk-memory -Wall -Wextra -I"$tmp" -I"$dest" -I"$core" \
      -emit-llvm -c "$unit" -o "$tmp/$(basename "$unit" .cpp).bc"
done
"$WASM_LD" --no-entry --export-memory --strip-all --lto-O3 -O3 -z stack-size=524288 \
    --initial-memory=2097152 --max-memory=2147483648 "$tmp"/*.bc -o "$tmp/effbandlab.wasm"
node -e '
  const module = new WebAssembly.Module(require("node:fs").readFileSync(process.argv[1]));
  for (const {module: ns, name} of WebAssembly.Module.imports(module)) {
    if (ns === "math" && typeof Math[name] === "function") continue;
    if (ns === "host" && ["outOfMemory", "progress", "readFlac", "writePcm"].includes(name)) continue;
    throw Error("Unexpected import " + ns + "." + name);
  }' "$tmp/effbandlab.wasm"
if [ "${1:-}" = "--check" ]; then
    if ! cmp -s "$tmp/effbandlab.wasm" "$dest/effbandlab.wasm"; then
        echo 'The checked-in WASM differs from a local rebuild. Check compiler versions or rebuild.' >&2
        exit 1
    fi
    echo "Verified byte-for-byte reproducibility of $dest/effbandlab.wasm"
    exit 0
fi
chmod 644 "$tmp/effbandlab.wasm"
mv "$tmp/effbandlab.wasm" "$dest/effbandlab.wasm"
printf 'Built %s (%s bytes)\n' "$dest/effbandlab.wasm" "$(wc -c < "$dest/effbandlab.wasm" | tr -d ' ')"
