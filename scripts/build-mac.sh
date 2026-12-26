#!/bin/bash
# Local, ad-hoc build. A Developer ID / App Store archive requires a signing team in Xcode.
set -euo pipefail
cd "$(dirname "$0")/.."
export DEVELOPER_DIR="${DEVELOPER_DIR:-/Applications/Xcode.app/Contents/Developer}"
python3 scripts/build-web.py --apple-only
derived="${EBL_DERIVED_DATA:-$PWD/.build/xcode}"
mkdir -p dist
stage="$(mktemp -d "$PWD/dist/macos.XXXXXXXX")"
trap 'rm -rf "$stage"' EXIT
xcodebuild -project EffBandLab.xcodeproj -scheme 'EffBandLab Mac' -configuration Release \
  -destination 'generic/platform=macOS' -derivedDataPath "$derived" \
  -jobs "${EBL_JOBS:-2}" -quiet CODE_SIGNING_ALLOWED=NO "$@" build
app="$stage/EffBandLab.app"
ditto "$derived/Build/Products/Release/EffBandLab.app" "$app"
for resource in EffBandLabCodecs.js OfflineBridge.js ThirdPartyNotices.txt BandLabImport.js GitHub_Invertocat_White.png; do
  cmp "Sources/EffBandLabStudio/Resources/Codecs/$resource" "$app/Contents/Resources/Codecs/$resource"
done
cmp Web/demo/dream.flac "$app/Contents/Resources/demo/dream.flac"
codesign --force --sign - --options runtime --timestamp=none --entitlements Apple/Local.entitlements "$app"
codesign --verify --deep --strict --all-architectures --verbose=2 "$app"
lipo "$app/Contents/MacOS/EffBandLab" -verify_arch arm64 x86_64
ditto -c -k --keepParent "$app" "$stage/EffBandLab-macOS.zip"
# Replace only prior, known build outputs in dist/.
if test -e dist/EffBandLab.app; then
  test "$(plutil -extract CFBundleIdentifier raw -o - dist/EffBandLab.app/Contents/Info.plist)" = com.effbandlab.studio
  mv dist/EffBandLab.app "$stage/previous.app"
fi
mv "$app" dist/EffBandLab.app
mv "$stage/EffBandLab-macOS.zip" dist/
echo "Universal build at $PWD/dist/EffBandLab.app"
