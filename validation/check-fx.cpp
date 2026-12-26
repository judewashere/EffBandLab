// Public C API conformance and independent DSP oracles. The JS harness also
// invokes --pipe to compare WebAssembly against this compiled implementation.
#include "../Sources/effbandlab-tests/checks.hpp"

#include <algorithm>
#include <array>
#include <cmath>
#include <cstring>
#include <vector>

using namespace test;
using Row = std::array<double, EBL_FX_STRIDE>;
using PCM = std::vector<float>;
using Chain = std::vector<double>;
constexpr int rate = 48000;

Row insert(std::initializer_list<double> fields, double wet = 1, double dry = 0) {
  CHECK(fields.size() <= 10);
  Row result{};
  std::copy(fields.begin(), fields.end(), result.begin());
  result[10] = wet;
  result[11] = dry;
  CHECK(ebl_fx_valid(result.data(), 1));
  return result;
}

Chain chain(std::initializer_list<Row> stages) {
  Chain data;
  for (const auto &row : stages) data.insert(data.end(), row.begin(), row.end());
  return data;
}

AudioHandle input(const PCM &l, const PCM &r, double sr = rate) {
  CHECK(l.size() == r.size());
  AudioHandle h(ebl_audio_create(l.data(), r.data(), l.size(), sr), ebl_audio_free);
  CHECK(h);
  return h;
}

struct Observer {
  double stop = 2, last = -1;
  static int32_t progress(double value, void *ctx) {
    auto &s = *static_cast<Observer *>(ctx);
    CHECK(value >= 0 && value <= 1 && value >= s.last && s.last < s.stop);
    if (s.last == -1) CHECK(value == 0);
    s.last = value;
    return value < s.stop;
  }
};

AudioHandle applyTo(const AudioHandle &in, const Chain &rows) {
  Observer p;
  CHECK(rows.size() % EBL_FX_STRIDE == 0);
  AudioHandle h(ebl_apply_fx(in.get(), rows.data(), int(rows.size() / EBL_FX_STRIDE),
                             Observer::progress, &p), ebl_audio_free);
  CHECK(h && p.last == 1 && h.get() != in.get());
  CHECK(ebl_audio_frames(h.get()) == ebl_audio_frames(in.get()));
  CHECK(ebl_audio_sample_rate(h.get()) == ebl_audio_sample_rate(in.get()));
  return h;
}

PCM channel(const AudioHandle &h, int side = 0) {
  const float *x = ebl_audio_channel(h.get(), side);
  return PCM(x, x + ebl_audio_frames(h.get()));
}

PCM process(const PCM &a, const Row &row, double sr = rate) {
  return channel(applyTo(input(a, a, sr), chain({row})));
}

PCM signal(double hz, double peak = .01, int n = rate) {
  PCM a(n);
  for (int i = 0; i < n; ++i) a[i] = float(peak * std::sin(2 * ebl::kPi * i * hz / rate));
  return a;
}

double energy(const PCM &a, int start, int count) {
  double sum = 0;
  for (int i = start; i < start + count; ++i) sum += double(a[i]) * a[i];
  return sum;
}

double response(double hz, const Row &row, double amplitude = .01) {
  const auto a = signal(hz, amplitude);
  return 10 * std::log10((energy(process(a, row), rate / 2, rate / 2) + 1e-30) /
                         energy(a, rate / 2, rate / 2));
}

