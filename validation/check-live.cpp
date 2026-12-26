// Device-independent streaming, timing, allocation and transport checks.
#include "../Sources/effbandlab-tests/checks.hpp"
#include "live.hpp"

#include <atomic>
#include <chrono>
#include <cstdlib>
#include <cstring>
#include <thread>

#ifdef EBL_WATCH_LIVE
namespace probe {
thread_local bool watch = false;
thread_local uint64_t events = 0;
}
void *operator new(std::size_t size) {
  if (probe::watch) ++probe::events;
  if (auto *p = std::malloc(size ? size : 1)) return p;
  throw std::bad_alloc();
}
void *operator new[](std::size_t size) { return ::operator new(size); }
void operator delete(void *p) noexcept {
  if (probe::watch) ++probe::events;
  std::free(p);
}
void operator delete[](void *p) noexcept { ::operator delete(p); }
void operator delete(void *p, std::size_t) noexcept { ::operator delete(p); }
void operator delete[](void *p, std::size_t) noexcept { ::operator delete(p); }
#endif

namespace {
using namespace ebl;
using Rows = std::vector<double>;
using Handle = std::unique_ptr<ebl_live, decltype(&ebl_live_free)>;
using PlayerHandle = std::unique_ptr<ebl_player, decltype(&ebl_player_free)>;
int count(const Rows &r) { return int(r.size()) / EBL_FX_STRIDE; }
void add(Rows &r, std::initializer_list<double> controls, double wet = 1, double dry = 0) {
  const auto i = r.size();
  r.resize(i + EBL_FX_STRIDE);
  std::copy(controls.begin(), controls.end(), r.begin() + i);
  r[i + 10] = wet;
  r[i + 11] = dry;
}
Rows rack() {
  Rows r;
  add(r, {1, -4.5});
  add(r, {2, 2, -3, 3.5, 2300, 140, 7000, 1.2, -.3});
  add(r, {3, 4, -2.4, 1, 0, 5, 1.2, -3.5, 0, 1.4});
  add(r, {4, 4, 110, 0, 1.2});
  add(r, {5, -24.9, 4.2, .001, .074, 6.1, .9});
  add(r, {6, -44, .005, .2, 46, .025});
  add(r, {7, 5200, -36, 5, 1.4});
  add(r, {8, 2.3, 13.5, 4800, 1.4, 100, .8}, .5, .65);
  add(r, {9, 12.3, 19.7, .8, .9, 105, 5100, 1.2, 1}, .5, .65);
  add(r, {10, .57, 1.6, 250});
  add(r, {11, 13, 3, 10400, .23}, .8, .2);
  add(r, {12, 1.4, 4, 12.3, .33, 115}, .45, .65);
  add(r, {13, 6.85}, .75, .25);
  add(r, {14, 3.2, .7, 128, 0});
  add(r, {15, 13, 4.5});
  add(r, {16, .81, .75, .2}, .45, .65);
  return r;
}
Rows row(const Rows &r, int i) {
  return Rows(r.begin() + (i - 1) * 12, r.begin() + i * 12);
}
Handle make(double rate, const Rows &r, const ebl_settings *s, double gain = -4.5) {
  Handle h(ebl_live_create(rate, r.data(), count(r), s, gain), ebl_live_free);
  CHECK(h);
  CHECK(ebl_live_latency(h.get()) == Live::estimate(rate, r.data(), count(r), Live::mastering(s)));
  return h;
}
Audio stream(const Audio &input, ebl_live *live, bool irregular) {
  const int latency = ebl_live_latency(live);
  Audio out;
  out.sampleRate = input.sampleRate;
  out.resize(input.frames());
  const int widths[] = {1, 7, 128, 2048, 29, 511, 13};
  int block = 0;
  for (int64_t at = 0; at < input.frames() + latency;) {
    const int n = int(std::min<int64_t>(irregular ? widths[block++ % 7] : 128,
                                        input.frames() + latency - at));
    float left[2048]{}, right[2048]{};
    for (int i = 0; i < n && at + i < input.frames(); ++i) {
      left[i] = input.l[at + i];
      right[i] = input.r[at + i];
    }
    CHECK(ebl_live_process(live, left, right, n));
    for (int i = 0; i < n; ++i) {
      const auto j = at + i - latency;
      CHECK(std::isfinite(left[i]) && std::isfinite(right[i]));
      if (j < 0) CHECK(left[i] == 0 && right[i] == 0);
      else { out.l[j] = left[i]; out.r[j] = right[i]; }
    }
    at += n;
  }
  return out;
}
double compare(const Audio &a, const Audio &b, int64_t skipEnd = 0) {
  CHECK(a.frames() == b.frames() && a.frames() > skipEnd);
  double error = 0;
  for (int64_t i = 0; i < a.frames() - skipEnd; ++i) {
    error = std::max(error, std::fabs(double(a.l[i]) - b.l[i]));
    error = std::max(error, std::fabs(double(a.r[i]) - b.r[i]));
  }
  return error;
}

void parity() {
  const auto rows = rack();
  int cases = 0;
  double worst = 0;
  for (int rate : {8000, 44100, 48000, 96000}) {
    const auto signal = signals::whiteNoise(rate, .18, -39, true);
    for (int code = 1; code <= 18; ++code) {
      Rows r;
      if (code <= 16) r = row(rows, code);
      if (code == 17) add(r, {13, -8}, .5, .4);
      if (code == 18) add(r, {13, 0});
      const auto live = make(rate, r, nullptr);
      const auto a = stream(signal, live.get(), true);
      ebl_live_reset(live.get());
      const auto b = stream(signal, live.get(), false);
      CHECK(compare(a, b) == 0);
      auto expected = signal;
      CHECK(fx::apply(expected, r.data(), count(r), {}, false));
      worst = std::max(worst, compare(a, expected));
      CHECK(worst < 1e-6);
      ++cases;
    }
    for (int i = 0; i < 8; ++i) {
      auto s = test::defaults();
      s.auto_gain = 0;
      s.profile = i;
      s.low_db = 1.25;
      s.high_db = -1.5;
      s.intensity = 62.4;
      s.match_enabled = 1;
      s.match_width = .83;
      s.match_gains_db[2] = .8;
      s.match_trim_db = -.5;
      auto live = make(rate, rows, &s);
      const auto a = stream(signal, live.get(), true);
      ebl_live_reset(live.get());
      const auto b = stream(signal, live.get(), false);
      CHECK(compare(a, b) == 0);
      auto expected = signal;
      CHECK(fx::apply(expected, rows.data(), count(rows), {}, false));
      expected = render(expected, s);
      // A continuing live delay or reverb sends audio to downstream
      // look-ahead after EOF. The finite offline rack trims each stage.
      worst = std::max(worst, compare(a, expected, ebl_live_latency(live.get())));
      CHECK(worst < 1e-6);
      ++cases;
      live = make(rate, {}, &s);
      const auto dryMaster = stream(signal, live.get(), true);
      worst = std::max(worst, compare(dryMaster, render(signal, s)));
      CHECK(worst < 1e-6);
      ++cases;
    }
  }
  std::printf("PASS  %d offline/live comparisons, irregular blocks and reset, max delta %.6g\n", cases, worst);
}

void safety() {
  const auto rows = rack();
  for (double sr : {7999., 384001., double(NAN), double(INFINITY)})
    CHECK(!ebl_live_create(sr, nullptr, 0, nullptr, 0));
  CHECK(!ebl_live_create(48000, nullptr, 1, nullptr, 0));
  CHECK(!ebl_live_create(48000, rows.data(), -1, nullptr, 0));
  CHECK(!ebl_live_create(48000, rows.data(), 41, nullptr, 0));
  CHECK(!ebl_live_create(48000, nullptr, 0, nullptr, 21));
  CHECK(!ebl_live_create(48000, nullptr, 0, nullptr, NAN));
  CHECK(!ebl_live_latency(nullptr));
  CHECK(!ebl_live_update(nullptr, nullptr, 0, nullptr, 0));
  ebl_live_reset(nullptr);
  ebl_live_free(nullptr);
  Rows huge;
  for (int i = 0; i < EBL_LIVE_MAX_STAGES; ++i) add(huge, {9, 4000, 4000});
  CHECK(!ebl_live_create(384000, huge.data(), count(huge), nullptr, 0));
  for (int i = 0; i < count(huge); ++i) huge[12 * i + 1] = huge[12 * i + 2] = 1;
  auto compact = make(384000, huge, nullptr);
  huge[1] = 4000;
  CHECK(!ebl_live_update(compact.get(), huge.data(), count(huge), nullptr, 0));
  auto h = make(48000, {}, nullptr);
  float x[]{NAN, INFINITY, -INFINITY, 1.5f}, y[]{-99, 99, .3f, .4f};
  CHECK(!ebl_live_process(nullptr, x, y, 1));
  CHECK(!ebl_live_process(h.get(), x, nullptr, 1));
  CHECK(!ebl_live_process(h.get(), x, x, 1));
  CHECK(!ebl_live_process(h.get(), x, x + 1, 2));
  for (int n : {-1, 0, 2049, INT32_MAX}) CHECK(!ebl_live_process(h.get(), x, y, n));
  CHECK(ebl_live_process(h.get(), x, y, 4));
  CHECK(x[0] == 0 && x[1] == 0 && x[2] == 0 && x[3] == 1.5);
  CHECK(y[0] == -64 && y[1] == 64 && y[2] == .3f && y[3] == .4f);
  Rows gain;
  add(gain, {1, 12});
  h = make(48000, gain, nullptr);
  auto signal = signals::whiteNoise(48000, .1, 0, true);
  auto expected = stream(signal, h.get(), false);
  CHECK(samplePeak(expected) > 3.8);
  const auto input = test::handle(signal);
  test::AudioHandle loud(ebl_apply_fx_headroom(input.get(), gain.data(), 1, nullptr, nullptr), ebl_audio_free);
  test::AudioHandle limited(ebl_apply_fx(input.get(), gain.data(), 1, nullptr, nullptr), ebl_audio_free);
  CHECK(loud && limited);
  for (int64_t i = 0; i < signal.frames(); ++i) {
    CHECK(ebl_audio_channel(loud.get(), 0)[i] == expected.l[i]);
    CHECK(ebl_audio_channel(loud.get(), 1)[i] == expected.r[i]);
    CHECK(std::fabs(ebl_audio_channel(limited.get(), 0)[i]) <= 1);
    CHECK(std::fabs(ebl_audio_channel(limited.get(), 1)[i]) <= 1);
  }
  gain[1] = NAN;
  CHECK(!ebl_live_update(h.get(), gain.data(), 1, nullptr, 0));
  CHECK(!ebl_live_update(h.get(), nullptr, 0, nullptr, 0));
  CHECK(compare(expected, stream(signal, h.get(), false)) == 0);
  Rows boosts;
  for (int i = 0; i < 40; ++i) add(boosts, {1, 36}, 2, 2);
  h = make(48000, boosts, nullptr);
  CHECK(samplePeak(stream(signal, h.get(), true)) <= 1e8);
  std::puts("PASS  arguments, headroom, 40-stage extremes, bounded delay storage and failed updates");
}

void edits() {
  Rows rows;
  add(rows, {1, 0});
  add(rows, {9, 10, 10, .5, 0, 0, 0, 1});
  auto h = make(48000, rows, nullptr);
  float l[2048]{}, r[2048]{};
  l[0] = .75;
  r[0] = -.375;
  CHECK(ebl_live_process(h.get(), l, r, 128));
  rows[1] = -12;
  CHECK(ebl_live_update(h.get(), rows.data(), 2, nullptr, 0));
  CHECK(ebl_live_process(h.get(), l + 128, r + 128, 1024));
  CHECK(l[480] == .75 && r[480] == -.375 && l[960] == .375);
  ebl_live_reset(h.get());
  std::fill_n(l, 2048, 0.f);
  std::fill_n(r, 2048, 0.f);
  CHECK(ebl_live_process(h.get(), l, r, 2048));
  for (int i = 0; i < 2048; ++i) CHECK(l[i] == 0 && r[i] == 0);

  rows.resize(12);
  rows[1] = 0;
  h = make(48000, rows, nullptr);
  std::fill_n(l, 2048, .75f);
  std::fill_n(r, 2048, -.75f);
  CHECK(ebl_live_process(h.get(), l, r, 1));
  rows[1] = -20;
  CHECK(ebl_live_update(h.get(), rows.data(), 1, nullptr, 0));
  CHECK(ebl_live_process(h.get(), l + 1, r + 1, 1024));
  for (int i = 1; i < 1025; ++i) {
    CHECK(l[i - 1] >= l[i] && l[i - 1] - l[i] < .002);
    CHECK(l[i] == -r[i]);
  }
  NEAR(l[384], .075, 1e-7);
  rows = row(rack(), 13);
  rows[1] = -7;
  rows[10] = 1;
  rows[11] = 0;
  h = make(48000, rows, nullptr);
  double previous = 0, worst = 0;
  for (int block = 0; block < 400; ++block) {
    if (block > 30 && !(block % 7)) {
      rows[1] = ((block / 7) % 5 - 2) * 5;
      CHECK(ebl_live_update(h.get(), rows.data(), 1, nullptr, 0));
    }
    for (int i = 0; i < 128; ++i)
      l[i] = r[i] = float(.5 * std::sin(2 * kPi * 75 * (block * 128 + i) / 48000));
    CHECK(ebl_live_process(h.get(), l, r, 128));
    for (int i = 0; i < 128; ++i) {
      worst = std::max(worst, std::fabs(l[i] - previous));
      previous = l[i];
    }
  }
  CHECK(worst < .02);
  std::printf("PASS  echoes and gain smoothing, pitch automation max sample step %.6g\n", worst);
}

void realtime() {
  auto rows = rack();
  auto s = test::defaults();
  auto h = make(48000, rows, &s);
  auto signal = signals::whiteNoise(48000, .35, -12, true);
  auto audio = test::handle(signal);
  PlayerHandle player(ebl_player_create(), ebl_player_free);
  CHECK(player && ebl_player_try_set_source(player.get(), audio.get()));
  CHECK(ebl_player_set_live(player.get(), rows.data(), count(rows), &s, -4.5));
  ebl_player_set_playing(player.get(), 1);
  ebl_player_set_loop(player.get(), 1);
  float l[128]{}, r[128]{};
  std::array<double, 1200> micros;
  using Clock = std::chrono::steady_clock;
  const auto first = Clock::now();
  int failures = 0;
#ifdef EBL_WATCH_LIVE
  probe::watch = true;
#endif
  for (int i = 0; i < int(micros.size()); ++i) {
    const auto t = Clock::now();
    std::copy_n(signal.l.data() + i % 100, 128, l);
    std::copy_n(signal.r.data() + i % 100, 128, r);
    if (i % 20 == 0) {
      s.profile = (i / 80) % 8;
      s.intensity = i % 99;
      s.low_db = (i / 20) % 12 - 6;
      rows[1] = i % 19 - 9;
      rows[14] = i % 14 - 7;
      rows[7 * 12 + 2] = i % 499;
      rows[7 * 12 + 6] = .5 + (i % 120) / 100.;
      rows[8 * 12 + 1] = 1 + i % 2000;
      rows[10 * 12 + 1] = i % 20;
      rows[12 * 12 + 1] = i % 23 - 11;
      failures += !ebl_live_update(h.get(), rows.data(), count(rows), &s, -4.5);
    }
    if (i == 750) ebl_live_reset(h.get());
    failures += !ebl_live_process(h.get(), l, r, 128);
    for (int j = 0; j < 128; ++j)
      failures += !(std::fabs(l[j]) <= 1 && std::fabs(r[j]) <= 1);
    micros[i] = std::chrono::duration<double, std::micro>(Clock::now() - t).count();
    ebl_player_render(player.get(), l, r, 128);
    for (int j = 0; j < 128; ++j)
      failures += !(std::isfinite(l[j]) && std::isfinite(r[j]));
  }
#ifdef EBL_WATCH_LIVE
  probe::watch = false;
  CHECK(probe::events == 0);
  std::puts("PASS  no C++ heap activity during processing, automation, reset or player render");
#endif
  CHECK(!failures);
  const double elapsed = std::chrono::duration<double>(Clock::now() - first).count();
  std::sort(micros.begin(), micros.end());
  std::printf("PASS  16 effects + master, 48 kHz, 128 frames: %.1f us median, %.1f us p99, "
              "%.2fx realtime combined for two streams\n", micros[600], micros[1188],
              2 * micros.size() * 128. / (48000 * elapsed));
}

void transport() {
  const int sr = 48000;
  auto signal = signals::whiteNoise(sr, .28, -28, true);
  const auto dry = test::handle(signal);
  PlayerHandle player(ebl_player_create(), ebl_player_free);
  const auto p = player.get();
  auto rows = rack();
  auto settings = test::defaults();
  settings.auto_gain = 0;
  CHECK(!ebl_player_set_live(p, rows.data(), count(rows), &settings, -4.5));
  CHECK(ebl_player_try_set_source(p, dry.get()));
  CHECK(ebl_player_set_live(p, rows.data(), count(rows), &settings, -4.5));
  auto h = make(sr, rows, &settings);
  CHECK(ebl_player_live_latency(p) == ebl_live_latency(h.get()));
  CHECK(!ebl_player_set_live(p, nullptr, 1, &settings, -4.5));
  const auto expected = stream(signal, h.get(), false);
  ebl_player_set_playing(p, 1);
  ebl_meters meter;
  ebl_player_meters(p, &meter);
  CHECK(meter.playing && meter.has_master && meter.position_seconds == 0);
  Audio heard = signal;
  ebl_player_render(p, heard.l.data(), heard.r.data(), 5000);
  for (int i = 490; i < 5000; ++i)
    CHECK(heard.l[i] == expected.l[i] && heard.r[i] == expected.r[i]);
  ebl_player_meters(p, &meter);
  NEAR(meter.position_seconds, 5000. / sr, 1e-12);
  CHECK(meter.peak_l_db > -100 && meter.peak_r_db > -100);
  ebl_player_set_original(p, 1);
  ebl_player_render(p, heard.l.data(), heard.r.data(), 1000);
  for (int i = 490; i < 1000; ++i)
    CHECK(heard.l[i] == signal.l[i + 5000] && heard.r[i] == signal.r[i + 5000]);
  ebl_player_set_original(p, 0);
  ebl_player_render(p, heard.l.data(), heard.r.data(), 1000);
  for (int i = 490; i < 1000; ++i)
    CHECK(heard.l[i] == expected.l[i + 6000] && heard.r[i] == expected.r[i + 6000]);
  auto request = ebl_player_request(p);
  CHECK(ebl_player_master(p, &settings, request, nullptr, 0, nullptr, nullptr));
  ebl_player_render(p, heard.l.data(), heard.r.data(), 1000);
  for (int i = 0; i < 1000; ++i)
    CHECK(heard.l[i] == expected.l[i + 7000] && heard.r[i] == expected.r[i + 7000]);
  ebl_player_set_loop(p, 1);
  ebl_player_seek(p, .26);
  ebl_player_render(p, heard.l.data(), heard.r.data(), 1440);
  ebl_player_meters(p, &meter);
  NEAR(meter.position_seconds, .01, 1e-12);
  CHECK(meter.has_master && meter.playing);
  ebl_player_set_playing(p, 0);
  ebl_player_render(p, heard.l.data(), heard.r.data(), 1024);
  ebl_player_meters(p, &meter);
  CHECK(!meter.playing);
  NEAR(meter.position_seconds, .01, 1e-12);
  ebl_player_clear_live(p);
  CHECK(!ebl_player_live_latency(p));
  CHECK(ebl_player_set_live(p, rows.data(), count(rows), &settings, -4.5));
  CHECK(ebl_player_try_set_source(p, dry.get()));
  ebl_player_meters(p, &meter);
  CHECK(!meter.has_master && !ebl_player_live_latency(p));

  // Enabling a unity live path during a level-matched transport must not
  // dip while waiting for the first offline measurement.
  Audio constant = signals::blank(sr, .4);
  for (auto *ch : {&constant.l, &constant.r}) std::fill(ch->begin(), ch->end(), .25f);
  auto flat = test::handle(constant);
  CHECK(ebl_player_try_set_source(p, flat.get()));
  ebl_player_set_level_match(p, 1);
  ebl_player_set_playing(p, 1);
  ebl_player_render(p, heard.l.data(), heard.r.data(), 600);
  CHECK(ebl_player_set_live(p, nullptr, 0, nullptr, 0));
  ebl_player_render(p, heard.l.data(), heard.r.data(), 600);
  for (int i = 0; i < 600; ++i) CHECK(heard.l[i] == .25f && heard.r[i] == .25f);
  // Once a quieter program has retired, it cannot reappear after a seek
  // while the latency of a new neutral pitch shifter is filling.
  Rows quiet, neutral;
  add(quiet, {1, -60});
  add(neutral, {13, 0});
  CHECK(ebl_player_set_live(p, quiet.data(), 1, nullptr, 0));
  ebl_player_render(p, heard.l.data(), heard.r.data(), 600);
  CHECK(heard.l[599] < .001f);
  CHECK(ebl_player_set_live(p, neutral.data(), 1, nullptr, 0));
  ebl_player_render(p, heard.l.data(), heard.r.data(), 600);
  CHECK(heard.l[599] == .25f);
  ebl_player_seek(p, .15);
  ebl_player_render(p, heard.l.data(), heard.r.data(), 128);
  NEAR(heard.l[127], .25 * 128 / 480, 1e-6);
  std::puts("PASS  latency-compensated player, meters, dry A/B, background renders, loop, seek and pause");
}

void concurrency() {
  auto a = test::handle(signals::whiteNoise(48000, .08, -15, true));
  PlayerHandle p(ebl_player_create(), ebl_player_free);
  CHECK(ebl_player_try_set_source(p.get(), a.get()));
  ebl_player_set_loop(p.get(), 1);
  ebl_player_set_playing(p.get(), 1);
  std::atomic<int> calls{0}, invalid{0};
  std::atomic<bool> stop{false};
  std::thread output([&] {
    float l[128], r[128];
    while (!stop.load()) {
      ebl_player_render(p.get(), l, r, 128);
      for (int i = 0; i < 128; ++i)
        if (!std::isfinite(l[i]) || !std::isfinite(r[i])) ++invalid;
      ++calls;
    }
  });
  auto s = test::defaults();
  auto r = row(rack(), 8);
  while (!calls.load()) std::this_thread::yield();
  for (int i = 0; i < 180; ++i) {
    s.profile = i % 8;
    r[1] = .1 + i * .01;
    r[2] = i;
    if (!ebl_player_set_live(p.get(), r.data(), 1, i % 7 ? &s : nullptr, -4.5)) ++invalid;
    if (!(i % 9)) ebl_player_clear_live(p.get());
    if (!(i % 13)) ebl_player_seek(p.get(), .03);
    if (!(i % 29)) {
      if (!ebl_player_try_set_source(p.get(), a.get())) ++invalid;
      ebl_player_set_playing(p.get(), 1);
    }
  }
  stop = true;
  output.join();
  CHECK(!invalid && calls > 0);
  std::printf("PASS  concurrent replacement, automation, clear, seek and %d render blocks\n", int(calls));
}

// Native reference for the freestanding module. Only generated test inputs.
void pipeStream() {
  int32_t header[4];
  while (std::fread(header, sizeof(header), 1, stdin) == 1) {
    const int n = header[0], sr = header[1], stages = header[2], profile = header[3];
    CHECK(n > 0 && n <= 100000 && stages >= 0 && stages <= EBL_LIVE_MAX_STAGES);
    Rows rows(stages * EBL_FX_STRIDE);
    if (stages) CHECK(std::fread(rows.data(), sizeof(double), rows.size(), stdin) == rows.size());
    Audio in;
    in.sampleRate = sr;
    in.resize(n);
    for (auto *ch : {&in.l, &in.r}) CHECK(std::fread(ch->data(), sizeof(float), n, stdin) == size_t(n));
    auto s = test::defaults();
    s.profile = profile;
    s.auto_gain = 0;
    s.intensity = 60;
    s.low_db = 1.1;
    s.high_db = -.7;
    s.ceiling_db = -1.5;
    s.match_enabled = 1;
    s.match_trim_db = -.5;
    s.match_width = .85;
    s.match_gains_db[1] = 1;
    auto h = make(sr, rows, profile < 0 ? nullptr : &s);
    const Audio out = stream(in, h.get(), true);
    for (auto *ch : {&out.l, &out.r}) CHECK(std::fwrite(ch->data(), sizeof(float), n, stdout) == size_t(n));
  }
}
} // namespace

int main(int argc, char **argv) {
  try {
    if (argc == 2 && std::strcmp(argv[1], "--pipe") == 0) { pipeStream(); return 0; }
    if (argc == 2 && std::strcmp(argv[1], "--threads") == 0) { concurrency(); return 0; }
    safety();
    parity();
    edits();
    realtime();
    transport();
    concurrency();
    return 0;
  } catch (const std::exception &e) {
    std::fprintf(stderr, "FAIL  %s\n", e.what());
    return 1;
  }
}
