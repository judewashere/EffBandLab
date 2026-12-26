#!/bin/bash
# Build both macOS architectures independently, then sign the universal CLI locally.
set -euo pipefail
cd "$(dirname "$0")/.."
export DEVELOPER_DIR="$(printenv DEVELOPER_DIR || echo /Applications/Xcode.app/Contents/Developer)"
mkdir -p dist
work="$(mktemp -d "$PWD/dist/cli.XXXXXXXX")"
trap 'rm -rf "$work"' EXIT
for arch in arm64 x86_64; do
  xcrun --sdk macosx clang++ -std=c++20 -O3 -arch "$arch" -mmacosx-version-min=14.0 \
    -Wall -Wextra -Wno-unused-parameter -ISources/EffBandLabCore/src \
    Sources/EffBandLabCore/src/*.cpp Sources/effbandlab-cli/main.cpp -o "$work/effbandlab-$arch"
done
lipo -create "$work/effbandlab-arm64" "$work/effbandlab-x86_64" -output "$work/effbandlab"
lipo "$work/effbandlab" -verify_arch arm64 x86_64
codesign -s - -f --options runtime --timestamp=none "$work/effbandlab"
codesign --verify --strict --all-architectures --verbose=2 "$work/effbandlab"
mv "$work/effbandlab" dist/effbandlab
echo "Universal CLI at $PWD/dist/effbandlab"