void invariants() {
  CHECK(!ebl_fx_valid(nullptr, 1) && !ebl_fx_valid(nullptr, -1) && ebl_fx_valid(nullptr, 0));
  const auto original = signal(440, .25, 85000);
  auto in = input(original, original);
  auto gain = insert({1, -6});
  CHECK(!ebl_apply_fx(nullptr, gain.data(), 1, nullptr, nullptr));
  CHECK(!ebl_apply_fx(in.get(), nullptr, 1, nullptr, nullptr));
  for (int n : {-1, 21, INT32_MAX}) CHECK(!ebl_fx_valid(gain.data(), n));
  for (double op : {-1., 0., 1.5, 17., 1e308}) {
    auto bad = gain;
    bad[0] = op;
    CHECK(!ebl_fx_valid(bad.data(), 1));
  }
  for (int j = 0; j < 12; ++j) {
    auto bad = gain;
    bad[j] = INFINITY;
    CHECK(!ebl_fx_valid(bad.data(), 1));
    bad[j] = NAN;
    CHECK(!ebl_apply_fx(in.get(), bad.data(), 1, nullptr, nullptr));
  }
  for (int j : {2, 9, 10, 11}) {
    auto bad = gain;
    bad[j] = j < 10 ? 1e-10 : 2.01;
    CHECK(!ebl_fx_valid(bad.data(), 1));
  }
  auto rows = chain({gain, insert({8, 3.2, 20, 6000, 1, 100, .9}, .35, .65), insert({1, 24})});
  for (double stop : {0., .01, .15, .52, .98, 1.}) {
    Observer p{stop};
    CHECK(!ebl_apply_fx(in.get(), rows.data(), 3, Observer::progress, &p));
    CHECK(p.last >= stop && channel(in) == original);
  }
  const auto first = channel(applyTo(in, rows));
  CHECK(first == channel(applyTo(in, rows)) && channel(in) == original);
  auto duplicate = applyTo(in, {});
  in.reset();
  CHECK(channel(duplicate) == original);
  CHECK(process(original, insert({1, 36}, 0, 1)) == original);
  CHECK(process(original, insert({13, 0})) == original);
  const auto hot = applyTo(input({.1f, .5f}, {-.2f, -.25f}), chain({insert({1, 30})}));
  NEAR(channel(hot)[1], 1, 1e-6);
  NEAR(channel(hot, 1)[0], -.4, 1e-6);
  NEAR(channel(hot, 1)[1], -.5, 1e-6);
  NEAR(process({.4f}, insert({1, -6}, .25, .75))[0], .4 * (.75 + .25 * std::pow(10., -.3)), 1e-7);
}

void spectral() {
  NEAR(response(1000, insert({2, 0, 9, 0, 1000})), 9, .001);
  NEAR(response(2300, insert({2, 0, -12, 0, 2300, 130, 8000, 2.3, 3})), -9, .001);
  NEAR(response(120, insert({2, 12})), 6, .001);
  NEAR(response(6000, insert({2, 0, 0, -8})), -4, .001);
  for (int i = 0; i < 7; ++i) {
    auto ge = insert({3});
    ge[1 + i] = 12;
    ge[8] = -3;
    NEAR(response(100 << i, ge), 9, .001);
  }
  for (int type = 1; type <= 7; ++type) {
    const double expected[]{0, 6, 3, 3, -3.0102999566, -3.0102999566, 0};
    const double db = response(2000, insert({4, double(type), 2000, 6}));
    if (type == 7) CHECK(db < -120);
    else NEAR(db, expected[type], .001);
  }
  const auto dc = PCM(rate, .25);
  const auto comp = insert({5, -24, 4, .002, .03, 0, 3});
  const auto controlled = applyTo(input(dc, PCM(rate, .125)), chain({comp}));
  const double wanted = .25 * std::pow(10., (3 - .75 * (24 + 20 * std::log10(.25))) / 20);
  NEAR(channel(controlled).back(), wanted, 1e-6);
  NEAR(channel(controlled, 1).back(), .5 * wanted, 1e-6);
  auto gain = insert({1, 6});
  const auto a = input(dc, dc);
  const double before = channel(applyTo(a, chain({gain, comp}))).back();
  const double after = channel(applyTo(a, chain({comp, gain}))).back();
  NEAR(20 * std::log10(after / before), 4.5, .001);
  auto gated = PCM(600, .002);
  gated[10] = .3;
  const auto gate = process(gated, insert({6, -30, 0, 0, 40, .005}));
  NEAR(gate[0], .00002, 1e-8);
  NEAR(gate[10], .3, 1e-7);
  NEAR(gate[250], .002, 1e-8);
  NEAR(gate[251], .00002, 1e-8);
  const auto de = insert({7, 5500, -36, 6, 2});
  CHECK(response(5500, de, .25) < -14);
  NEAR(response(250, de, .25), 0, .001);
}

