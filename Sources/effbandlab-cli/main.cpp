// Command-line front end: render, analyse and match without the app.
#include "analysis.hpp"
#include "compressed.hpp"
#include "engine.hpp"
#include "match.hpp"
#include "../EffBandLabCore/include/effbandlab_flac.h"
#include "../EffBandLabCore/include/effbandlab_flac_reader.h"

#include <cerrno>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <exception>
#include <new>
#include <string>
#include <strings.h>
#include <sys/stat.h>

using namespace ebl;

namespace {

int usage() {
  std::puts(
      "effbandlab profiles\n"
      "effbandlab analyze <input>\n"
      "effbandlab render <input> <output> [options]\n"
      "effbandlab match <input> <reference> <output> [options]\n"
      "input, reference and output: WAV, FLAC, MP3 and M4A (AAC or Apple Lossless)\n"
      "MP3 and M4A use a local FFmpeg in /opt/homebrew/bin or /usr/local/bin.\n"
      "MP3 exports use libmp3lame at 320 kbps. M4A defaults to AAC-LC at 256 kbps.\n"
      "Compressed imports accept mono or stereo. All exports are stereo.\n"
      "For lossy exports, master statistics describe PCM before encoding.\n"
      "\n"
      "options:\n"
      "  --profile <name>      Universal (default), Fire, Clarity, Tape, ...\n"
      "  --intensity <0-100>   default 50\n"
      "  --input-gain <dB>     -20 to +20 (default: automatic)\n"
      "  --low/--mid/--high <dB>   -6 to +6 each\n"
      "  --ceiling <dBTP>      -6 to 0 (default -1)\n"
      "  --rate <Hz>           8000 to 384000, convert before mastering\n"
      "  --bits <16|24|32>     WAV default 24, FLAC/ALAC fixed 24, omit for lossy\n"
      "  --m4a-codec <aac|alac>  M4A output only, default aac\n"
      "  MP3 rates: 32000, 44100, 48000 Hz. AAC also accepts 64000, 88200, 96000 Hz.\n"
      "  --amount <0-1>        match strength, default 0.7\n"
      "  --bypass              render decoded audio without mastering\n"
      "  --                    treat remaining arguments as file paths");
  return 2;
}

void print(const char *label, const ebl_stats &s) {
  std::printf("%s  peak %.2f dBFS  true peak %.2f dBTP  rms %.2f  integrated %.1f LUFS  "
              "short max %.1f  LRA %.1f  correlation %.2f\n",
              label, s.peak_db, s.true_peak_db, s.rms_db, s.lufs_integrated, s.lufs_short_max, s.lra,
              s.correlation);
}

Audio load(const char *path) {
  Audio a;
  std::string error;
  const char *ext = std::strrchr(path, '.');
  if (ext && (!strcasecmp(ext, ".mp3") || !strcasecmp(ext, ".m4a"))) {
    if (!compressed::read(path, !strcasecmp(ext, ".mp3"), a, error)) {
      std::fprintf(stderr, "%s: %s\n", path, error.c_str());
      std::exit(1);
    }
    return a;
  }
  if (ext && strcasecmp(ext, ".flac") == 0) {
    char message[512]{};
    auto *pcm = ebl_flac_read(path, kMaxFrames, nullptr, nullptr, nullptr, message, sizeof message);
    if (!pcm) {
      std::fprintf(stderr, "%s: %s\n", path, message);
      std::exit(1);
    }
    a.sampleRate = ebl_audio_sample_rate(pcm);
    const int64_t n = ebl_audio_frames(pcm);
    const float *l = ebl_audio_channel(pcm, 0), *r = ebl_audio_channel(pcm, 1);
    a.l.assign(l, l + n);
    a.r.assign(r, r + n);
    ebl_audio_free(pcm);
    return a;
  }
  if (!readWav(path, a, error)) {
    std::fprintf(stderr, "%s: %s\n", path, error.c_str());
    std::exit(1);
  }
  return a;
}

} // namespace

