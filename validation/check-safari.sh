#!/bin/bash
# Functional iOS checks on a disposable iPhone. The test local server exposes
# only the packaged site, four test pages and their preset. It opens no mic.
set -euo pipefail
cd "$(dirname "$0")/.."
export DEVELOPER_DIR="${DEVELOPER_DIR:-/Applications/Xcode.app/Contents/Developer}"
case "${1:-}" in
    '') public='' ;;
    --public) public='https://effbandlab.nuttypitch64.chatgpt.site/' ;;
    *) echo 'Usage: validation/check-safari.sh [--public]' >&2; exit 1 ;;
esac
test -f dist/EffBandLab-Web.zip || { echo 'Run python3 scripts/build-web.py first.' >&2; exit 1; }
work="$(mktemp -d "${TMPDIR:-/tmp}/eff-safari.XXXXXXXX")"
device='' server=''
cleanup() {
    if [[ -n "$server" ]]; then
        kill "$server" 2>/dev/null || true
        wait "$server" 2>/dev/null || true
    fi
    if [[ -n "$device" ]]; then
        xcrun simctl shutdown "$device" >/dev/null 2>&1 || true
        xcrun simctl delete "$device" || true
    fi
    if [[ -n "${EBL_SIM_RESULTS:-}" ]]; then
        mkdir -p "$EBL_SIM_RESULTS"
        for bundle in "$work"/*.xcresult; do
            [[ -d "$bundle" ]] && ditto "$bundle" "$EBL_SIM_RESULTS/$(basename "$bundle")"
        done
    fi
    rm -rf "$work"
}
trap cleanup EXIT
mkdir -p "$work/host/Web/tests" "$work/host/docs"
unzip -q dist/EffBandLab-Web.zip -d "$work/host/Web"
cp Web/tests/browser-{audio,inputs,live,recovery}.html "$work/host/Web/tests/"
cp docs/Shoreline-Voice.effbandlab.json "$work/host/docs/"
cp -R Tests/iOS/Safari/. "$work/"
cd "$work"
python3 -u - >port 2>server.log <<'PY' &
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import os
os.chdir('host')
class Handler(SimpleHTTPRequestHandler):
    def do_POST(self):
        if self.path not in ('/_fixture/offline', '/_fixture/online'):
            return self.send_error(404)
        self.server.offline = self.path == '/_fixture/offline'
        self.send_response(204)
        self.end_headers()
    def do_GET(self):
        if getattr(self.server, 'offline', False):
            return self.send_error(503, 'Offline recovery test')
        super().do_GET()
    def end_headers(self):
        self.send_header('Permissions-Policy', 'microphone=(), camera=()')
        self.send_header('Cache-Control', 'no-store')
        super().end_headers()
with ThreadingHTTPServer(('127.0.0.1',0), Handler) as server:
    print(server.server_port,flush=True)
    server.serve_forever()
PY
server=$!
xcodegen generate
device="$(xcrun simctl create "EffBandLab Safari $$" com.apple.CoreSimulator.SimDeviceType.iPhone-17)"
xcrun simctl bootstatus "$device" -b
origin="http://127.0.0.1:$(cat port)/Web/"
options=(-project EffSafari.xcodeproj -scheme Safari -configuration Release
         -destination "platform=iOS Simulator,id=$device" -derivedDataPath "$work/build"
         -jobs 2 -parallel-testing-enabled NO -maximum-concurrent-test-simulator-destinations 1)
xcodebuild -quiet "${options[@]}" build-for-testing
check_safari_flow() {
    xcrun simctl openurl "$device" "$2"
    xcodebuild -quiet "${options[@]}" -resultBundlePath "$work/Safari-$1.xcresult" \
        "-only-testing:SafariFlow/StudioSafari/test$1" test-without-building
    xcrun xcresulttool get test-results summary --path "$work/Safari-$1.xcresult" | python3 -c '
import json,sys
summary = json.load(sys.stdin)
if summary["result"] != "Passed" or summary["passedTests"] != 1:
    raise SystemExit(summary.get("testFailures", []))
print("Passed Safari",sys.argv[1])
' "$1"
}
check_safari_flow Studio "${public:-$origin}"
check_safari_flow Live "${origin}tests/browser-live.html"
check_safari_flow Audio "${origin}tests/browser-audio.html"
check_safari_flow Inputs "${origin}tests/browser-inputs.html"
check_safari_flow Recovery "${origin}tests/browser-recovery.html"
