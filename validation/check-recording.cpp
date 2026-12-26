// Deterministic PCM input only. No microphone or audio device is opened.
#include "../Sources/effbandlab-tests/checks.hpp"

#include <array>
#include <atomic>
#include <cstdlib>
#include <limits>
#include <thread>

#ifdef EBL_RECORDING_WATCH_ALLOCATIONS
// Release-only probes for new/delete traffic and non-destructive OOM handling.
// Keep the sanitizers' own allocation hooks in their separate binaries.
namespace allocation {
thread_local bool watch = false;
thread_local int events = 0;
thread_local std::size_t largest = 0;
thread_local int failAfter = -1;
}
void *operator new(std::size_t n) {
  if (allocation::watch) {
    ++allocation::events;
    allocation::largest = std::max(allocation::largest, n);
  }
  if (allocation::failAfter == 0) throw std::bad_alloc();
  if (allocation::failAfter > 0) --allocation::failAfter;
  if (void *p = std::malloc(n ? n : 1)) return p;
  throw std::bad_alloc();
}
void *operator new[](std::size_t n) { return ::operator new(n); }
void operator delete(void *p) noexcept {
  if (allocation::watch) ++allocation::events;
  std::free(p);
}
void operator delete[](void *p) noexcept { ::operator delete(p); }
void operator delete(void *p, std::size_t) noexcept { ::operator delete(p); }
void operator delete[](void *p, std::size_t) noexcept { ::operator delete(p); }
#endif