int main(int argc, char **argv) try {
  if (argc < 2) return usage();
  const std::string cmd = argv[1];
  if (cmd == "help" || cmd == "--help" || cmd == "-h") { usage(); return 0; }
  if (cmd == "profiles" && argc == 2) {
    for (const Profile &p : profiles())
      std::printf("%-10s %-44s %s\n", p.name, p.blurb, p.hasReference ? "tuned to a reference" : "unverified");
    return 0;
  }

  ebl_settings s{};
  ebl_settings_default(&s);
  double rate = 0, amount = 0.7;
  int bits = 24;
  bool bitsExplicit = false;
  std::string m4aCodec;
  std::vector<const char *> paths;
  for (int i = 2; i < argc; ++i) {
    const std::string a = argv[i];
    if (a == "--") {
      while (++i < argc) paths.push_back(argv[i]);
      break;
    }
    if (a.rfind("--", 0) != 0) { paths.push_back(argv[i]); continue; }
    if (cmd != "match" && cmd != "render") return usage();
    if ((a == "--amount" && cmd != "match") || (a == "--bypass" && cmd == "match")) return usage();
    if (a == "--bypass") { s.bypass = 1; continue; }
    if (i + 1 >= argc) return usage();
    const char *v = argv[++i];
    if (a == "--m4a-codec") {
      if (!m4aCodec.empty() || (std::strcmp(v, "aac") && std::strcmp(v, "alac"))) return usage();
      m4aCodec = v;
      continue;
    }
    char *end = nullptr;
    errno = 0;
    const double num = std::strtod(v, &end);
    const bool isNumber = end != v && *end == 0 && std::isfinite(num) && errno != ERANGE;
    if (a == "--profile") {
      s.profile = -1;
      for (size_t k = 0; k < profiles().size(); ++k)
        if (strcasecmp(profiles()[k].name, v) == 0) s.profile = static_cast<int>(k);
      if (s.profile < 0) { std::fprintf(stderr, "Unknown profile: %s\n", v); return 2; }
    } else if (!isNumber) {
      return usage();
    } else if (a == "--intensity" && num >= 0 && num <= 100) s.intensity = num;
    else if (a == "--input-gain" && std::abs(num) <= 20) { s.auto_gain = 0; s.input_gain_db = num; }
    else if (a == "--low" && std::abs(num) <= 6) s.low_db = num;
    else if (a == "--mid" && std::abs(num) <= 6) s.mid_db = num;
    else if (a == "--high" && std::abs(num) <= 6) s.high_db = num;
    else if (a == "--ceiling" && num >= -6 && num <= 0) s.ceiling_db = num;
    else if (a == "--rate" && num >= 8000 && num <= 384000 && std::trunc(num) == num) rate = num;
    else if (a == "--bits" && (num == 16 || num == 24 || num == 32)) {
      bitsExplicit = true;
      bits = static_cast<int>(num);
    }
    else if (a == "--amount" && num >= 0 && num <= 1) amount = num;
    else {
      std::fprintf(stderr, "Invalid option or value: %s %s\n", a.c_str(), v);
      return usage();
    }
  }

  if (cmd == "analyze" && paths.size() == 1) {
    ebl_stats st;
    analyze(load(paths[0]), st);
    print("input ", st);
    return 0;
  }
  const bool matching = cmd == "match";
  if ((cmd != "render" || paths.size() != 2) && (!matching || paths.size() != 3)) return usage();

  const char *ext = std::strrchr(paths.back(), '.');
  const bool flac = ext && strcasecmp(ext, ".flac") == 0;
  const bool mp3 = ext && !strcasecmp(ext, ".mp3");
  const bool m4a = ext && !strcasecmp(ext, ".m4a");
  const bool alac = m4aCodec == "alac";
  const auto codec = mp3 ? compressed::Codec::mp3 : alac ? compressed::Codec::alac : compressed::Codec::aac;
  if (!m4a && !m4aCodec.empty()) {
    std::fprintf(stderr, "--m4a-codec requires an .m4a output path.\n");
    return 2;
  }
  if ((flac || alac) && bits != 24) { std::fprintf(stderr, "FLAC and ALAC export is 24-bit.\n"); return 2; }
  if ((mp3 || (m4a && !alac)) && bitsExplicit) {
    std::fprintf(stderr, "Omit --bits for MP3 or AAC output.\n");
    return 2;
  }
  if (!mp3 && !m4a && !flac && (!ext || (strcasecmp(ext, ".wav") && strcasecmp(ext, ".wave")))) {
    std::fprintf(stderr, "Choose a .wav, .flac, .mp3 or .m4a output path.\n");
    return 2;
  }
  struct stat dst{};
  if (stat(paths.back(), &dst) == 0) {
    for (size_t i = 0; i + 1 < paths.size(); ++i) {
      struct stat src{};
      if (stat(paths[i], &src) == 0 && src.st_ino == dst.st_ino && src.st_dev == dst.st_dev) {
        std::fprintf(stderr, "Refusing to overwrite an input or reference file.\n");
        return 2;
      }
    }
  }
  if (::lstat(paths.back(), &dst) == 0 && !S_ISREG(dst.st_mode)) {
    std::fprintf(stderr, "Refusing to overwrite a link, directory or special file.\n");
    return 2;
  }
  Audio in = load(paths[0]);
  if ((mp3 || m4a) && !compressed::supports(codec, rate ? rate : in.sampleRate)) {
    std::fprintf(stderr, "Unsupported output sample rate. Use --rate 44100 or --rate 48000.\n");
    return 2;
  }
  if (rate > 0 && rate != in.sampleRate) {
    in = resample(in, rate);
    if (!in.frames()) { std::fprintf(stderr, "Sample-rate conversion failed.\n"); return 1; }
  }
  if (matching) {
    std::string error;
    if (!matchReference(in, load(paths[1]), s, amount, error)) {
      std::fprintf(stderr, "%s\n", error.c_str());
      return 1;
    }
    std::printf("match EQ (dB):");
    for (double g : s.match_gains_db) std::printf(" %+.1f", g);
    std::printf("  loudness %+.1f dB  width x%.2f\n", s.match_trim_db, s.match_width);
  }
  const Audio out = render(in, s);
  std::string error;
  if (!out.frames()) { std::fprintf(stderr, "Rendering failed.\n"); return 1; }
  if (mp3 || m4a) {
    if (!compressed::write(paths.back(), codec, out, error)) {
      std::fprintf(stderr, "%s\n", error.c_str());
      return 1;
    }
  } else if (flac) {
    char message[512]{};
    if (ebl_flac_write_planar(out.l.data(), out.r.data(), out.frames(), out.sampleRate, paths.back(),
                              message, sizeof message)) {
      std::fprintf(stderr, "%s\n", message);
      return 1;
    }
  } else if (!writeWav(paths.back(), out, bits, error)) {
    std::fprintf(stderr, "%s\n", error.c_str());
    return 1;
  }
  ebl_stats before, after;
  analyze(in, before);
  analyze(out, after);
  print("input ", before);
  print("master", after);
  return 0;
} catch (const std::bad_alloc &) {
  std::fputs("Not enough memory to load or process this audio. Try a shorter track.\n", stderr);
  return 1;
} catch (const std::exception &error) {
  std::fprintf(stderr, "Processing failed: %s\n", error.what());
  return 1;
}
