# Source and credits

The [MIT license](LICENSE) covers the original EffBandLab software and documentation. The components and recordings below keep their own terms. Generated bundles contain a mixture of original and third-party code. The project license grants no rights to other people’s audio, presets, names or trademarks.

## Audio encoders

| Component | Distribution in this project | Sources and terms |
| --- | --- | --- |
| [LAME 3.100](https://lame.sourceforge.io/) | The MP3 encoder embedded in `Web/codecs/lame-data.js` | [Full source](vendor/codec-sources/lame-3.100.tar.gz) · [GNU Library GPL v2](Web/codecs/third-party/lame/COPYING) · [LAME project notes](Web/codecs/third-party/lame/LICENSE) |
| [FFmpeg](https://github.com/FFmpeg/FFmpeg/commit/60a2818f76dcd1fee3155b1791304af104a0fc1b) | The AAC-LC encoder embedded in `Web/codecs/aac-data.js` | [Full source](vendor/codec-sources/FFmpeg-60a2818f76dcd1fee3155b1791304af104a0fc1b.tar.gz) · [LGPL v2.1](Web/codecs/third-party/aac/COPYING.LGPLv2.1) · [FFmpeg license notes](Web/codecs/third-party/aac/LICENSE.md) |
| [Mediabunny](https://github.com/Vanilagy/mediabunny) 1.66.0, Vanilagy and contributors | C bridges and packaged WebAssembly resources for MP3 and AAC | [MP3 bridge](Web/codecs/third-party/lame/lame-bridge.c) and [MPL 2.0](Web/codecs/third-party/lame/MPL-2.0) · [AAC bridge](Web/codecs/third-party/aac/bridge.c) and [MPL 2.0](Web/codecs/third-party/aac/MPL-2.0) |

The two `UPSTREAM.md` files reproduce the upstream package documentation, including references to directories in those packages. Use the direct links above for this checkout. Build configuration, upstream checksums, encoder replacement and relinking instructions are in [Codec sources](docs/CODEC-SOURCE.md). The [source digests](vendor/codec-sources/SHA256SUMS) match the two bundled source tarballs.

The Apple resource bundle and the self-contained HTML include the encoder modules. Keep [the notices](Web/codec-notices.txt), the complete corresponding source and the instructions together when distributing a build. For downloads, offer the matching `EffBandLab-Codec-Source.zip` alongside the build and the full project source. See [FFmpeg’s distribution guidance](https://ffmpeg.org/legal.html) and the [MPL FAQ](https://www.mozilla.org/en-US/MPL/2.0/FAQ/). Review the particular build, platform and distribution channel before issuing a release.

The command-line program can invoke an installed FFmpeg executable. That external installation and the npm test dependencies are outside the application packages. The [test lockfile](Web/tests/package-lock.json) records versions, checksums and license identifiers. The local ALAC implementation and freestanding DSP engine have [build notes](Web/engine/README.md).

## Vocal demo

- Kristin Hughes reads Edgar Allan Poe’s *A Dream Within a Dream*. The edit uses excerpts from [recording 10](https://librivox.org/a-dream-within-a-dream-by-edgar-allan-poe/). [LibriVox](https://librivox.org/pages/public-domain/) identifies the recording as public domain in the United States. Check its status in other jurisdictions.
- Denis Chardonnet recorded [*Vagues et Sternes*](https://commons.wikimedia.org/wiki/File:DenisChardonnet_-_Vagues_et_Sternes.ogg), released under [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/).
- The edited stereo example in `Web/demo/dream.flac` uses level changes, delays and reverb. The aligned surf stem in `Web/mixer/surf.flac` lets the web studio separate the layers. The downloadable vocal examples use the same material.

## Engineering references

The EQ uses biquad designs from Robert Bristow-Johnson’s [Audio EQ Cookbook](https://www.w3.org/TR/audio-eq-cookbook/). Metering follows the methods identified in [ITU-R BS.1770](https://www.itu.int/rec/R-REC-BS.1770/en) and [EBU Tech 3342](https://tech.ebu.ch/publications/tech3342). The lab uses Paul Kellet’s filtered-noise approximation to generate a pink test signal. See the [measurement notes](validation/README.md) for coverage and limitations. FLAC uses [RFC 9639](https://www.rfc-editor.org/rfc/rfc9639.html). [Apple’s ALAC format materials](https://macosforge.github.io/alac/) informed the container and lossless audio work.

## GitHub mark

The white Invertocat beside the open-source label comes from the [GitHub Brand Toolkit](https://brand.github.com/foundations/logo). The mark belongs to GitHub. It does not imply endorsement.

## Interoperability

EffBandLab is an independent project. BandLab is a third-party service. No affiliation or endorsement is implied. The track importer reads audio files and stems ZIPs selected on your device. The separate FX importer reads public preset settings or user-supplied JSON and translates supported effects to local processors. Use material you have permission to share. No user account, access token, third-party application binary or private music session is part of this repository.