namespace {
using Recorder = std::unique_ptr<ebl_recorder, decltype(&ebl_recorder_free)>;
using test::AudioHandle;

Recorder create(double rate, int channels, int64_t frames) {
  Recorder r(ebl_recorder_create(rate, channels, frames), ebl_recorder_free);
  CHECK(r);
  CHECK(ebl_recorder_capacity(r.get()) == frames);
  CHECK(ebl_recorder_channels(r.get()) == channels);
  CHECK(ebl_recorder_sample_rate(r.get()) == rate);
  return r;
}
AudioHandle finish(ebl_recorder *r) {
  const int64_t captured = ebl_recorder_frames(r);
  AudioHandle a(ebl_recorder_finish(r), ebl_audio_free);
  CHECK(a && captured > 0);
  CHECK(ebl_audio_frames(a.get()) == captured);
  CHECK(ebl_audio_sample_rate(a.get()) == ebl_recorder_sample_rate(r));
  CHECK(!ebl_recorder_frames(r) && !ebl_recorder_peak(r) && !ebl_recorder_block_peak(r));
  CHECK(!ebl_recorder_finish(r));
  return a;
}
void expect(const ebl_audio *a, const std::vector<float> &left, const std::vector<float> &right) {
  CHECK(a && size_t(ebl_audio_frames(a)) == left.size() && left.size() == right.size());
  CHECK(std::equal(left.begin(), left.end(), ebl_audio_channel(a, 0)));
  CHECK(std::equal(right.begin(), right.end(), ebl_audio_channel(a, 1)));
}

void inputs() {
  const double nan = std::numeric_limits<double>::quiet_NaN();
  for (double bad : {nan, -INFINITY * 1., INFINITY * 1., 7999., 384001.})
    CHECK(!ebl_recorder_create(bad, 1, 100));
  for (int channels : {-1, 0, 3, INT32_MAX})
    CHECK(!ebl_recorder_create(48000, channels, 1));
  for (int64_t n : std::array<int64_t, 5>{INT64_MIN, -1, 0, ebl::kMaxFrames + 1, INT64_MAX})
    CHECK(!ebl_recorder_create(44100, 2, n));
  CHECK(!ebl_recorder_channels(nullptr) && !ebl_recorder_sample_rate(nullptr));
  CHECK(!ebl_recorder_frames(nullptr) && !ebl_recorder_capacity(nullptr));
  CHECK(!ebl_recorder_peak(nullptr) && !ebl_recorder_block_peak(nullptr));
  CHECK(!ebl_recorder_finish(nullptr));
  ebl_recorder_reset(nullptr);
  ebl_recorder_free(nullptr);

  const float x[] = {1.25f, -0.75f, 0.5f, -0.25f};
  CHECK(!ebl_recorder_push_planar(nullptr, x, x, 1));
  CHECK(!ebl_recorder_push_interleaved(nullptr, x, 1));
  auto r = create(44100, 1, 3);
  CHECK(!ebl_recorder_push_planar(r.get(), nullptr, x, 1));
  CHECK(!ebl_recorder_push_planar(r.get(), x, nullptr, 0));
  CHECK(!ebl_recorder_push_interleaved(r.get(), x, -1));
  CHECK(!ebl_recorder_push_interleaved(r.get(), nullptr, 10));
  CHECK(!ebl_recorder_finish(r.get()));
  CHECK(ebl_recorder_push_planar(r.get(), x, nullptr, 2) == 2);
  CHECK(ebl_recorder_peak(r.get()) == 1.25f && ebl_recorder_block_peak(r.get()) == 1.25f);
  CHECK(ebl_recorder_push_interleaved(r.get(), x + 2, 2) == 1);
  CHECK(ebl_recorder_frames(r.get()) == 3);
  CHECK(ebl_recorder_peak(r.get()) == 1.25f && ebl_recorder_block_peak(r.get()) == .5f);
  CHECK(ebl_recorder_push_interleaved(r.get(), x, 1) == 0);
  CHECK(ebl_recorder_block_peak(r.get()) == .5f);
  const auto first = finish(r.get());
  CHECK(ebl_recorder_push_planar(r.get(), x + 3, x, 1) == 1);
  ebl_recorder_reset(r.get());
  CHECK(!ebl_recorder_frames(r.get()) && !ebl_recorder_peak(r.get()));
  CHECK(!ebl_recorder_block_peak(r.get()) && !ebl_recorder_finish(r.get()));
  CHECK(ebl_recorder_push_planar(r.get(), x + 3, x, 1) == 1);
  const auto second = finish(r.get());
  r.reset();
  expect(first.get(), {1.25f, -.75f, .5f}, {1.25f, -.75f, .5f});
  expect(second.get(), {-.25f}, {-.25f});

  auto stereo = create(48000, 2, 5);
  const float left[] = {NAN, -INFINITY, 3.25f};
  const float right[] = {INFINITY, -.5f, -7.25f};
  CHECK(!ebl_recorder_push_planar(stereo.get(), left, nullptr, 3));
  CHECK(!ebl_recorder_push_planar(stereo.get(), nullptr, right, 3));
  CHECK(ebl_recorder_push_planar(stereo.get(), left, right, 3) == 3);
  CHECK(ebl_recorder_peak(stereo.get()) == 7.25f);
  float pairs[] = {-99.f, 99.f, -.25f, -.75f};
  CHECK(ebl_recorder_push_interleaved(stereo.get(), pairs, 2) == 2);
  CHECK(ebl_recorder_peak(stereo.get()) == 64);
  pairs[2] = 123.f; // The tap buffer can be immediately reused.
  const auto take = finish(stereo.get());
  expect(take.get(), {0, 0, 3.25f, -64, -.25f}, {0, -.5f, -7.25f, 64, -.75f});
  for (double rate : {8000., 384000.}) {
    auto limit = create(rate, 2, 1);
    CHECK(ebl_recorder_push_interleaved(limit.get(), x, 2) == 1);
    expect(finish(limit.get()).get(), {1.25f}, {-.75f});
  }
}

void tap() {
  constexpr int block = 257;
  constexpr int total = 1024 * block + 13;
  auto r = create(48000, 2, total);
  std::array<float, block> left, right;
  std::array<float, block * 2> pairs;
  for (int i = 0; i < block; ++i) {
    pairs[2 * i] = left[i] = float(i) / 256;
    pairs[2 * i + 1] = right[i] = -.5f * left[i];
  }
  std::atomic<bool> start{false}, done{false};
  std::atomic<int> error{0};
  std::thread tap([&] {
    while (!start.load()) std::this_thread::yield();
#ifdef EBL_RECORDING_WATCH_ALLOCATIONS
    allocation::watch = true;
#endif
    for (int i = 0; i <= 1024; ++i) {
      const int received = i % 2
          ? ebl_recorder_push_planar(r.get(), left.data(), right.data(), block)
          : ebl_recorder_push_interleaved(r.get(), pairs.data(), block);
      if (received != (i < 1024 ? block : 13)) ++error;
      if (ebl_recorder_frames(r.get()) != i * block + received) ++error;
    }
#ifdef EBL_RECORDING_WATCH_ALLOCATIONS
    allocation::watch = false;
    if (allocation::events) ++error;
#endif
    done = true;
  });
  int64_t frames = 0;
  start = true;
  do {
    const int64_t n = ebl_recorder_frames(r.get());
    const float peak = ebl_recorder_peak(r.get());
    const float recent = ebl_recorder_block_peak(r.get());
    if (n < frames || n > total || (n > 0 && peak != 1) || !(recent >= 0 && recent <= 1))
      ++error;
    frames = n;
  } while (!done.load());
  tap.join();
  CHECK(!error.load());
  CHECK(ebl_recorder_frames(r.get()) == total);
  CHECK(ebl_recorder_block_peak(r.get()) == 12.f / 256);
#ifdef EBL_RECORDING_WATCH_ALLOCATIONS
  // Failure allocating either plane, the handle or its shared storage must
  // preserve the whole take for a later retry.
  for (int fail = 0; fail < 4; ++fail) {
    allocation::failAfter = fail;
    auto *result = ebl_recorder_finish(r.get());
    allocation::failAfter = -1;
    CHECK(!result && ebl_recorder_frames(r.get()) == total);
    CHECK(ebl_recorder_peak(r.get()) == 1);
  }
#endif
  auto take = finish(r.get());
  const auto *l = ebl_audio_channel(take.get(), 0);
  const auto *s = ebl_audio_channel(take.get(), 1);
  for (int i = 0; i < total; ++i) {
    CHECK(l[i] == left[i % block]);
    CHECK(s[i] == right[i % block]);
  }
}

struct Progress {
  double stop, last = -1;
  bool cancelled = false;
  int calls = 0;
  static int32_t report(double p, void *context) {
    auto &t = *static_cast<Progress *>(context);
    CHECK(!t.cancelled && p >= t.last && p >= 0 && p <= 1);
    if (!t.calls++) CHECK(p == 0);
    t.last = p;
    t.cancelled = p >= t.stop;
    return t.cancelled ? 0 : 1;
  }
};
AudioHandle mix(const ebl_audio *a, const ebl_audio *b, int64_t offset = 0,
                double gainA = 1, double gainB = 1, int64_t duration = 0, Progress *p = nullptr) {
  return AudioHandle(ebl_recorder_mix(a, b, offset, gainA, gainB, duration,
                                    p ? Progress::report : nullptr, p), ebl_audio_free);
}

void paths() {
  const auto backing = test::handle({48000, {.5f, -.5f, 0}, {1, 0, .5f}});
  const auto take = test::handle({48000, {2, 3}, {-4, -6}});
  const ebl_audio *a = backing.get(), *b = take.get();
  CHECK(!mix(a, nullptr) && !mix(nullptr, b));
  for (double bad : {-1., INFINITY * 1., 16.001, NAN * 1.})
    CHECK(!mix(a, b, 0, bad) && !mix(a, b, 0, 1, bad));
  for (int64_t bad : std::array<int64_t, 4>{INT64_MIN, -ebl::kMaxFrames - 1,
                                            ebl::kMaxFrames + 1, INT64_MAX})
    CHECK(!mix(a, b, bad));
  CHECK(!mix(a, b, ebl::kMaxFrames - 1));
  CHECK(!mix(a, b, 0, 1, 1, -1) && !mix(a, b, 0, 1, 1, INT64_MAX));
  Progress p{2};
  expect(mix(a, b, 2, 2, .5, 0, &p).get(), {1, -1, 1, 1.5f}, {2, 0, -1, -3});
  CHECK(p.last == 1 && p.calls >= 2);
  expect(mix(a, b, -1).get(), {3.5f, -.5f, 0}, {-5, 0, .5f});
  expect(mix(a, b, -3).get(), {.5f, -.5f, 0}, {1, 0, .5f});
  expect(mix(a, b, 5, 1, 1, 8).get(), {.5f, -.5f, 0, 0, 0, 2, 3, 0},
         {1, 0, .5f, 0, 0, -4, -6, 0});
  expect(mix(a, b, 1, 0, 1, 2).get(), {0, 2}, {0, -4});
  expect(mix(a, b, 3, 0, 0).get(), {0, 0, 0, 0, 0}, {0, 0, 0, 0, 0});
  expect(mix(a, b, 0, 16, 16, 2).get(), {40, 40}, {-48, -64});
  expect(mix(a, a, 0, .75, .25).get(), {.5f, -.5f, 0}, {1, 0, .5f});
  expect(a, {.5f, -.5f, 0}, {1, 0, .5f});
  expect(b, {2, 3}, {-4, -6});
}

void resampling() {
  for (auto rate : {44100, 48000, 96000}) {
    const double target = rate == 44100 ? 48000 : 44100;
    auto silence = test::handle(ebl::signals::blank(target, .02));
    auto pcm = ebl::signals::blank(rate, .15);
    pcm.l[rate / 10] = .5f;
    pcm.r[rate / 10] = -.25f;
    pcm.r.back() = .125f;
    auto take = test::handle(pcm);
    AudioHandle converted(ebl_audio_resample(take.get(), target), ebl_audio_free);
    const int64_t n = int64_t(target * .15);
    CHECK(ebl_audio_frames(converted.get()) == n);
    for (int offset : {-21, 0, 37}) {
      Progress p{2};
      auto result = mix(silence.get(), take.get(), offset, 1, .5, 0, &p);
      CHECK(result && p.last == 1 && p.calls >= 3);
      CHECK(ebl_audio_sample_rate(result.get()) == target);
      CHECK(ebl_audio_frames(result.get()) == n + offset);
      const auto *left = ebl_audio_channel(result.get(), 0);
      const auto *right = ebl_audio_channel(result.get(), 1);
      const int64_t position = int64_t(target / 10) + offset;
      CHECK(std::max_element(left, left + n + offset) == left + position);
      CHECK(std::min_element(right, right + n + offset) == right + position);
      NEAR(left[position], .25 * .97 * std::min(1., target / rate), 1e-6);
      NEAR(right[position], -.5 * left[position], 1e-7);
      for (int c = 0; c < 2; ++c) {
        const auto *actual = ebl_audio_channel(result.get(), c);
        const auto *expected = ebl_audio_channel(converted.get(), c);
        for (int i = 0; i < n + offset; ++i)
          CHECK(actual[i] == (i < offset ? 0 : expected[i - offset] * .5f));
      }
      auto clipped = mix(silence.get(), take.get(), offset, 1, .5, position + 1);
      CHECK(ebl_audio_frames(clipped.get()) == position + 1);
      for (int c = 0; c < 2; ++c) {
        const auto *actual = ebl_audio_channel(clipped.get(), c);
        CHECK(std::equal(actual, actual + position + 1, ebl_audio_channel(result.get(), c)));
      }
    }
    for (double threshold : {0., .01, .25, .75, .8, 1.}) {
      Progress p{threshold};
      CHECK(!mix(silence.get(), take.get(), 100, 1, .5, 100000, &p));
      CHECK(p.cancelled);
    }
    expect(take.get(), pcm.l, pcm.r);
  }
  const auto one = test::handle({96000., {1}, {-.5f}});
  const auto source = test::handle({8000., {.25f}, {.5f}});
  auto shortMix = mix(source.get(), one.get(), 1);
  CHECK(shortMix && ebl_audio_frames(shortMix.get()) == 2);
  CHECK(ebl_audio_channel(shortMix.get(), 0)[1] > 0);
  // A 2-second 48 kHz take at 384 kHz would use 3,072,000 bytes per
  // output channel. Only the requested 32-frame slice should be converted.
  auto destination = test::handle({384000., {0}, {0}});
  auto signal = test::handle(ebl::signals::impulse(48000, 2., 0., 1.));
#ifdef EBL_RECORDING_WATCH_ALLOCATIONS
  allocation::largest = 0;
  allocation::watch = true;
#endif
  auto window = mix(destination.get(), signal.get(), -383990, 1, 1, 32);
#ifdef EBL_RECORDING_WATCH_ALLOCATIONS
  allocation::watch = false;
  CHECK(allocation::largest < 2 * 1024 * 1024); // sinc table and small buffers
  std::printf("      largest allocation for 32-frame window = %zu bytes\n", allocation::largest);
#endif
  CHECK(window && ebl_audio_frames(window.get()) == 32);
  NEAR(ebl_audio_channel(window.get(), 0)[10], .97, 1e-6);
  for (int offset : {1, 131072}) {
    Progress p{.12};
    CHECK(!mix(one.get(), source.get(), offset, 1, 1, 200000, &p));
    CHECK(p.cancelled && p.last < .75);
  }
  for (double cutoff : {0., .5, 1.}) {
    Progress p{cutoff};
    CHECK(!mix(one.get(), one.get(), 0, 1, 1, 64000, &p) && p.cancelled);
  }
}
} // namespace

int main() {
  try {
    inputs();
    std::puts("PASS  mono/stereo PCM, invalid input, headroom, budget, ownership and reset");
    tap();
    std::puts("PASS  concurrent meter reads and 1,025 mixed-layout tap blocks");
#ifdef EBL_RECORDING_WATCH_ALLOCATIONS
    std::puts("PASS  no C++ allocation/deallocation on tap and retry after allocation failure");
#endif
    paths();
    std::puts("PASS  gains, offset, exact duration, silence, bounds and immutable sources");
    resampling();
    std::puts("PASS  resampled impulse timing, output PCM, progress and cancellation");
    return 0;
  } catch (const std::exception &e) {
    std::fprintf(stderr, "FAIL  %s\n", e.what());
    return 1;
  }
}
