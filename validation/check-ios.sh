#!/bin/bash
# Rebuild in a temporary directory and test on a new, disposable simulator.
# The default uses the latest installed runtime compatible with iPhone 17.
set -euo pipefail
cd "$(dirname "$0")/.."
export DEVELOPER_DIR="${DEVELOPER_DIR:-/Applications/Xcode.app/Contents/Developer}"
model="${1:-com.apple.CoreSimulator.SimDeviceType.iPhone-17}"
archive=dist/EffBandLab-Vocal-Demo.zip
if [[ ! -f "$archive" ]]; then
    echo "Run validation/check-codecs.sh first to create $archive." >&2
    exit 1
fi
work="$(mktemp -d "${TMPDIR:-/tmp}/effbandlab-simulator.XXXXXXXX")"
device=""
cleanup() {
    if [[ -n "$device" ]]; then
        xcrun simctl shutdown "$device" >/dev/null 2>&1 || true
        xcrun simctl delete "$device" || true
    fi
    if [[ -n "${EBL_SIM_RESULTS:-}" && -d "$work/Test.xcresult" ]]; then
        mkdir -p "$EBL_SIM_RESULTS"
        ditto "$work/Test.xcresult" "$EBL_SIM_RESULTS/$model.xcresult"
    fi
    rm -rf "$work"
}
trap cleanup EXIT

# Copy only the target's sources and the specific test assets. Keep the
# generated project, UI test settings and app container out of user builds.
python3 scripts/build-web.py --apple-only
mkdir -p "$work"/{Fixtures,Web}
cp -R Sources Apple project.yml Tests/iOS/{Simulator.yml,StudioUI.swift,DeviceCodecTests.swift} "$work/"
cp -R Web/demo "$work/Web/"
python3 Tests/codecs/generate-fixtures.py "$work/inputs"
cp "$work"/inputs/44100-1-mp3.{mp3,f32} docs/Shoreline-Voice.effbandlab.json "$work/Fixtures/"
unzip -qj "$archive" 'EffBandLab Vocal Demo/Master*' -d "$work/Fixtures"
cd "$work"
xcodegen generate --spec Simulator.yml
device="$(xcrun simctl create "EffBandLab test $$" "$model")"
xcrun simctl bootstatus "$device" -b
xcodebuild -quiet -project EffBandLab.xcodeproj -scheme SimulatorChecks \
    -configuration Release -destination "platform=iOS Simulator,id=$device" \
    -derivedDataPath "$work/build" -jobs 2 -parallel-testing-enabled NO \
    -maximum-concurrent-test-simulator-destinations 1 ENABLE_TESTABILITY=YES \
    -resultBundlePath "$work/Test.xcresult" test
xcrun xcresulttool get test-results summary --path "$work/Test.xcresult" | python3 -c '
import json, sys
report = json.load(sys.stdin)
if report["result"] != "Passed" or report["passedTests"] != 5 or report["totalTestCount"] != 5:
    raise SystemExit(report)
print("Passed iOS guide, recording setup, input selection, tempo grid, timeline undo, final layer removal and restoration, stems ZIP export and import through Files, demo, BandLab preset import, inserts, layers, sampler, backups, relaunch, four byte-identical Mac exports and mono MP3 alignment.")
'