void timeDomain() {
  PCM impulse(rate, 0.);
  impulse[0] = .4;
  const auto in = input(impulse, impulse);
  const auto ping = applyTo(in, chain({insert({9, 10, 20, .5, 1, 0, 0, 1})}));
  const auto l = channel(ping), r = channel(ping, 1);
  NEAR(l[480], .4, 1e-7);
  NEAR(r[480], 0, 1e-9);
  NEAR(l[1440], 0, 1e-9);
  NEAR(r[1440], .2, 1e-7);
  NEAR(l[1920], .1, 1e-7);
  const auto echo = process(impulse, insert({9, 11.25, 0, -.5, 0, 0, 0, 1}, .5, 1));
  NEAR(echo[0], .4, 1e-7);
  NEAR(echo[540], .2, 1e-7);
  NEAR(echo[1080], -.1, 1e-7);
  const auto fractional = process(impulse, insert({9, 10.125, 0, 0, 0, 0, 0, 1}), 44100);
  NEAR(fractional[446], .4 * .4875, 1e-7);
  NEAR(fractional[447], .4 * .5125, 1e-7);
  const auto filtered = insert({9, 10, 0, 0, 0, 200, 4000, 1});
  CHECK(response(12000, filtered) < -18 && response(40, filtered) < -23);
  NEAR(response(1000, filtered), 0, .1);
  const auto room = applyTo(in, chain({insert({8, 1, 25, 0, 1, 0, 1})}));
  const auto left = channel(room), right = channel(room, 1);
  const auto first = std::find_if(left.begin(), left.end(), [](float x){ return x != 0; });
  CHECK(first - left.begin() == 1200 + std::lround(.01513 * rate));
  CHECK(left != right);
  const double early = energy(left, 2400, 4800) + energy(right, 2400, 4800);
  const double late = energy(left, 26400, 4800) + energy(right, 26400, 4800);
  const double decay = 10 * std::log10(late / early);
  NEAR(decay, -30, 5);
  std::printf("  1 s reverb decay over 500 ms: %.3f dB\n", decay);
  const auto mono = applyTo(in, chain({insert({8, 1, 25, 4000, 0, 180})}));
  CHECK(channel(mono) == channel(mono, 1));
  auto width = applyTo(input({.25f}, {-.125f}), chain({insert({10, 2})}));
  NEAR(channel(width)[0], .4375, 1e-8);
  NEAR(channel(width, 1)[0], -.3125, 1e-8);
  CHECK(process(impulse, insert({10, 3., .2, 500})) == impulse);
  const auto bass = signal(1000);
  PCM inverted = bass;
  for (auto &x : inverted) x *= -1;
  auto side = input(bass, inverted);
  for (double low : {0., 1.}) {
    const auto split = channel(applyTo(side, chain({insert({10, low, 1 - low, 1000})})));
    NEAR(energy(split, rate / 2, rate / 2) / energy(bass, rate / 2, rate / 2), .5, 1e-6);
  }
  const auto sat = process(impulse, insert({11, 18}));
  CHECK(std::max_element(sat.begin(), sat.end()) == sat.begin());
  CHECK(sat.front() > 0 && sat.front() < .35);
  CHECK(response(1000, insert({11, 24}), .4) < -10);
  const auto chorus = process(impulse, insert({12, .5, 0, 12, .5}));
  NEAR(chorus[576], .4, 1e-7);
  NEAR(chorus[1152], .2, 1e-7);
  const auto moving = applyTo(in, chain({insert({12, .5, 3, 12, .2, 90})}));
  CHECK(channel(moving) != channel(moving, 1));
  const auto tone = signal(440, .2);
  for (double shift : {-12., -5., 7., 12.}) {
    const auto output = process(tone, insert({13, shift}));
    int count = 0;
    for (int j = 4800; j < 43200; ++j)
      if (output[j] <= 0 && output[j + 1] > 0) ++count;
    const double target = 440 * std::pow(2., shift / 12);
    std::printf("  %+.0f semitones: %.2f Hz, expected %.2f Hz\n", shift, count / .8, target);
    NEAR(count / .8, target, std::max(3., target * .013));
    CHECK(energy(output, 4800, 38400) > .5 * energy(tone, 4800, 38400));
  }
  const auto trem = applyTo(input(PCM(rate, .25), PCM(rate, .25)), chain({insert({14, 1, 1, 180, 0})}));
  NEAR(channel(trem)[12000], 0, 1e-7);
  NEAR(channel(trem, 1)[12000], .25, 1e-7);
  const auto pan = applyTo(input(PCM(rate, .25), PCM(rate, .25)), chain({insert({14, 1, 1, 0, 1})}));
  NEAR(channel(pan)[12000], 0, 1e-7);
  NEAR(channel(pan, 1)[12000], std::sqrt(2.) / 4, 1e-7);
  const auto crushed = process({.1f, 0, .3f, -.2f, .4f, .2f}, insert({15, 4, 3}));
  CHECK(crushed == PCM({.125f, .125f, .125f, -.25f, -.25f, -.25f}));
  const auto phased = process(impulse, insert({16, .1, 1, 0}));
  CHECK(phased != impulse);
  NEAR(energy(phased, 0, rate), .16, 1e-6);
}

