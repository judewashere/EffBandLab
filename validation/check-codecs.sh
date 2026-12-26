#!/bin/bash
# Run from any directory. Uses local synthetic fixtures and the bundled demo.
# Requires macOS, full Xcode, Node, FFmpeg and the Web/tests dev dependencies.
set -euo pipefail
cd "$(dirname "$0")/.."
if [[ -z "${DEVELOPER_DIR:-}" && -d /Applications/Xcode.app/Contents/Developer ]]; then
    export DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer
fi
for tool in xcrun python3 node ffmpeg ffprobe; do
    if ! command -v "$tool" >/dev/null; then
        echo "Missing test dependency $tool" >&2
        exit 1
    fi
done
if ! (cd Web/tests && node -e 'require.resolve("jsdom"); require.resolve("fake-indexeddb")' 2>/dev/null); then
    echo 'Install the test dependencies with npm ci --prefix Web/tests --ignore-scripts.' >&2
    exit 1
fi
work="$(mktemp -d "${TMPDIR:-/tmp}/effbandlab-codec-check.XXXXXXXX")"
trap 'rm -rf "$work"' EXIT
export EBL_CODEC_FIXTURES="$work/fixtures"
export EBL_SNAPSHOT_DIR="$work/previews"
python3 scripts/build-web.py
python3 Tests/codecs/generate-fixtures.py "$EBL_CODEC_FIXTURES"
# Start with a web project, pass it through Swift, then open Apple's own
# fixture in the web reader and in the complete studio below.
export EBL_PORTABLE_FIXTURES="$work/projects"
export EBL_STEM_FIXTURES="$work/stems"
node Web/tests/project.mjs
node Web/tests/session.mjs
xcrun swift test -c release -j 2 --scratch-path "$work/swift" "$@"
python3 Tests/codecs/generate-fixtures.py "$EBL_CODEC_FIXTURES" --verify-exports
python3 Tests/codecs/package-examples.py "$EBL_CODEC_FIXTURES"
python3 Tests/codecs/package-examples.py "$EBL_CODEC_FIXTURES" --vocal
scripts/build-cli.sh
python3 validation/check-cli.py dist/effbandlab
python3 validation/check-cli-codecs.py dist/effbandlab
python3 validation/check-media-metadata.py
node Web/tests/compressed.mjs
node Web/tests/long-codecs.mjs
node Web/tests/bridge.mjs
node Web/tests/media-imports.mjs
node Web/tests/presets.mjs
node Web/tests/bandlab.mjs
node Web/tests/recorder.mjs
node Web/tests/microphones.mjs
node Web/tests/layers.mjs
node Web/tests/live.mjs
node Web/tests/live-resample.mjs
node Web/tests/sampler.mjs
node Web/tests/session.mjs
node Web/tests/stem-archive.mjs
node Web/tests/arrange.mjs
node Web/tests/project.mjs
node Web/tests/recovery.mjs
node Web/tests/studio.mjs
node Web/tests/cache.mjs
echo 'Completed the native, CLI, web and sample-file codec checks.'
