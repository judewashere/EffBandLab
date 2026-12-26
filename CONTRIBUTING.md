# Contributing to EffBandLab

Start with the [local web build](README.md#run-from-source). For native work, use the shared Xcode schemes or Swift Package Manager. The [verification guide](docs/VERIFICATION.md) lists the toolchains and platform checks.

## Before a change

1. Try the built-in demo or a generated signal. Note the operating system, app or browser version, steps and expected result.
2. For an audio change, keep the sample rate, channels, length, processing settings and expected tolerance with the test. Explain whether the difference is audible, measurable or both.
3. Keep project backups, private recordings, preset links, paths and device identifiers out of reports. Use the [private reporting process](SECURITY.md) for security issues.

## Code map

| Path | Responsibility |
| --- | --- |
| `Sources/EffBandLabCore` | Shared C++20 engine, C API and capture buffers |
| `Sources/EffBandLabStudio` and `Apple` | SwiftUI, device routing, codecs, app resources and entitlements |
| `Sources/effbandlab-cli` | Command-line rendering and analysis |
| `Web/engine` | WebAssembly, live mixer, worker, recorder, tempo, arranger, sampler, stem archives, project format and local recovery |
| `Web/app.js`, `Web/guide.js` and `Web/stem-import.js` | Studio controls, offline help and local multitrack import |
| `Web/codecs` | MP3, M4A, encoder bindings and notices |
| `Web/tests`, `Tests` and `validation` | Browser, Apple and DSP checks |

## Test a change

A basic check needs Python 3.9 or later and the checked-in resources. It runs locally.

```sh
python3 scripts/build-web.py
python3 scripts/check-source.py
```

For browser tests use a recent Node.js release compatible with the [locked test tools](Web/tests/package-lock.json), Clang with C++20, FFmpeg including libmp3lame and ffprobe. The native comparison tools are tested on macOS. Start with the tests that cover your edit.

```sh
npm ci --prefix Web/tests --ignore-scripts
node Web/tests/microphones.mjs
node Web/tests/recorder.mjs
node Web/tests/layers.mjs
node Web/tests/live.mjs
node Web/tests/live-resample.mjs
node Web/tests/sampler.mjs
node Web/tests/session.mjs
node Web/tests/arrange.mjs
node Web/tests/stem-archive.mjs
node Web/tests/project.mjs
node Web/tests/recovery.mjs
node Web/tests/studio.mjs
node Web/tests/cache.mjs
```

Use `npm test --prefix Web/tests` for the full browser suite after running the web build. For portable file changes run the [project exchange tests](docs/PROJECTS.md#file-format-for-contributors). See [Apple and codec tests](docs/VERIFICATION.md#repeat-the-checks) for native fixtures. Rebuild the checked-in WebAssembly module after an engine edit with `scripts/build-wasm.sh`. Run `python3 scripts/build-web.py` to update generated Apple resources after changing the original JavaScript or notices.

Stage the intended changes and run `python3 scripts/check-source.py --git` to compare the Git index with the source package. The source list intentionally limits file types, assets and JSON. Review new files before expanding it. Check the actual diff as well.

## Pull requests

Describe what changed, how you tested it and any device-specific limits. Include a small regression test for a bug when practical. Use original material or clearly licensed assets with attribution in [third-party notes](THIRD_PARTY.md). Contributions of original code and documentation use the [project license](LICENSE). Preserve upstream notices and build recipes when changing a dependency.