void player() {
  const auto l = signal(880, .2), r = signal(350, .11);
  const auto dry = input(l, r);
  const auto fx = applyTo(dry, chain({insert({9, 25, 45, .44, .25, 50, 5000, .8}, .7, .6)}));
  std::unique_ptr<ebl_player, decltype(&ebl_player_free)> p(ebl_player_create(), ebl_player_free);
  CHECK(ebl_player_try_set_source(p.get(), dry.get()));
  auto settings = defaults();
  AudioHandle exported(ebl_render(fx.get(), &settings, nullptr, nullptr), ebl_audio_free);
  CHECK(exported);
  ebl_stats expected{}, result{}, baseline{};
  ebl_analyze(exported.get(), &expected);
  ebl_analyze(dry.get(), &baseline);
  const auto stale = ebl_player_request(p.get()), current = ebl_player_request(p.get());
  auto master = [&](const AudioHandle &source, uint64_t id) {
    return ebl_player_master_from(p.get(), source.get(), &settings, id, &result, 0, nullptr, nullptr);
  };
  CHECK(!master(fx, stale) && !master(input({0}, {0}), current));
  CHECK(!master(input(l, r, 44100), current));
  constexpr int chunk = 3072;
  float a[chunk], b[chunk];
  ebl_player_set_playing(p.get(), 1);
  ebl_player_render(p.get(), a, b, chunk);
  CHECK(master(fx, current));
  NEAR(result.true_peak_db, expected.true_peak_db, 1e-9);
  NEAR(result.lufs_integrated, expected.lufs_integrated, 1e-9);
  auto compare = [&](int at, const AudioHandle &ref, double scale) {
    ebl_player_render(p.get(), a, b, chunk);
    for (int i = 512; i < chunk; ++i) {
      NEAR(a[i], scale * ebl_audio_channel(ref.get(), 0)[at + i], 1e-7);
      NEAR(b[i], scale * ebl_audio_channel(ref.get(), 1)[at + i], 1e-7);
    }
  };
  compare(chunk, exported, 1);
  ebl_player_set_original(p.get(), 1);
  compare(chunk * 2, dry, 1);
  ebl_player_set_original(p.get(), 0);
  ebl_player_set_level_match(p.get(), 1);
  const double level = std::min(baseline.lufs_integrated - result.lufs_integrated, -result.true_peak_db);
  compare(chunk * 3, exported, std::pow(10., level / 20));
  CHECK(channel(dry) == l && channel(dry, 1) == r);
}

void bounds() {
  const auto hot = insert({3, 36, 36, 36, 36, 36, 36, 36, 36, .05}, 2, 2);
  Chain rows;
  for (int i = 0; i < 20; ++i) rows.insert(rows.end(), hot.begin(), hot.end());
  CHECK(ebl_fx_valid(rows.data(), 20));
  const auto noise = ebl::signals::whiteNoise(48000, .1, -1, true);
  const auto result = applyTo(handle(noise), rows);
  for (int c = 0; c < 2; ++c)
    for (float v : channel(result, c)) CHECK(std::isfinite(v) && std::fabs(v) <= 1.);
  for (double sr : {8000., 44100., 384000.}) {
    for (const Row &row : {insert({8, 30, 500, 96000, 2, 96000, 2}),
                           insert({9, 4000, 4000, .98, 1, 200, 900, 2, 36}),
                           insert({12, 20, 40, 0, -.95, 360}), insert({13, -12}),
                           insert({13, 12}), insert({16, 20, 1, .95})}) {
      for (float v : process({.2f}, row, sr)) CHECK(std::isfinite(v) && std::fabs(v) <= 1.);
    }
  }
}

// Little-endian float PCM, doubles and 32-bit sizes from check-fx.mjs.
void pipeCases() {
  int32_t header[3];
  while (std::fread(header, sizeof(header), 1, stdin) == 1) {
    const int n = header[0], sr = header[1], k = header[2];
    CHECK(n > 0 && n <= 500000 && k >= 0 && k <= EBL_FX_MAX_STAGES);
    Chain rows(k * EBL_FX_STRIDE);
    PCM l(n), r(n);
    CHECK(std::fread(rows.data(), sizeof(double), rows.size(), stdin) == rows.size());
    for (auto *side : {&l, &r}) CHECK(std::fread(side->data(), sizeof(float), n, stdin) == size_t(n));
    const auto out = applyTo(input(l, r, sr), rows);
    for (int c = 0; c < 2; ++c)
      CHECK(std::fwrite(ebl_audio_channel(out.get(), c), sizeof(float), n, stdout) == size_t(n));
  }
}

int main(int argc, char **argv) {
  try {
    if (argc == 2 && !std::strcmp(argv[1], "--pipe")) { pipeCases(); return 0; }
    invariants();
    spectral();
    timeDomain();
    player();
    bounds();
    std::puts("Native FX validation, DSP, dry A/B, level, bounds, and cancellation passed.");
  } catch (const std::exception &exc) {
    std::fprintf(stderr, "%s\n", exc.what());
    return 1;
  }
}
