// No hardware, imported files or host audio. C API versus an independent
// double-precision sum of offline per-clip insert renders.
#include "../Sources/effbandlab-tests/checks.hpp"
#include "fx.hpp"

#include <atomic>
#include <chrono>
#include <cstdlib>
#include <thread>

#ifdef EBL_WATCH_LIVE
namespace allocation {
thread_local bool watching = false;
thread_local uint64_t events = 0;
}
void *operator new(std::size_t size) {
  if (allocation::watching) ++allocation::events;
  if (auto *p = std::malloc(size ? size : 1)) return p;
  throw std::bad_alloc();
}
void *operator new[](std::size_t size) { return ::operator new(size); }
void operator delete(void *p) noexcept {
  if (allocation::watching) ++allocation::events;
  std::free(p);
}
void operator delete[](void *p) noexcept { ::operator delete(p); }
void operator delete(void *p, std::size_t) noexcept { ::operator delete(p); }
void operator delete[](void *p, std::size_t) noexcept { ::operator delete(p); }
#endif

namespace {
using namespace ebl;
using Rows = std::vector<double>;
using PlayerPtr = std::unique_ptr<ebl_player, decltype(&ebl_player_free)>;
using Stream = std::unique_ptr<ebl_live, decltype(&ebl_live_free)>;
using test::AudioHandle;
constexpr int sr = 48000;
int count(const Rows &fx) { return int(fx.size()) / EBL_FX_STRIDE; }
void add(Rows &fx, std::initializer_list<double> fields, double wet = 1, double dry = 0) {
  const auto at = fx.size();
  fx.resize(at + EBL_FX_STRIDE);
  std::copy(fields.begin(), fields.end(), fx.begin() + at);
  fx[at + 10] = wet;
  fx[at + 11] = dry;
}
Audio constant(int n, float l = 0, float r = 0, int rate = sr) {
  Audio a;
  a.sampleRate = rate;
  a.l.assign(n, l);
  a.r.assign(n, r);
  return a;
}
PlayerPtr player(int n, int rate = sr) {
  // The timeline has a conspicuous, unrelated value. A comparison bug,
  // muted-layer leak or accidental use of the source cannot pass unnoticed.
  const auto nominal = test::handle(constant(n, .68f, -.72f, rate));
  PlayerPtr p(ebl_player_create(), ebl_player_free);
  CHECK(p && ebl_player_try_set_source(p.get(), nominal.get()));
  return p;
}
ebl_layer layer(const AudioHandle &audio, int64_t offset = 0, double gain = 1, double pan = 0) {
  return {audio.get(), offset, gain, pan, 0, 0, nullptr, 0, 0};
}
void program(ebl_layer &row, const Rows &fx) {
  row.stages = fx.data();
  row.count = count(fx);
}
void callback(ebl_player *p, float *l, float *r, int n) {
#ifdef EBL_WATCH_LIVE
  allocation::watching = true;
#endif
  ebl_player_render(p, l, r, n);
#ifdef EBL_WATCH_LIVE
  allocation::watching = false;
  CHECK(!allocation::events);
#endif
}
Audio hear(ebl_player *p, int n) {
  auto a = constant(n);
  constexpr int widths[] = {1, 96, 273, 3073, 13, 128, 7, 151};
  for (int i = 0, block = 0; i < n;) {
    const int k = std::min(n - i, widths[block++ % 8]);
    callback(p, a.l.data() + i, a.r.data() + i, k);
    i += k;
  }
  return a;
}
void same(const Audio &actual, const Audio &expected, int from = 0, double tolerance = 0) {
  CHECK(actual.frames() == expected.frames() && actual.frames() > from);
  for (int i = from; i < actual.frames(); ++i) {
    NEAR(actual.l[i], expected.l[i], tolerance);
    NEAR(actual.r[i], expected.r[i], tolerance);
  }
}
Audio contents(const ebl_audio *h) {
  CHECK(h && ebl_audio_frames(h) > 0);
  auto out = constant(int(ebl_audio_frames(h)), 0, 0, int(ebl_audio_sample_rate(h)));
  std::copy_n(ebl_audio_channel(h, 0), out.frames(), out.l.begin());
  std::copy_n(ebl_audio_channel(h, 1), out.frames(), out.r.begin());
  return out;
}
Audio mix(const ebl_layer *layers, int size, int frames, int rate = sr) {
  AudioHandle h(ebl_mix_layers(layers, size, rate, frames, nullptr, nullptr), ebl_audio_free);
  CHECK(h && ebl_audio_sample_rate(h.get()) == rate && ebl_audio_frames(h.get()) == frames);
  return contents(h.get());
}
Audio process(Audio a, const Rows &fx) {
  CHECK(fx::apply(a, fx.data(), count(fx), {}, false));
  return a;
}
Rows compensated() {
  Rows fx;
  add(fx, {9, 6, 11, .67, .5, 0, 0, 1}, .6, .7);
  add(fx, {11, 7, -5, 11400, .32}, .83, .17);
  add(fx, {13, -4.5}, .8, .25);
  add(fx, {8, 1.3, 3.5, 4500, 1, 100, .9}, .35, .83);
  add(fx, {11, 3, -3, 9400, .23}, .6, .35);
  return fx;
}
void finite() {
  const Rows fx = compensated();
  int cases = 0;
  for (int rate : {8000, 44100, 48000, 96000}) {
    for (int frames : {1, 73, 1033, 5271}) {
      auto in = signals::whiteNoise(rate, double(frames) / rate, -29, true);
      CHECK(in.frames() == frames);
      in.l.back() = .41f;
      in.r.back() = -.27f;
      auto s = test::defaults();
      s.auto_gain = 0;
      s.profile = cases % 8;
      s.input_gain_db = -8;
      Stream h(ebl_live_create(rate, fx.data(), count(fx), &s, -8), ebl_live_free);
      CHECK(h);
      const int latency = ebl_live_latency(h.get());
      const auto expected = render(process(in, fx), s);
      auto actual = constant(frames);
      for (int at = 0; at < frames + latency + 257;) {
        float l[47], r[47];
        for (int i = 0; i < 47; ++i) {
          l[i] = at + i < frames ? in.l[at + i] : .95f;
          r[i] = at + i < frames ? in.r[at + i] : -.93f;
        }
        CHECK(ebl_live_process_finite(h.get(), l, r, 47, frames - at));
        for (int i = 0; i < 47; ++i) {
          const int j = at + i - latency;
          if (j < 0 || j >= frames) CHECK(l[i] == 0 && r[i] == 0);
          else { actual.l[j] = l[i]; actual.r[j] = r[i]; }
        }
        at += 47;
      }
      same(actual, expected);
      ++cases;
    }
  }
  std::printf("PASS  %d finite drains including one-frame inputs, signed remaining and nonzero padding\n", cases);
}

void parity() {
  const Rows a = compensated();
  Rows b, master;
  add(b, {14, 4.3, .7, 203, 0});
  add(b, {11, 5, -4, 9350, .13});
  add(b, {15, 13, 3.5});
  add(master, {9, 13, 9, .43, .2, 50, 4000, 1}, .6, .5);
  add(master, {11, 6.5, -4, 7600, .18}, .65, .35);
  for (int rate : {8000, 44100, 48000, 96000}) {
    const auto inA = signals::whiteNoise(rate, .139, -39, true);
    const auto inB = signals::whiteNoise(rate, .157, -38, true);
    const auto inC = signals::whiteNoise(rate, .081, -37, false);
    const auto hA = test::handle(inA), hB = test::handle(inB), hC = test::handle(inC);
    const int n = int(inB.frames()) + 887;
    ebl_layer rows[] = {layer(hA, 173, .8, .26), layer(hB, 887, .62, -.35),
                        layer(hC, 0, .5, .5)};
    program(rows[0], a);
    program(rows[1], b);
    const auto x = process(inA, a), y = process(inB, b);
    auto expected = constant(n, 0, 0, rate);
    for (int i = 0; i < n; ++i) {
      double l = 0, r = 0;
      if (i >= 173 && i < x.frames() + 173) {
        l += x.l[i - 173] * (.8 * .74);
        r += x.r[i - 173] * .8;
      }
      if (i >= 887) {
        l += y.l[i - 887] * .62;
        r += y.r[i - 887] * (.62 * .65);
      }
      if (i < inC.frames()) { l += inC.l[i] * .25; r += inC.r[i] * .5; }
      expected.l[i] = float(l);
      expected.r[i] = float(r);
    }
    same(mix(rows, 3, n, rate), expected);
    const auto inserted = process(expected, master);
    auto p = player(n, rate);
    const int fade = rate / 100 + 2;
    for (int profile = -2; profile < 8; ++profile) {
      auto s = test::defaults();
      s.profile = std::max(profile, 0);
      s.auto_gain = 0;
      s.intensity = 62;
      s.match_enabled = 1;
      s.match_width = .92;
      s.match_trim_db = -.7;
      s.match_gains_db[4] = 1.2;
      const bool bypass = profile == -2;
      CHECK(ebl_player_set_layers(p.get(), rows, 3, bypass ? nullptr : master.data(),
                                 bypass ? 0 : count(master), bypass ? nullptr : &s, -4.5));
      const int latency = int(std::lround(.04 * rate) + std::lround(.008 * rate)) + 3 +
                          2 * 48 + (bypass ? 0 : int(std::lround(.002 * rate)) + 63 + 48);
      CHECK(ebl_player_live_latency(p.get()) == latency);
      ebl_player_set_original(p.get(), profile == -1);
      ebl_player_set_playing(p.get(), 1);
      auto heard = hear(p.get(), n);
      same(heard, profile < 0 ? expected : render(inserted, s), fade);
      ebl_meters meters{};
      ebl_player_meters(p.get(), &meters);
      CHECK(!meters.playing);
      NEAR(meters.position_seconds, double(n) / rate, 1e-12);
    }
    same(contents(hA.get()), inA);
    same(contents(hB.get()), inB);
    same(contents(hC.get()), inC);
  }
  std::puts("PASS  independent layer sum, 40 exact playback comparisons through EOF at four rates");
}

void boundaries() {
  const int n = 6111;
  auto clip = test::handle(constant(n, .75f, -.5f));
  auto other = test::handle(constant(n, .5f, .125f, 44100));
  auto p = player(n);
  ebl_layer rows[EBL_MAX_LAYERS];
  Rows gain;
  for (int i = 0; i < EBL_FX_MAX_STAGES; ++i) add(gain, {1, 0});
  for (int i = 0; i < EBL_MAX_LAYERS; ++i) {
    rows[i] = layer(clip, 0, 16);
    rows[i].id = i + 1;
    program(rows[i], gain);
  }
  same(mix(rows, 8, n), constant(n, 96, -64));
  CHECK(ebl_player_set_layers(p.get(), rows, 8, nullptr, 0, nullptr, 0));
  auto valid = rows[0];
  auto reject = [&](int size = 8) {
    CHECK(!ebl_mix_layers(rows, size, sr, n, nullptr, nullptr));
    CHECK(!ebl_player_set_layers(p.get(), rows, size, nullptr, 0, nullptr, 0));
    rows[0] = valid;
  };
  reject(0);
  reject(9);
  rows[0].id = 2; reject();
  rows[0].offset_frames = -1; reject();
  rows[0].offset_frames = 1; reject();
  rows[0].offset_frames = INT64_MAX; reject();
  rows[0].gain = NAN; reject();
  rows[0].gain = 16.01; reject();
  rows[0].gain = -.1; reject();
  rows[0].pan = INFINITY; reject();
  rows[0].pan = -1.01; reject();
  rows[0].mute = -1; reject();
  rows[0].solo = 2; reject();
  rows[0].stages = nullptr; reject();
  rows[0].count = 21; reject();
  rows[0].count = -1; reject();
  rows[0].audio = nullptr; reject();
  rows[0].audio = other.get(); reject();
  gain[5] = std::nan(""); reject(); gain[5] = 0;
  CHECK(!ebl_mix_layers(nullptr, 1, sr, n, nullptr, nullptr));
  CHECK(!ebl_mix_layers(rows, 8, NAN, n, nullptr, nullptr));
  CHECK(!ebl_mix_layers(rows, 8, sr, kMaxFrames + 1, nullptr, nullptr));
  CHECK(!ebl_mix_layers(rows, 8, sr, 0, nullptr, nullptr));
  CHECK(!ebl_player_set_layers(p.get(), rows, 8, gain.data(), 21, nullptr, 0));
  CHECK(!ebl_player_set_layers(p.get(), rows, 8, gain.data(), 20, nullptr, 20.01));
  ebl_player_set_playing(p.get(), 1);
  same(hear(p.get(), n), constant(n, 96, -64), 490);
  Rows trim;
  add(trim, {1, -40});
  CHECK(ebl_player_set_layers(p.get(), rows, 8, trim.data(), 1, nullptr, 0));
  ebl_player_set_playing(p.get(), 1);
  same(hear(p.get(), n), constant(n, .96f, -.64f), 490);
  rows[1].solo = rows[1].mute = 1;
  same(mix(rows, 8, n), constant(n));
  rows[2].solo = 1;
  rows[2].gain = .25;
  rows[2].pan = 1;
  rows[3].solo = 1;
  rows[3].gain = .75;
  rows[3].pan = -1;
  same(mix(rows, 8, n), constant(n, .5625f, -.125f));
  CHECK(ebl_player_set_layers(p.get(), rows, 8, gain.data(), 20, nullptr, 0));
  struct Progress {
    double last = -1, stop;
    ebl_layer *row;
    double *gain;
  };
  const auto progress = [](double value, void *ctx) -> int32_t {
    auto &p = *static_cast<Progress *>(ctx);
    CHECK(value >= 0 && value > p.last && value <= 1);
    p.last = value;
    if (p.row) {
      p.row->gain = 0;
      p.gain[1] = -60;
    }
    return value < p.stop;
  };
  for (double stop : {0., .4, 1.}) {
    Progress state{-1, stop, nullptr, nullptr};
    CHECK(!ebl_mix_layers(rows, 8, sr, n, progress, &state));
    CHECK(state.last >= stop);
  }
  Progress state{-1, 1.1, rows + 3, gain.data()};
  AudioHandle captured(ebl_mix_layers(rows, 8, sr, n, progress, &state), ebl_audio_free);
  CHECK(state.last == 1);
  same(contents(captured.get()), constant(n, .5625f, -.125f));
  gain.clear();
  clip.reset();
  ebl_player_set_playing(p.get(), 1);
  same(hear(p.get(), n), constant(n, .5625f, -.125f), 490);
  std::puts("PASS  180 inserts, immutable plans, lifetime, invalid inputs, solo, mute, balance and cancellation");
}

void budget() {
  auto clip = test::handle(constant(2213, 0, 0, 384000));
  ebl_layer rows[8];
  Rows delay;
  add(delay, {9, 4000, 4000, .4});
  for (auto &r : rows) { r = layer(clip); program(r, delay); }
  auto p = player(2213, 384000);
  // Valid individual racks, rejected aggregate (8 x 23.4 MiB of taps).
  CHECK(!ebl_player_set_layers(p.get(), rows, 8, nullptr, 0, nullptr, 0));
  CHECK(!ebl_mix_layers(rows, 8, 384000, 2213, nullptr, nullptr));
  delay[1] = delay[2] = 3;
  CHECK(ebl_player_set_layers(p.get(), rows, 8, nullptr, 0, nullptr, 0));
  same(mix(rows, 8, 2213, 384000), constant(2213));
  std::puts("PASS  graph storage rejection and compact adjustable delay storage at 384 kHz");
}

void automation() {
  const int n = 19671;
  auto impulse = constant(n);
  impulse.l[512] = .75f;
  impulse.r[512] = -.25f;
  auto dry = test::handle(impulse);
  auto floor = test::handle(constant(n, .125f, -.25f));
  Rows fx;
  add(fx, {1, 0});
  add(fx, {9, 75, 75, .5, 0, 0, 0, 1});
  ebl_layer rows[] = {layer(dry), layer(floor)};
  program(rows[0], fx);
  auto p = player(n);
  auto commit = [&] { CHECK(ebl_player_set_layers(p.get(), rows, 2, nullptr, 0, nullptr, 0)); };
  commit();
  ebl_player_set_playing(p.get(), 1);
  same(hear(p.get(), 1024), constant(1024, .125f, -.25f), 490);
  // The first echo has not emerged. A rebuilt stream would lose it.
  fx[1] = -12;
  rows[0].gain = .5;
  rows[1].pan = -1;
  commit();
  const auto edit = hear(p.get(), 3500);
  for (int i = 1; i < 384; ++i) {
    CHECK(edit.r[i] >= edit.r[i - 1]);
    CHECK(edit.r[i] - edit.r[i - 1] < .001);
  }
  CHECK(edit.r[383] == 0 && edit.l[383] == .125f);
  const int echo = 512 + 3600 - 1024;
  CHECK(edit.l[echo] == .5f && edit.r[echo] == -.125f);
  rows[0].solo = 1;
  commit();
  const auto solo = hear(p.get(), 3610);
  CHECK(solo.l[385] == 0);
  const int echo2 = echo + 3600 - 3500;
  CHECK(solo.l[echo2] == .1875f && solo.r[echo2] == -.0625f);
  rows[0].mute = 1;
  commit();
  same(hear(p.get(), 3810), constant(3810), 385);
  rows[0].mute = rows[0].solo = 0;
  rows[1].pan = .5;
  commit();
  const auto resume = hear(p.get(), 3500);
  const int echo4 = echo2 + 7200 - 3610 - 3810;
  CHECK(resume.l[echo4] == .109375f && resume.r[echo4] == -.265625f);
  std::puts("PASS  independent automation, 8 ms ramps, mute, solo and echo feedback across edits");
}

void comparison() {
  constexpr int n = sr;
  auto raw = signals::whiteNoise(sr, 1, -36, true);
  const auto h = test::handle(raw);
  ebl_layer row = layer(h);
  Rows drive;
  add(drive, {1, 20 * std::log10(2.)});
  auto p = player(n);
  CHECK(ebl_player_set_layers(p.get(), &row, 1, drive.data(), 1, nullptr, 0));
  const auto input = test::handle(process(raw, drive));
  const auto mismatch = test::handle(constant(n - 1));
  auto settings = test::defaults();
  settings.bypass = 1;
  auto request = ebl_player_request(p.get());
  ebl_stats stats{};
  CHECK(!ebl_player_master_with_mix(p.get(), input.get(), mismatch.get(), &settings,
                                  request, &stats, 0, nullptr, nullptr));
  CHECK(ebl_player_master_with_mix(p.get(), input.get(), h.get(), &settings,
                                 request, &stats, 0, nullptr, nullptr));
  CHECK(stats.lufs_integrated > -70 && stats.lufs_integrated < -20);
  // Supply a different rendered take without changing the live program.
  ebl_player_set_level_match(p.get(), 1);
  ebl_player_set_playing(p.get(), 1);
  const auto heard = hear(p.get(), 5087);
  for (int i = 490; i < heard.frames(); ++i) {
    NEAR(heard.l[i], raw.l[i], 1e-7);
    NEAR(heard.r[i], raw.r[i], 1e-7);
  }
  request = ebl_player_request(p.get());
  CHECK(ebl_player_master_with_mix(p.get(), h.get(), h.get(), &settings,
                                 request, &stats, 0, nullptr, nullptr));
  ebl_player_set_level_match(p.get(), 0);
  const auto second = hear(p.get(), 1789);
  for (int i = 490; i < second.frames(); ++i) {
    CHECK(second.l[i] == 2 * raw.l[i + 5087]);
    CHECK(second.r[i] == 2 * raw.r[i + 5087]);
  }
  ebl_player_set_original(p.get(), 1);
  const auto third = hear(p.get(), 2013);
  for (int i = 490; i < third.frames(); ++i)
    CHECK(third.l[i] == raw.l[i + 5087 + 1789] && third.r[i] == raw.r[i + 5087 + 1789]);
  std::puts("PASS  background level matching against the layer sum, live priority and Mix/Master");
}

void looping() {
  auto src = constant(7);
  src.l[0] = .375f;
  src.r[6] = -.42f;
  auto h = test::handle(src);
  auto off = test::handle(constant(17, .7f, .9f));
  ebl_layer rows[] = {layer(h, 10), layer(off)};
  rows[1].mute = 1;
  Rows pitch;
  // Neutral pitch retains a long latency relative to the entire loop.
  add(pitch, {13, 0});
  program(rows[0], pitch);
  auto p = player(17);
  ebl_player_set_loop(p.get(), 1);
  CHECK(ebl_player_set_layers(p.get(), rows, 2, nullptr, 0, nullptr, 0));
  ebl_player_set_playing(p.get(), 1);
  auto check = [&](int n, int offset) {
    const auto heard = hear(p.get(), n);
    for (int i = 0; i < n; ++i) {
      const int at = (i + offset) % 17;
      if (at != 10) CHECK(heard.l[i] == 0);
      if (at != 16) CHECK(heard.r[i] == 0);
      if (i > 490 && at == 10) NEAR(heard.l[i], .375, 1e-7);
      if (i > 490 && at == 16) NEAR(heard.r[i], -.42, 1e-7);
    }
  };
  check(14013, 0);
  ebl_player_seek(p.get(), 9. / sr);
  check(9901, 9);
  ebl_meters meters{};
  ebl_player_meters(p.get(), &meters);
  NEAR(meters.position_seconds, double((9901 + 9) % 17) / sr, 1e-12);
  std::puts("PASS  17-frame loop, sample offsets, long latency, seek and no muted fallback leakage");
}

void replay() {
  constexpr int rate = 24000, n = 13531;
  auto a = test::handle(signals::whiteNoise(rate, 3400. / rate, -35, true));
  auto b = test::handle(signals::whiteNoise(rate, 13200. / rate, -33, true));
  ebl_layer layers[] = {layer(a, 537, 1, -.4), layer(b, 331, 1, .2)};
  Rows first, second, master;
  auto echo = [](Rows &r) { add(r, {9, 1, 3, .15, 0, 0, 0, 1}, .7, .3); };
  echo(first); add(first, {13, 5.25}, .8, .2); echo(first);
  echo(second);
  echo(master); add(master, {13, -4.125}); echo(master);
  program(layers[0], first);
  program(layers[1], second);
  auto settings = test::defaults();
  settings.auto_gain = 0;
  settings.input_gain_db = -10;
  const auto sum = mix(layers, 2, n, rate);
  const auto mastered = render(process(sum, master), settings);
  auto p = player(n, rate);
  CHECK(ebl_player_set_layers(p.get(), layers, 2, master.data(), 3, &settings, -10));
  CHECK(ebl_player_live_latency(p.get()) == 2421);
  for (int pass = 0; pass < 6; ++pass) {
    const bool original = pass % 2;
    ebl_player_set_original(p.get(), original);
    if (pass < 4) ebl_player_seek(p.get(), 0);
    ebl_player_set_playing(p.get(), 1);
    auto heard = constant(n);
    constexpr int sizes[] = {1, 73, 313, 744, 2048, 111, 3055};
    for (int i = 0, block = 0; i < n;) {
      const int k = std::min(n - i, sizes[block++ % 7]);
      callback(p.get(), heard.l.data() + i, heard.r.data() + i, k);
      i += k;
    }
    same(heard, original ? sum : mastered);
    ebl_player_set_playing(p.get(), 0);
  }
  std::puts("PASS  2421-frame layered latency, exact repeated Mix and Master, explicit seek and EOF replay");
}

void quietSeek() {
  constexpr int n = 16384;
  auto h = test::handle(constant(n, .5f, -.25f));
  Rows fx;
  add(fx, {13, 0}); add(fx, {13, 0}); add(fx, {1, -96});
  ebl_layer layers[] = {layer(h), layer(h)};
  program(layers[0], fx);
  layers[1].mute = 1;
  auto settings = test::defaults();
  settings.auto_gain = 0;
  settings.input_gain_db = 0;
  for (int strategy = 0; strategy < 3; ++strategy) {
    auto p = player(n);
    ebl_player_set_original(p.get(), strategy == 0);
    if (strategy == 2) {
      CHECK(ebl_player_try_set_source(p.get(), h.get()));
      CHECK(ebl_player_set_live(p.get(), fx.data(), 3, &settings, 0));
    } else CHECK(ebl_player_set_layers(p.get(), layers, 2, nullptr, 0, &settings, 0));
    for (int pass = 0; pass < 3; ++pass) {
      if (pass == 2) {
        ebl_player_set_playing(p.get(), 0);
        (void)hear(p.get(), 1000);
      } else ebl_player_seek(p.get(), pass ? .02 : .1);
      if (pass != 1) ebl_player_set_playing(p.get(), 1);
      float l[128], r[128];
      double peak = 0;
      for (int block = 0; block < 48; ++block) {
        callback(p.get(), l, r, 128);
        for (int j = 0; j < 128; ++j)
          peak = std::max<double>(peak, std::max(std::abs(l[j]), std::abs(r[j])));
        if (!block) CHECK(l[127] != 0);
      }
      CHECK(peak > 1.e-6 && peak < .0001);
    }
  }
  std::puts("PASS  no dry leak through -96 dB inserts after stopped seek, playing seek or pause/resume");
}

void longPreroll() {
  constexpr int n = 12288;
  auto h = test::handle(constant(n, .5f, -.25f));
  Rows fx;
  for (int i = 0; i < 8; ++i) add(fx, {13, 0});
  add(fx, {1, -96});
  auto row = layer(h);
  program(row, fx);
  auto p = player(n);
  CHECK(ebl_player_set_layers(p.get(), &row, 1, nullptr, 0, nullptr, 0));
  ebl_player_seek(p.get(), .06);
  ebl_player_set_playing(p.get(), 1);
  for (int mode = 0; mode < 2; ++mode) {
    if (mode) ebl_player_set_loop(p.get(), 1);
    ebl_meters meters{};
    ebl_player_meters(p.get(), &meters);
    const double start = meters.position_seconds;
    float l[128], r[128];
    int silent = 0;
    for (;;) {
      int32_t advanced = -1;
      const auto at = ebl_player_render_timed(p.get(), l, r, 128, &advanced);
      CHECK(at == std::llround(start * sr));
      CHECK(advanced == (l[127] == 0 ? 0 : 128));
      ebl_player_meters(p.get(), &meters);
      CHECK(meters.playing);
      if (l[127] != 0) break;
      for (int i = 0; i < 128; ++i) CHECK(l[i] == 0 && r[i] == 0);
      NEAR(meters.position_seconds, start, 1.e-12);
      CHECK(++silent < 100);
    }
    CHECK(silent > 0);
    NEAR(meters.position_seconds, start + 128. / sr, 1.e-12);
    NEAR(l[0], .5 * dbToLin(-96) / 480., 1.e-12);
    NEAR(r[0], -.25 * dbToLin(-96) / 480., 1.e-12);
  }
  std::puts("PASS  extended pitch preroll holds the requested frame and never exposes untreated audio");
}

void timedTransport() {
  float l[128]{}, r[128]{};
  int32_t advanced = -1;
  CHECK(!ebl_player_render_timed(nullptr, l, r, 128, &advanced) && advanced == 0);
  auto p = player(191);
  auto read = [&](int64_t start, int32_t valid) {
    const auto frame = ebl_player_render_timed(p.get(), l, r, 128, &advanced);
    CHECK(frame == start && advanced == valid);
  };
  read(0, 0);
  ebl_player_set_playing(p.get(), 1);
  read(0, 128);
  read(128, 63);
  read(191, 0);
  ebl_player_set_playing(p.get(), 1);
  ebl_player_seek(p.get(), 175. / sr);
  ebl_player_set_loop(p.get(), 1);
  read(175, 128);
  read(112, 128);
  ebl_player_set_playing(p.get(), 0);
  read(49, 0);
  read(49, 0);
  CHECK(ebl_player_render_timed(p.get(), l, r, 128, nullptr) == 49);
  std::puts("PASS  timed monitor callback at EOF, seek, loop, pause and release");
}

void rapidReplacements() {
  const auto source = test::handle(constant(sr, .5f, -.25f));
  // The first layered live program replaces an audible low-level dry
  // timeline. The incoming pre-master mix is 100 times louder.
  {
    PlayerPtr p(ebl_player_create(), ebl_player_free);
    const auto nominal = test::handle(constant(sr, .005f, -.0025f));
    CHECK(ebl_player_try_set_source(p.get(), nominal.get()));
    ebl_player_set_playing(p.get(), 1);
    const auto previous = hear(p.get(), 1024);
    auto clip = layer(source);
    Rows master;
    add(master, {1, -96});
    CHECK(ebl_player_set_layers(p.get(), &clip, 1, master.data(), 1, nullptr, 0));
    const auto heard = hear(p.get(), 1024);
    NEAR(heard.l[0], previous.l.back(), 1.e-9);
    NEAR(heard.r[0], previous.r.back(), 1.e-9);
    CHECK(samplePeak(heard) < .0051 && heard.l[480] < .00001);
  }
  for (int mode = 0; mode < 4; ++mode) {
    PlayerPtr p(ebl_player_create(), ebl_player_free);
    CHECK(ebl_player_try_set_source(p.get(), source.get()));
    auto s = test::defaults();
    s.auto_gain = 0;
    const auto *master = (mode & 1) ? &s : nullptr;
    auto clip = layer(source);
    Rows fx;
    add(fx, {1, -96}); add(fx, {1, 0}); add(fx, {1, 0}); add(fx, {1, 0});
    auto set = [&](int count) {
      if (mode & 2)
        CHECK(ebl_player_set_layers(p.get(), &clip, 1, fx.data(), count, master, -4.5));
      else CHECK(ebl_player_set_live(p.get(), fx.data(), count, master, -4.5));
    };
    set(1);
    ebl_player_set_playing(p.get(), 1);
    auto before = hear(p.get(), 4096);
    CHECK(samplePeak(before) < .0001);
    // Two to four replacements between callbacks. Only the last two
    // graphs can still exist, neither is the one that was audible.
    for (int n = 2; n <= 4; ++n) {
      for (int i = 0; i < n; ++i) set(2 + i % 3);
      const auto next = hear(p.get(), 1024);
      CHECK(next.l.front() == before.l.back() && next.r.front() == before.r.back());
      CHECK(samplePeak(next) < .0001);
      set(1);
      before = hear(p.get(), 1024);
      CHECK(samplePeak(before) < .0001);
    }
    // Interrupt a fade to a loud program after only its first frame. The
    // never-audible loud program must not become the next fade source.
    fx[1] = 0;
    set(2);
    CHECK(samplePeak(hear(p.get(), 1)) < .0001);
    fx[1] = -96;
    set(3);
    CHECK(samplePeak(hear(p.get(), 128)) < .0001);
    // A normal single change still crossfades across the full 10 ms.
    if (!master) {
      fx[1] = 0;
      set(1);
      auto normal = hear(p.get(), 641);
      CHECK(normal.l[0] < .0001 && normal.l[240] > .24 && normal.l[240] < .26);
      CHECK(normal.l[480] == .5f && normal.r[480] == -.25f);
    }
  }
  std::puts("PASS  rapid live replacements, interrupted transitions and ordinary 10 ms fades");
}

void concurrency() {
  auto h = test::handle(signals::whiteNoise(sr, .12, -38, true));
  const int n = int(ebl_audio_frames(h.get())) + 512;
  auto p = player(n);
  Rows group;
  add(group, {1, 0});
  add(group, {4, 4, 115, 0, 1.3});
  add(group, {5, -33, 3.2, .01, .16, 4, 1});
  add(group, {11, 3, -3, 8500});
  Rows echo;
  add(echo, {9, 10, 15, .4, 0, 0, 0, 1}, .4, .7);
  Rows master;
  add(master, {11, 4, -3, 13500});
  auto s = test::defaults();
  s.auto_gain = 0;
  ebl_layer rows[8];
  for (int i = 0; i < 8; ++i) {
    rows[i] = layer(h, 41 * i, .25);
    rows[i].id = i + 1;
    program(rows[i], i ? group : echo);
  }
  const auto commit = [&] {
    return ebl_player_set_layers(p.get(), rows, 8, master.data(), 1, &s, s.input_gain_db);
  };
  ebl_player_set_loop(p.get(), 1);
  CHECK(commit());
  ebl_player_set_playing(p.get(), 1);
  std::atomic<bool> done{false};
  std::atomic<int> callbacks{0}, failures{0};
  std::thread worker([&] {
    float l[128], r[128];
    while (!done.load()) {
      callback(p.get(), l, r, 128);
      for (int j = 0; j < 128; ++j)
        if (!std::isfinite(l[j]) || !std::isfinite(r[j])) ++failures;
      ++callbacks;
    }
  });
  while (!callbacks.load()) std::this_thread::yield();
  for (int i = 0; i < 300; ++i) {
    auto &voice = rows[i % 8];
    voice.gain = .1 + .02 * (i % 50);
    voice.pan = .05 * (i % 41 - 20);
    voice.mute = i % 23 == 0;
    voice.solo = i % 57 == 0;
    if (!(i % 19)) voice.offset_frames = (i * 13) % 508;
    if (!(i % 31)) ebl_player_seek(p.get(), .0001 * i);
    if (!(i % 17)) ebl_player_set_original(p.get(), (i / 17) % 2);
    if (!(i % 41)) s.profile = (s.profile + 1) % 8;
    group[1] = .07 * (i % 83 - 42);
    echo[1] = 5 + (i % 89);
    s.intensity = 42 + i % 49;
    if (!commit()) ++failures;
    if (!(i % 47)) {
      auto bad = voice;
      bad.pan = NAN;
      if (ebl_player_set_layers(p.get(), &bad, 1, nullptr, 0, nullptr, 0)) ++failures;
    }
  }
  done.store(true);
  worker.join();
  CHECK(!failures.load() && callbacks.load() > 1);
  std::printf("PASS  concurrent layer edits and publication during %d blocks\n", callbacks.load());
#ifdef EBL_WATCH_LIVE
  std::vector<double> times;
  float l[128], r[128];
  for (int i = 0; i < 1200; ++i) {
    const auto start = std::chrono::steady_clock::now();
    callback(p.get(), l, r, 128);
    times.push_back(std::chrono::duration<double, std::micro>(
        std::chrono::steady_clock::now() - start).count());
  }
  std::sort(times.begin(), times.end());
  std::printf("PASS  no callback new/delete, 8 layers + master, 48 kHz 128 frames, median %.1f us p99 %.1f us\n",
              times[600], times[1188]);
#endif
}
} // namespace

int main(int argc, char **argv) {
  try {
    if (argc == 1) {
      finite();
      parity();
      boundaries();
      budget();
      automation();
      comparison();
      looping();
      replay();
      quietSeek();
      longPreroll();
      timedTransport();
      rapidReplacements();
    } else CHECK(argc == 2 && std::string(argv[1]) == "--threads");
    concurrency();
  } catch (const std::exception &e) {
    std::fprintf(stderr, "Layer checks failed: %s\n", e.what());
    return 1;
  }
}
