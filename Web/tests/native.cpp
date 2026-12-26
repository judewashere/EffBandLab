// Independent native reference for verify.mjs. Reads the exact float input
// sent to the Worker and calls the same public API as the native app.
#include "effbandlab.h"
#include "effbandlab_flac.h"
#include "audio.hpp"
#include <cstdio>
#include <cstdlib>
#include <fstream>
#include <iomanip>
#include <iostream>
#include <iterator>
#include <memory>
#include <stdexcept>
#include <string>
#include <vector>

using Audio = std::unique_ptr<ebl_audio, decltype(&ebl_audio_free)>;

Audio readAudio(int frames, double sampleRate) {
  std::vector<float> left(frames), right(frames);
  for (auto *channel : {&left, &right})
    if (std::fread(channel->data(), sizeof(float), frames, stdin) != size_t(frames))
      throw std::runtime_error("Truncated native test data");
  Audio audio(ebl_audio_create(left.data(), right.data(), frames, sampleRate), ebl_audio_free);
  if (!audio) throw std::runtime_error("Native input failed");
  return audio;
}
template<class T> void printArray(const T &values) {
  std::cout << '[';
  bool comma = false;
  for (double v : values) {
    if (comma) std::cout << ',';
    std::cout << v;
    comma = true;
  }
  std::cout << ']';
}
void printStats(const ebl_audio *track) {
  ebl_stats s{};
  ebl_analyze(track, &s);
  std::cout << "{\"peak_db\":" << s.peak_db << ",\"true_peak_db\":" << s.true_peak_db
            << ",\"rms_db\":" << s.rms_db << ",\"lufs_integrated\":" << s.lufs_integrated
            << ",\"lufs_momentary_max\":" << s.lufs_momentary_max
            << ",\"lufs_short_max\":" << s.lufs_short_max << ",\"lra\":" << s.lra
            << ",\"crest_db\":" << s.crest_db << ",\"correlation\":" << s.correlation
            << ",\"side_db\":" << s.side_db << ",\"spectrum_db\":";
  printArray(s.spectrum_db);
  std::cout << '}';
}
int main(int argc, char **argv) try {
  if (argc == 5 && std::string(argv[1]) == "--converted") {
    auto source = readAudio(std::stoi(argv[2]), std::stod(argv[3]));
    Audio converted(ebl_audio_resample(source.get(), std::stod(argv[4])), ebl_audio_free);
    if (!converted) throw std::runtime_error("Native sample rate conversion failed");
    ebl_settings settings;
    ebl_settings_default(&settings);
    settings.profile = 3;
    settings.intensity = 87;
    settings.high_db = -1.4;
    settings.ceiling_db = -2.5;
    Audio out(ebl_render(converted.get(), &settings, nullptr, nullptr), ebl_audio_free);
    if (!out) throw std::runtime_error("Native converted render failed");
    std::ofstream output("converted.f32", std::ios::binary);
    for (int side = 0; side < 2; ++side)
      output.write(reinterpret_cast<const char *>(ebl_audio_channel(out.get(), side)),
                   ebl_audio_frames(out.get()) * sizeof(float));
    output.close();
    return output ? 0 : 1;
  }
  if (argc == 2 && std::string(argv[1]) == "--wav") {
    std::vector<uint8_t> bytes(std::istreambuf_iterator<char>{std::cin}, {});
    ebl::Audio wav;
    std::string error;
    if (!ebl::parseWav(bytes.data(), bytes.size(), wav, error)) throw std::runtime_error(error);
    std::cout << std::setprecision(17) << "{\"sampleRate\":" << wav.sampleRate << ",\"left\":";
    printArray(wav.l);
    std::cout << ",\"right\":";
    printArray(wav.r);
    std::cout << '}';
    return 0;
  }
  if (argc != 17) return 2;
  const int frames = std::stoi(argv[1]);
  const double rate = std::stod(argv[2]);
  Audio source = readAudio(frames, rate);
  ebl_settings s;
  ebl_settings_default(&s);
  s.profile = std::stoi(argv[3]);
  s.intensity = std::stod(argv[4]);
  s.auto_gain = std::stoi(argv[5]);
  s.input_gain_db = std::stod(argv[6]);
  s.ceiling_db = std::stod(argv[7]);
  s.low_db = std::stod(argv[8]);
  s.mid_db = std::stod(argv[9]);
  s.high_db = std::stod(argv[10]);
  s.eq_bypass = std::stoi(argv[11]);
  s.bypass = std::stoi(argv[12]);
  const int refFrames = std::stoi(argv[13]);
  char error[512]{};
  if (refFrames) {
    Audio reference = readAudio(refFrames, std::stod(argv[14]));
    if (ebl_match(source.get(), reference.get(), &s, std::stod(argv[15]), error, sizeof error))
      throw std::runtime_error(error);
  }
  if (std::stoi(argv[16])) {
    if (ebl_flac_write(source.get(), "native.flac", error, sizeof error))
      throw std::runtime_error(error);
    for (int bits : {16, 24, 32}) {
      auto file = std::to_string(bits) + ".wav";
      if (ebl_wav_write(source.get(), file.c_str(), bits, error, sizeof error))
        throw std::runtime_error(error);
    }
  }
  const double freqs[]{20, 55, 120, 500, 875, 2200, 6700, 11250, 17000, 22000};
  double gains[10]{};
  ebl_profile_curve(s.profile, &s, rate, freqs, gains, 10);
  Audio output(ebl_render(source.get(), &s, nullptr, nullptr), ebl_audio_free);
  if (!output || ebl_audio_frames(output.get()) != frames) throw std::runtime_error("Render failed");
  std::ofstream raw("result.f32", std::ios::binary);
  for (int ch = 0; ch < 2; ++ch)
    raw.write(reinterpret_cast<const char *>(ebl_audio_channel(output.get(), ch)), frames * sizeof(float));
  raw.close();
  if (!raw) throw std::runtime_error("Native reference write failed");
  std::cout << std::setprecision(17)
            << "{\"name\":" << std::quoted(ebl_profile_name(s.profile))
            << ",\"blurb\":" << std::quoted(ebl_profile_blurb(s.profile))
            << ",\"hasReference\":" << std::boolalpha << bool(ebl_profile_has_reference(s.profile))
            << ",\"autoGainDb\":" << ebl_auto_gain_db(source.get()) << ",\"source\":";
  printStats(source.get());
  std::cout << ",\"out\":";
  printStats(output.get());
  std::cout << ",\"curve\":";
  printArray(gains);
  std::cout << ",\"match_gains_db\":";
  printArray(s.match_gains_db);
  std::cout << ",\"match_trim_db\":" << s.match_trim_db << ",\"match_width\":" << s.match_width << '}';
  return 0;
} catch (const std::exception &e) {
  std::cerr << e.what() << '\n';
  return 1;
}
