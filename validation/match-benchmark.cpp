// Non-musical, deterministic 12-second inputs. Report wall time separately
// from tests so CPU load can never cause a correctness failure.
#include "analysis.hpp"
#include "engine.hpp"
#include "match.hpp"
#include "signals.hpp"

#include <chrono>
#include <cstdio>

using namespace ebl;
using Clock = std::chrono::steady_clock;

int main() {
  constexpr double seconds = 12;
  std::puts("rate,source_seconds,render_seconds,render_x,match_seconds,match_x,max_poll_gap_ms,initial_error_lu,final_error_lu");
  for (int rate : {44100, 48000, 96000}) {
    auto source = signals::pinkNoise(rate, seconds, -10, true);
    ebl_settings s{};
    s.auto_gain = 1;
    s.intensity = 50;
    s.ceiling_db = -1;
    s.match_width = 1;
    auto start = Clock::now();
    Audio before = render(source, s);
    const double renderTime = std::chrono::duration<double>(Clock::now() - start).count();
    auto ref = before;
    for (int64_t i = 0; i < ref.frames(); ++i) ref.r[i] = ref.l[i] = .25f * (ref.l[i] + ref.r[i]);
    const double target = measureLoudness(ref).integrated;
    const double initial = std::fabs(measureLoudness(before).integrated - target);
    std::string error;
    double maxGap = 0;
    start = Clock::now();
    auto last = start;
    if (!matchReference(source, ref, s, 1, error, [&](double) {
          const auto now = Clock::now();
          maxGap = std::max(maxGap, std::chrono::duration<double>(now - last).count());
          last = now;
          return true;
        })) {
      std::fprintf(stderr, "%s\n", error.c_str());
      return 1;
    }
    const double elapsed = std::chrono::duration<double>(Clock::now() - start).count();
    const double finalError = std::fabs(measureLoudness(render(source, s)).integrated - target);
    std::printf("%d,%.0f,%.4f,%.1f,%.4f,%.1f,%.3f,%.4f,%.4f\n", rate, seconds, renderTime,
                seconds / renderTime, elapsed, seconds / elapsed, 1000 * maxGap, initial, finalError);
  }
}
