#include "checks.hpp"
#include "player.hpp"

#include <atomic>
#include <chrono>
#include <thread>

namespace test {
using namespace ebl;

using PlayerHandle = std::unique_ptr<ebl_player, decltype(&ebl_player_free)>;

static ebl_meters meters(ebl_player *p) {
  ebl_meters m{};
  ebl_player_meters(p, &m);
  return m;
}

void transport() {
  PlayerHandle owner(ebl_player_create(), ebl_player_free);
  auto *p = owner.get();
  CHECK(p && !ebl_player_try_set_source(p, nullptr));
  auto tone = signals::sine(48000, .1, 1000, -10);
  float left[4800], right[4800];
  auto play = [&](int frames) { ebl_player_render(p, left, right, frames); };
  auto zero = [&](int n) { return std::all_of(left, left + n, [](float f){ return f == 0; }); };
  ebl_player_set_playing(p, 1);
  play(4800);
  CHECK(zero(4800) && !meters(p).playing);
  {
    const auto h = handle(tone);
    CHECK(ebl_player_try_set_source(p, h.get()));
    CHECK(!ebl_player_try_set_source(p, nullptr));
  } // the player must retain both channels
  auto s = defaults();
  const auto stale = ebl_player_request(p), current = ebl_player_request(p);
  CHECK(!ebl_player_master(p, &s, stale, nullptr, 0, nullptr, nullptr));
  CHECK(ebl_player_master(p, &s, current, nullptr, 0, nullptr, nullptr));
  CHECK(meters(p).has_master && !meters(p).playing);
  ebl_player_set_playing(p, 1);
  play(4800);
  CHECK(!zero(4800) && !meters(p).playing);
  NEAR(meters(p).position_seconds, .1, 1e-12);
  ebl_player_set_playing(p, 1);
  play(1200);
  CHECK(meters(p).playing && !zero(1200));
  NEAR(meters(p).position_seconds, .025, 1e-12);
  ebl_player_set_playing(p, 0);
  play(127);
  play(1024);
  NEAR(meters(p).position_seconds, .025, 1e-12);
  ebl_player_seek(p, .075);
  play(1200);
  CHECK(zero(1200) && meters(p).has_master);
  NEAR(meters(p).position_seconds, .075, 1e-12);
  ebl_player_seek(p, NAN);
  NEAR(meters(p).position_seconds, .075, 1e-12);
  ebl_player_seek(p, 1e260);
  NEAR(meters(p).position_seconds, 4799. / 48000, 1e-12);
  ebl_player_seek(p, -1e260);
  NEAR(meters(p).position_seconds, 0, 0);
  ebl_player_set_playing(p, 1);
  ebl_player_set_loop(p, 1);
  play(4800);
  CHECK(meters(p).playing && meters(p).position_seconds == 0);
  play(1200);
  ebl_player_set_playing(p, 0);
  ebl_player_seek(p, 0);
  play(1024);
  CHECK(zero(1024) && meters(p).position_seconds == 0);
  const auto replacement = handle(signals::blank(16000, .2));
  ebl_player_set_source(p, replacement.get());
  auto reset = meters(p);
  CHECK(!reset.playing && !reset.has_master && reset.peak_l_db <= -120 && reset.lufs_momentary == -120);
  CHECK(!ebl_player_master(p, &s, current, nullptr, 0, nullptr, nullptr));
}

void comparison() {
  const auto in = signals::pinkNoise(16000, 3.5, -9, true);
  auto s = defaults();
  s.profile = 2;
  const auto out = render(in, s);
  ebl_stats exported{};
  analyze(out, exported);
  Player p;
  p.setSource(in);
  float left[4096], right[4096], mins[100], maxs[100];
  ebl_meters m{};
  ebl_stats stats{};
  p.setPlaying(true);
  p.render(left, right, 4096);
  CHECK(p.master(s, p.request(), &stats, 100, mins, maxs));
  NEAR(stats.true_peak_db, exported.true_peak_db, 1e-10);
  NEAR(stats.lufs_integrated, exported.lufs_integrated, 1e-10);
  NEAR(std::max(*std::max_element(maxs, maxs + 100), -*std::min_element(mins, mins + 100)),
       samplePeak(out), 1e-10);
  auto check = [&](int start, const Audio &expected) {
    p.render(left, right, 4096);
    CHECK(std::equal(left + 256, left + 4096, expected.l.begin() + start + 256));
    CHECK(std::equal(right + 256, right + 4096, expected.r.begin() + start + 256));
    p.meters(m);
    CHECK(m.has_master && m.playing);
  };
  check(4096, out);
  p.setOriginal(true);
  check(8192, in);
  p.setOriginal(false);
  check(12288, out);
  CHECK(m.lufs_momentary > -120 && m.lufs_short == -120);
  p.setLevelMatch(true);
  const double gain = std::min(dbToLin(measureLoudness(in).integrated - stats.lufs_integrated),
                               dbToLin(-stats.true_peak_db));
  p.render(left, right, 4096);
  for (int i = 256; i < 4096; ++i) NEAR(left[i], out.l[16384 + i] * gain, 1e-6);
  p.setLevelMatch(false);
  for (int i = 0; i < 7; ++i) p.render(left, right, 4096);
  p.meters(m);
  CHECK(m.lufs_short > -120);
  p.seek(0);
  p.render(left, right, 128);
  p.meters(m);
  CHECK(m.lufs_momentary == -120 && m.lufs_short == -120);
}

// One render thread, one worker and one control thread. Jobs are superseded
// and input buffers are replaced while the renderer is active.
void concurrency() {
  Player p;
  const auto a = signals::whiteNoise(16000, .32, -12, true);
  const auto b = signals::sine(48000, .16, 997, -9);
  p.setSource(a);
  p.setLoop(true);
  p.setPlaying(true);
  std::atomic<bool> stop{false}, invalid{false};
  std::atomic<int> callbacks{0};
  std::thread audio([&] {
    float l[251], r[251];
    while (!stop.load()) {
      p.render(l, r, 251);
      for (int j = 0; j < 251; ++j)
        if (!std::isfinite(l[j]) || !std::isfinite(r[j])) invalid = true;
      ++callbacks;
      std::this_thread::sleep_for(std::chrono::microseconds(50));
    }
  });
  while (!callbacks.load()) std::this_thread::yield();
  std::thread worker([&] {
    auto s = defaults();
    for (int i = 0; i < 24; ++i) {
      s.profile = i % 8;
      p.master(s, p.request(), nullptr, 0, nullptr, nullptr);
    }
  });
  for (int i = 0; i < 80; ++i) {
    if (i % 11 == 0) p.setSource(i % 2 ? a : b);
    p.setPlaying(i % 7 != 0);
    p.setOriginal(i % 5 == 0);
    p.setLevelMatch(i % 2 == 0);
    p.seek(.001 * (i % 100));
    ebl_meters m{};
    p.meters(m);
    if (m.position_seconds < 0 || m.position_seconds > .32) invalid = true;
    std::this_thread::sleep_for(std::chrono::microseconds(120));
  }
  worker.join();
  const bool complete = p.master(defaults(), p.request(), nullptr, 0, nullptr, nullptr);
  stop = true;
  audio.join();
  CHECK(complete && !invalid && callbacks > 0);
}

} // namespace test
