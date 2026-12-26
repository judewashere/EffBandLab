#include "checks.hpp"
#include "../EffBandLabCore/include/effbandlab_flac.h"
#include "../EffBandLabCore/include/effbandlab_flac_reader.h"

#include <bit>
#include <cstdlib>
#include <filesystem>
#include <fstream>
#include <unistd.h>

namespace test {
using namespace ebl;
namespace fs = std::filesystem;
using Bytes = std::vector<uint8_t>;

static void put(Bytes &b, uint64_t value, int n) {
  for (int i = 0; i < n; ++i) b.push_back(uint8_t(value >> (8 * i)));
}
static void replace32(Bytes &b, size_t offset, uint32_t x) {
  for (int i = 0; i < 4; ++i) b.at(offset + i) = uint8_t(x >> (8 * i));
}

// Build fixtures independently of the production writer. A one-byte JUNK
// chunk exercises RIFF pad handling in every case.
static Bytes wave(int format, int bits, int channels, const Bytes &samples, bool extended = false) {
  Bytes b = {'R','I','F','F',0,0,0,0,'W','A','V','E','J','U','N','K',1,0,0,0,42,0,'f','m','t',' '};
  put(b, extended ? 40 : 16, 4);
  put(b, extended ? 0xfffe : format, 2);
  put(b, channels, 2);
  put(b, 48000, 4);
  put(b, 48000 * channels * (bits / 8), 4);
  put(b, channels * (bits / 8), 2);
  put(b, bits, 2);
  if (extended) {
    put(b, 22, 2);
    put(b, bits, 2);
    put(b, 0, 4);
    put(b, format, 4);
    b.insert(b.end(), {0,0,16,0,128,0,0,170,0,56,155,113});
  }
  b.insert(b.end(), {'d','a','t','a'});
  put(b, samples.size(), 4);
  b.insert(b.end(), samples.begin(), samples.end());
  if (samples.size() & 1) b.push_back(0);
  replace32(b, 4, uint32_t(b.size() - 8));
  return b;
}

void wavDecode() {
  Audio a;
  std::string err;
  auto read = [&](const Bytes &b) { return parseWav(b.data(), b.size(), a, err); };
  CHECK(!parseWav(nullptr, 16, a, err));
  CHECK(read(wave(1, 8, 1, {0,128,255})));
  CHECK(a.l == a.r && a.l == std::vector<float>({-1, 0, 127/128.f}));
  for (int bits : {16, 24, 32}) {
    Bytes samples;
    put(samples, uint64_t(1) << (bits - 1), bits / 8);
    put(samples, uint64_t(1) << (bits - 2), bits / 8);
    put(samples, 0, bits / 8);
    CHECK(read(wave(1, bits, 3, samples, true)));
    CHECK(a.sampleRate == 48000 && a.frames() == 1 && a.l[0] == -1 && a.r[0] == .5f);
  }
  for (int bits : {32, 64}) {
    Bytes samples;
    for (float f : {.25f, -.5f, NAN, INFINITY}) {
      if (bits == 32) put(samples, std::bit_cast<uint32_t>(f), 4);
      else put(samples, std::bit_cast<uint64_t>(double(f)), 8);
    }
    CHECK(read(wave(3, bits, 1, samples, bits == 64)));
    CHECK(a.l == a.r && a.l == std::vector<float>({.25f,-.5f,0,0}));
  }
  const Bytes valid = wave(1, 16, 2, {0,64,0,128}, true);
  CHECK(read(valid));
  for (size_t n = 0; n < valid.size(); ++n) CHECK(!parseWav(valid.data(), n, a, err));
  CHECK(!read(wave(1, 24, 2, {1,2,3,4,5})));
  CHECK(!read(wave(2, 16, 2, {1,2,3,4})));
  CHECK(!read(wave(1, 16, 0, {1,2})));
  CHECK(!read(wave(1, 16, 1, {})));
  auto broken = valid;
  broken[69] = 0; // corrupt GUID suffix
  CHECK(!read(broken));
  broken = valid;
  broken[42] = 1; // wrong block alignment
  CHECK(!read(broken));
  broken = valid;
  replace32(broken, broken.size() - 8, 8); // truncated data chunk, valid RIFF size
  CHECK(!read(broken));
  CHECK(!err.empty() && a.frames() == 1 && a.l[0] == .5f && a.r[0] == -1);
  replace32(broken, broken.size() - 8, UINT32_MAX);
  replace32(broken, 4, UINT32_MAX);
  CHECK(read(broken)); // streaming length markers
}

struct TempDir {
  fs::path path;
  TempDir() {
    std::string name = (fs::temp_directory_path() / "effbandlab-tests-XXXXXX").string();
    CHECK(::mkdtemp(name.data()));
    path = name;
  }
  ~TempDir() {
    std::error_code ec;
    fs::remove_all(path, ec);
  }
};

static Bytes bytes(const fs::path &path) {
  std::ifstream f(path, std::ios::binary);
  CHECK(f);
  return {std::istreambuf_iterator<char>(f), std::istreambuf_iterator<char>()};
}

void wavExport() {
  TempDir dir;
  const fs::path path = dir.path / "output with spaces.wav";
  const auto partial = path.string() + ".partial";
  std::ofstream(partial) << "preserve";
  auto a = signals::whiteNoise(48000, .501, -2, true);
  a.l.front() = -1;
  a.r.back() = 1;
  const auto h = handle(a);
  std::string error;
  char message[128] = {};
  for (int bits : {16,24,32}) {
    CHECK(ebl_wav_write(h.get(), path.c_str(), bits, message, sizeof message) == 0);
    const auto first = bytes(path);
    CHECK(first.size() == 44 + size_t(a.frames() * 2 * (bits / 8)));
    CHECK(writeWav(path.string(), a, bits, error) && bytes(path) == first);
    Audio b;
    CHECK(readWav(path.string(), b, error));
    CHECK(b.frames() == a.frames() && b.sampleRate == a.sampleRate);
    const double tol = bits == 32 ? 0 : 1.6 / (1 << (bits - 1));
    for (int64_t i = 0; i < a.frames(); ++i) {
      NEAR(b.l[i], a.l[i], tol);
      NEAR(b.r[i], a.r[i], tol);
    }
  }
  const auto old = bytes(path);
  CHECK(ebl_wav_write(h.get(), path.c_str(), 12, message, 5) != 0);
  CHECK(*message && message[4] == 0 && bytes(path) == old);
  CHECK(!writeWav(dir.path.string(), a, 16, error));
  CHECK(fs::is_directory(dir.path));
  CHECK(!writeWav(path.string(), Audio{}, 24, error) && bytes(path) == old);
  CHECK(bytes(partial) == Bytes({'p','r','e','s','e','r','v','e'}));
  for (const auto &file : fs::directory_iterator(dir.path)) CHECK(file.path() == path || file.path() == partial);
}

void flac() {
  TempDir dir;
  const auto path = dir.path / "track.flac", wavePath = dir.path / "same.wav";
  const auto audio = signals::whiteNoise(48000, 8193. / 48000, -.05, true);
  const auto h = handle(audio);
  char message[128] = {};
  CHECK(ebl_flac_write(h.get(), path.c_str(), message, sizeof message) == 0);
  std::string error;
  Audio pcm;
  CHECK(writeWav(wavePath.string(), audio, 24, error) && readWav(wavePath.string(), pcm, error));
  int32_t channels = 0;
  auto read = [&](int64_t limit, ebl_progress_fn progress = nullptr) {
    return AudioHandle(ebl_flac_read(path.c_str(), limit, &channels, progress, nullptr,
                                     message, sizeof message), ebl_audio_free);
  };
  const auto decoded = read(audio.frames());
  CHECK(decoded && ebl_audio_frames(decoded.get()) == 8193 && channels == 2);
  CHECK(ebl_audio_sample_rate(decoded.get()) == 48000);
  CHECK(std::equal(pcm.l.begin(), pcm.l.end(), ebl_audio_channel(decoded.get(), 0)));
  CHECK(std::equal(pcm.r.begin(), pcm.r.end(), ebl_audio_channel(decoded.get(), 1)));
  CHECK(!read(audio.frames() - 1) && *message);
  CHECK(!read(audio.frames(), [](double fraction, void *) -> int32_t { return fraction < .1; }));
  auto file = bytes(path);
  CHECK(file.size() > 42);
  file.back() ^= 1; // damage only the last frame checksum
  auto rewrite = [&] {
    std::ofstream out(path, std::ios::binary | std::ios::trunc);
    CHECK(out.write(reinterpret_cast<const char *>(file.data()), file.size()));
  };
  rewrite();
  CHECK(!read(audio.frames()) && *message);
  file.resize(file.size() - 5);
  rewrite();
  CHECK(!read(audio.frames()) && *message);
}

void resampling() {
  const Audio tone = signals::sine(48000, .3, 1000, -6);
  CHECK(resample(tone, 48000).l == tone.l);
  CHECK(resample(tone, NAN).frames() == 0);
  const auto out = resample(tone, 44100);
  CHECK(out.frames() == 13230 && out.sampleRate == 44100 && out.l == out.r);
  double err = 0;
  for (int64_t i = 256; i < out.frames() - 256; ++i)
    err = std::max(err, std::abs(out.l[i] - dbToLin(-6) * std::sin(2 * kPi * 1000 * i / 44100)));
  CHECK(err < 1e-5);
  const auto stop = resample(signals::sine(48000, .3, 15000, -1), 22050);
  double peak = 0;
  for (int64_t i = 256; i < stop.frames() - 256; ++i)
    peak = std::max(peak, std::abs(double(stop.l[i])));
  CHECK(linToDb(peak) < -90);
  auto single = signals::blank(48000, 1. / 48000);
  single.l[0] = single.r[0] = 1;
  const auto one = resample(single, 8000);
  CHECK(one.frames() == 1 && one.l[0] > 0);

  struct ProgressState {
    double stop = 2, last = -1;
    int calls = 0;
    bool ordered = true;
  };
  auto progress = [](double value, void *ctx) -> int32_t {
    auto &p = *static_cast<ProgressState *>(ctx);
    p.ordered &= value >= 0 && value <= 1 && value > p.last && p.last < p.stop &&
                 (p.calls || value == 0);
    p.last = value;
    ++p.calls;
    return value < p.stop;
  };
  const auto noise = signals::whiteNoise(48000, .3, -3, true);
  const auto source = handle(noise);
  auto convert = [&](double rate, ProgressState &state) {
    return AudioHandle(ebl_audio_resample_with_progress(source.get(), rate, progress, &state),
                       ebl_audio_free);
  };
  // Reject invalid inputs before touching the callback or the source.
  ProgressState invalid;
  CHECK(!convert(NAN, invalid) && !convert(7999, invalid));
  CHECK(!ebl_audio_resample_with_progress(nullptr, 48000, progress, &invalid));
  CHECK(invalid.calls == 0);
  // Cancel before allocation, while computing the filter, mid-conversion,
  // and at completion. No partial buffer may escape on any cancellation.
  for (double threshold : {0., .0001, .33, 1.}) {
    ProgressState p{threshold};
    CHECK(!convert(44100, p));
    CHECK(p.ordered && p.last >= threshold);
    if (threshold == 0) CHECK(p.calls == 1);
    if (threshold > 0 && threshold < 1) CHECK(p.last < 1);
    if (threshold == .0001) CHECK(p.last < .05);
  }
  for (double threshold : {0., 1.}) {
    ProgressState p{threshold};
    CHECK(!convert(48000, p) && p.ordered && p.last == threshold);
  }
  const auto longInput = signals::whiteNoise(48000, 2, -6, true);
  ProgressState copyStatus{.1};
  CHECK(resample(longInput, 48000, [&](double x) { return progress(x, &copyStatus); }).frames() == 0);
  CHECK(copyStatus.ordered && copyStatus.last > 0 && copyStatus.last < 1);
  const auto copy = resample(longInput, 48000, [](double) { return true; });
  CHECK(copy.sampleRate == 48000 && copy.l == longInput.l && copy.r == longInput.r);
  CHECK(std::equal(noise.l.begin(), noise.l.end(), ebl_audio_channel(source.get(), 0)));
  CHECK(std::equal(noise.r.begin(), noise.r.end(), ebl_audio_channel(source.get(), 1)));
  for (double rate : {44100., 48000., 96000.}) {
    ProgressState p;
    const auto converted = convert(rate, p);
    AudioHandle legacy(ebl_audio_resample(source.get(), rate), ebl_audio_free);
    CHECK(converted && legacy && p.ordered && p.last == 1);
    CHECK(rate == 48000 ? p.calls == 2 : p.calls > 3);
    CHECK(ebl_audio_sample_rate(converted.get()) == rate);
    const int64_t frames = ebl_audio_frames(converted.get());
    CHECK(frames == std::llround(noise.frames() * rate / noise.sampleRate));
    CHECK(ebl_audio_frames(legacy.get()) == frames);
    for (int ch : {0, 1}) {
      const auto *first = ebl_audio_channel(converted.get(), ch);
      CHECK(std::equal(first, first + frames, ebl_audio_channel(legacy.get(), ch)));
    }
  }
  std::printf("      48 -> 44.1 kHz max passband sample error %.3g, 15 kHz stopband %.1f dBFS\n",
              err, linToDb(peak));
}

} // namespace test
