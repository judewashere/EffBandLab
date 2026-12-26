// Deterministic lab signals, generated on demand by compare-meters.py.
#include "analysis.hpp"
#include "engine.hpp"
#include "signals.hpp"

#include <cstdio>
#include <string>

using namespace ebl;

static Audio stimulus(const std::string &kind, double sr) {
  constexpr double seconds = 4;
  if (kind == "noise") return signals::whiteNoise(sr, seconds, -1, true);
  if (kind == "tone") return signals::sine(sr, seconds, 1000, -1);
  if (kind == "sweep") return signals::logSweep(sr, seconds, 20, 20000, -1);
  if (kind == "onset") return signals::sine(sr, seconds, sr / 4, 0, 8.8);
  if (kind == "quarter") return signals::sine(sr, seconds, sr / 4, -1, kPi / 8);
  auto a = signals::blank(sr, seconds);
  for (int64_t i = 313; i + 10 < a.frames(); i += 3943 + i % 727) {
    a.l[i] = .95f; a.l[i + 1] = .9f; a.l[i + 2] = -.7f;
    a.r[i] = -.6f; a.r[i + 6] = -.85f; a.r[i + 7] = -.9f;
  }
  return a;
}

int main(int argc, char **argv) {
  if (argc != 2) return 2;
  ebl_settings s{};
  s.intensity = 50;
  s.input_gain_db = 8;
  s.ceiling_db = -1;
  s.match_width = 1;
  std::puts("file,rate,signal,profile,ceiling_db,core_lufs,core_dbtp");
  for (int sr : {44100, 48000, 96000}) {
    for (std::string kind : {"noise", "transients", "tone", "sweep", "quarter", "onset"}) {
      Audio a = stimulus(kind, sr);
      const int fade = sr / 50;
      for (int i = 0; i < fade; ++i)
        for (auto *ch : {&a.l, &a.r}) {
          if (kind != "onset") (*ch)[i] *= float(i) / fade;
          (*ch)[a.frames() - 1 - i] *= float(i) / fade;
        }
      s.profile = kind == "sweep" ? 4 : kind == "quarter" ? 7 : 0;
      const auto out = render(a, s);
      const auto file = std::to_string(sr) + "-" + kind + ".wav";
      std::string error;
      if (!writeWav(std::string(argv[1]) + "/" + file, out, 32, error)) {
        std::fprintf(stderr, "%s\n", error.c_str());
        return 1;
      }
      std::printf("%s,%d,%s,%s,%.1f,%.6f,%.6f\n", file.c_str(), sr, kind.c_str(),
                  profiles()[s.profile].name, s.ceiling_db, measureLoudness(out).integrated,
                  linToDb(truePeak(out)));
    }
  }
}
