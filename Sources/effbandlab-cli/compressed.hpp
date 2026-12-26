// Optional compressed formats for the standalone CLI. No linked dependencies.
#pragma once

#include "audio.hpp"
#include "../EffBandLabCore/include/effbandlab.h"

#include <array>
#include <cerrno>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <filesystem>
#include <memory>
#include <spawn.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <unistd.h>

namespace compressed {

enum class Codec { mp3, aac, alac };

inline bool supports(Codec codec, double rate) {
  if (codec == Codec::alac) return rate >= 8000 && rate <= 384000;
  if (rate == 32000 || rate == 44100 || rate == 48000) return true;
  return codec == Codec::aac && (rate == 64000 || rate == 88200 || rate == 96000);
}

// mkdtemp gives us a private directory. For exports it is adjacent to the
// destination so a final rename commits the entire file on the same volume.
struct Stage {
  std::string dir, pcm, encoded;
  Stage() = default;
  Stage(const Stage &) = delete;
  Stage &operator=(const Stage &) = delete;
  ~Stage() {
    if (!encoded.empty()) ::unlink(encoded.c_str());
    if (!pcm.empty()) ::unlink(pcm.c_str());
    if (!dir.empty()) ::rmdir(dir.c_str());
  }
  bool create(const std::filesystem::path &parent, std::string &error) {
    dir = std::filesystem::absolute(parent / ".effbandlab-codec-XXXXXX").string();
    if (!::mkdtemp(dir.data())) {
      dir.clear();
      error = "Could not create a private staging directory.";
      return false;
    }
    pcm = dir + "/pcm.wav";
    encoded = dir + "/encoded";
    return true;
  }
};

inline bool convert(std::vector<std::string> args, std::string &error) {
  const char *binary = nullptr;
  for (auto candidate : {"/opt/homebrew/bin/ffmpeg", "/usr/local/bin/ffmpeg"}) {
    if (::access(candidate, X_OK) == 0) { binary = candidate; break; }
  }
  if (!binary) {
    error = "MP3 and M4A require FFmpeg in /opt/homebrew/bin or /usr/local/bin.";
    return false;
  }
  // Pass literal, absolute file paths and arguments directly to the program.
  // Do not inherit PATH, FFREPORT or other configuration from the caller.
  args.insert(args.begin(), {binary, "-nostdin", "-hide_banner", "-loglevel", "error", "-xerror",
                            "-abort_on", "empty_output", "-n", "-filter_threads", "1",
                            "-threads", "1", "-protocol_whitelist", "file"});
  std::vector<char *> argv;
  for (auto &arg : args) argv.push_back(arg.data());
  argv.push_back(nullptr);
  char path[] = "PATH=/usr/bin:/bin", locale[] = "LC_ALL=C";
  char *env[] = {path, locale, nullptr};
  pid_t pid{};
  if (::posix_spawn(&pid, binary, nullptr, nullptr, argv.data(), env) != 0) {
    error = "Could not start the local FFmpeg executable.";
    return false;
  }
  int status{};
  pid_t result;
  do { result = ::waitpid(pid, &status, 0); } while (result == -1 && errno == EINTR);
  if (result != pid || !WIFEXITED(status) || WEXITSTATUS(status) != 0) {
    error = "FFmpeg could not complete the audio conversion.";
    return false;
  }
  return true;
}

inline bool read(const char *path, bool mp3, ebl::Audio &out, std::string &error) {
  struct stat input{};
  if (::stat(path, &input) || !S_ISREG(input.st_mode) || input.st_size <= 0) {
    error = "Choose a nonempty local audio file.";
    return false;
  }
  ebl_mp3_metadata metadata{};
  if (mp3 && ebl_mp3_inspect(path, &metadata) && metadata.truncated) {
    error = "This MP3 is incomplete. Choose a complete local copy.";
    return false;
  }
  if (!mp3 && ebl_m4a_is_truncated(path)) {
    error = "This M4A is incomplete. Choose a complete local copy.";
    return false;
  }
  Stage stage;
  if (!stage.create(std::filesystem::temp_directory_path(), error)) return false;
  // Preserve mono so readWav duplicates samples at unity. An extra frame
  // causes an oversized stream to be rejected instead of silently shortened.
  if (!convert({"-f", mp3 ? "mp3" : "mov", "-codec_whitelist", mp3 ? "mp3,mp3float" : "aac,alac",
                "-i", std::filesystem::absolute(path).string(), "-map", "0:a:0", "-vn", "-sn", "-dn",
                "-map_metadata", "-1", "-af", "atrim=end_sample=" + std::to_string(ebl::kMaxFrames + 1),
                "-threads", "1", "-fs", "3221225472", "-c:a", "pcm_f32le", "-f", "wav", stage.pcm},
               error)) return false;
  // We control the intermediate FFmpeg WAV muxer. Check its first fmt chunk
  // before readWav, which would otherwise drop channels beyond the first two.
  std::unique_ptr<FILE, decltype(&std::fclose)> file(std::fopen(stage.pcm.c_str(), "rb"), std::fclose);
  unsigned char header[24]{};
  if (!file || std::fread(header, 1, sizeof header, file.get()) != sizeof header ||
      std::memcmp(header + 8, "WAVEfmt ", 8) || header[23] || (header[22] != 1 && header[22] != 2)) {
    error = "Expected a mono or stereo MP3 or M4A stream.";
    return false;
  }
  return ebl::readWav(stage.pcm, out, error);
}

// FFmpeg's CBR Info tag can retain up to 46 extra samples for a nearly
// complete final packet. Apple's duration estimate can also count an extra
// packet. Use the same Xing layout as Web/codecs/encoder.js. Only update the
// metadata frame of our own staged MPEG-1 Layer III file. Keep the existing
// audio CRC and recompute the header CRC after writing the exact padding.
inline bool finalizeMP3(const std::string &path, int64_t frames) {
  std::unique_ptr<FILE, decltype(&std::fclose)> f(std::fopen(path.c_str(), "r+b"), std::fclose);
  std::array<uint8_t, 192> h{};
  if (!f || std::fread(h.data(), 1, h.size(), f.get()) != h.size()) return false;
  auto u32 = [&](size_t at) {
    return uint32_t(h[at]) << 24 | uint32_t(h[at+1]) << 16 | uint32_t(h[at+2]) << 8 | h[at+3];
  };
  // MPEG stereo header, four optional fields and a 36-byte encoder tag.
  struct stat st{};
  if ((u32(0) & 0xfffff000) != 0xfffbe000 || (h[3] & 0xc0) == 0xc0 ||
      std::memcmp(h.data()+36, "Info", 4) ||
      u32(40) != 15 || ::fstat(fileno(f.get()), &st) || st.st_size != u32(48) ||
      (std::memcmp(h.data()+156, "Lavc", 4) && std::memcmp(h.data()+156, "LAME", 4))) return false;
  const int delay = (h[177] << 4) | (h[178] >> 4);
  const int64_t padding = int64_t(u32(44)) * 1152 - frames - delay;
  if (delay != 576 || padding < 0 || padding > 4095) return false;
  std::memcpy(h.data()+36, "Xing", 4);
  h[43] = 13; // Count, linear CBR seek table and quality. Omit optional byte count.
  for (int i = 0; i < 100; ++i) h[48+i] = uint8_t(256 * i / 100);
  std::memmove(h.data()+148, h.data()+152, 40);
  std::memcpy(h.data()+152, "LAME     ", 9);
  h[161] = 1; // CBR
  h[172] = 255;
  h[174] = uint8_t((delay << 4) | (padding >> 8));
  h[175] = uint8_t(padding);
  uint16_t crc = 0;
  for (int i = 0; i < 186; ++i) {
    crc ^= h[i];
    for (int j = 0; j < 8; ++j) crc = (crc >> 1) ^ (crc & 1 ? 0xa001 : 0);
  }
  h[186] = uint8_t(crc >> 8);
  h[187] = uint8_t(crc);
  std::fill(h.begin()+188, h.end(), 0);
  if (std::fseek(f.get(), 0, SEEK_SET) ||
      std::fwrite(h.data(), 1, h.size(), f.get()) != h.size()) return false;
  return std::fclose(f.release()) == 0;
}

inline bool write(const char *path, Codec codec, const ebl::Audio &audio, std::string &error) {
  Stage stage;
  if (!stage.create(std::filesystem::path(path).parent_path(), error)) return false;
  // Quantize ALAC once using the core's deterministic 24-bit WAV/FLAC dither.
  if (!ebl::writeWav(stage.pcm, audio, codec == Codec::alac ? 24 : 32, error)) return false;
  const bool mp3 = codec == Codec::mp3;
  std::vector<std::string> args = {"-f", "wav", "-i", stage.pcm, "-map", "0:a:0",
                                   "-map_metadata", "-1", "-threads", "1"};
  if (mp3) {
    args.insert(args.end(), {"-c:a", "libmp3lame", "-b:a", "320k", "-id3v2_version", "0",
                             "-write_xing", "1", "-f", "mp3"});
  } else {
    if (codec == Codec::alac) args.insert(args.end(), {"-c:a", "alac", "-sample_fmt", "s32p"});
    else args.insert(args.end(), {"-c:a", "aac", "-profile:a", "aac_low", "-b:a", "256k"});
    args.insert(args.end(), {"-movie_timescale", std::to_string(int(audio.sampleRate)), "-f", "ipod"});
  }
  stage.encoded += mp3 ? ".mp3" : ".m4a";
  args.push_back(stage.encoded);
  if (!convert(std::move(args), error)) return false;
  ebl_mp3_metadata metadata{};
  if (mp3 && (!finalizeMP3(stage.encoded, audio.frames()) ||
              !ebl_mp3_inspect(stage.encoded.c_str(), &metadata) ||
              metadata.pcm_frames != audio.frames() || metadata.sample_rate != audio.sampleRate)) {
    error = "Could not verify the MP3 encoder's gapless metadata.";
    return false;
  }
  if (::rename(stage.encoded.c_str(), path)) {
    error = "Could not commit the completed export. Check the destination.";
    return false;
  }
  return true;
}

} // namespace compressed
