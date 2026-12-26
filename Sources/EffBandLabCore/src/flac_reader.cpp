// Bounded reader for native FLAC streams (RFC 9639, sections 8 and 9).
// No seeking, external metadata, network access or system codec is required.
// Frame numbers, bit widths, residuals, both CRCs and lengths are checked
// before a decoded block is committed to the returned PCM.
#include "../include/effbandlab_flac_reader.h"
#include "audio.hpp"
#include "flac_crc.hpp"

#ifndef __wasm__
#include <cstdio>
#include <memory>
#include <utility>
#endif

namespace {
constexpr uint64_t metadataLimit = 64ull << 20;
constexpr uint64_t frameLimit = 2ull << 20;
constexpr unsigned unaryLimit = 1u << 20;

#ifdef __wasm__
extern "C" __attribute__((import_module("host"), import_name("readFlac")))
int readFlac(uint8_t *buffer, int size);
extern "C" __attribute__((import_module("host"), import_name("writePcm")))
int writePcm(const float *left, const float *right, int n, int rate, int channels, int expected);
extern "C" __attribute__((import_module("host"), import_name("progress")))
void reportFlac(double fraction);
#endif

struct Stream {
#ifndef __wasm__
  std::FILE *file;
  ebl_progress_fn callback;
  void *ctx;
  ebl::Audio result{};
#endif
  int read(uint8_t *p, int n) {
#ifdef __wasm__
    return readFlac(p, n);
#else
    const size_t count = std::fread(p, 1, size_t(n), file);
    return std::ferror(file) ? -1 : int(count);
#endif
  }
  bool progress(double p) {
#ifdef __wasm__
    reportFlac(p);
    return true;
#else
    return !callback || callback(p, ctx) != 0;
#endif
  }
  bool append(const float *l, const float *r, int n, int rate, int channels, int expected, int limit) {
#ifdef __wasm__
    (void)limit;
    return writePcm(l, r, n, rate, channels, expected) != 0;
#else
    (void)channels;
    result.sampleRate = rate;
    // Grow only after complete, verified frames. A forged total in STREAMINFO
    // must not allocate an entire track before a single frame is read.
    const size_t target = result.l.size() + size_t(n);
    const size_t bound = size_t(expected ? expected : limit);
    if (target > bound) return false;
    if (target > result.l.capacity()) {
      size_t reserve = std::max<size_t>(65536, result.l.capacity() * 2);
      reserve = std::min(bound, std::max(target, reserve));
      result.l.reserve(reserve);
      result.r.reserve(reserve);
    }
    result.l.insert(result.l.end(), l, l + n);
    result.r.insert(result.r.end(), r, r + n);
    return true;
#endif
  }
};

struct Reader {
  Stream &stream;
  uint8_t data[65536];
  int next = 0, end = 0;
  uint64_t position = 0, bound = metadataLimit, buffer = 0;
  unsigned held = 0;
  bool header = false, frame = false;
  uint8_t crc8 = 0;
  uint16_t crc16 = 0;
  const char *error = nullptr;

  explicit Reader(Stream &s) : stream(s) {}
  bool fail(const char *reason) {
    if (!error) error = reason;
    return false;
  }
  bool available() {
    if (error) return false;
    if (next != end) return true;
    next = 0;
    end = stream.read(data, int(sizeof data));
    if (end < 0 || end > int(sizeof data)) return fail("Could not read the FLAC file.");
    return end != 0;
  }
  // The widest field consumed in one read is the 36-bit sample count.
  uint64_t get(unsigned width) {
    if (error || !width) return 0;
    while (held < width) {
      if (position >= bound) return fail("FLAC metadata or a frame exceeds its size limit.");
      if (!available()) return fail("The FLAC file ended in the middle of a field.");
      const uint8_t b = data[next++];
      ++position;
      if (header) crc8 = ebl::flac::crc8(crc8, b);
      if (frame) crc16 = ebl::flac::crc16(crc16, b);
      buffer = (buffer << 8) | b;
      held += 8;
    }
    held -= width;
    return (buffer >> held) & ((uint64_t{1} << width) - 1);
  }
  int64_t signedValue(unsigned width) {
    if (!width) return 0;
    const int64_t v = int64_t(get(width));
    const int64_t sign = int64_t{1} << (width - 1);
    return v >= sign ? v - 2 * sign : v;
  }
  uint32_t unary(uint32_t maxZeros) {
    uint32_t count = 0;
    while (!error && get(1) == 0) {
      if (count == maxZeros) return fail("The FLAC unary value is too large.");
      ++count;
    }
    return count;
  }
  bool skipBytes(uint32_t n) {
    if (position + n > bound || held != 0) return fail("Invalid FLAC metadata length.");
    while (n > 0) {
      if (!available()) return fail("Incomplete FLAC metadata.");
      const uint32_t skip = std::min(n, uint32_t(end - next));
      next += int(skip);
      position += skip;
      n -= skip;
    }
    return true;
  }
};

struct Decoder {
  Reader in;
  int limit, rate = 0, channels = 0, bits = 0;
  int minBlock = 0, maxBlock = 0, minFrame = 0, maxFrame = 0;
  int total = 0, decoded = 0, index = 0;
  bool variable = false, lastOnly = false;
  int firstBlock = 0;
  std::vector<int64_t> pcm[2];
  std::vector<float> output[2];

  Decoder(Stream &s, int maxFrames) : in(s), limit(maxFrames) {}

  bool metadata() {
    if (in.get(32) != 0x664c6143) return in.fail("Choose a native FLAC file.");
    bool last = in.get(1) != 0;
    if (in.get(7) != 0 || in.get(24) != 34) return in.fail("Invalid FLAC stream information.");
    minBlock = int(in.get(16));
    maxBlock = int(in.get(16));
    minFrame = int(in.get(24));
    maxFrame = int(in.get(24));
    rate = int(in.get(20));
    channels = int(in.get(3)) + 1;
    bits = int(in.get(5)) + 1;
    const uint64_t count = in.get(36);
    if (count > uint64_t(limit)) return in.fail("The FLAC track exceeds this device's frame limit.");
    total = int(count);
    if (!in.skipBytes(16)) return false; // optional whole-stream MD5
    if (rate < 8000 || rate > 384000 || channels > 2 || bits < 4 || bits > 32)
      return in.fail("Choose mono or stereo FLAC between 8 and 384 kHz.");
    if (minBlock < 16 || minBlock > maxBlock || (maxFrame && minFrame > maxFrame))
      return in.fail("Invalid FLAC block or frame bounds.");
    for (int i = 0; !last; ++i) {
      if (i == 4096) return in.fail("Too many FLAC metadata blocks.");
      last = in.get(1) != 0;
      const unsigned type = unsigned(in.get(7));
      const unsigned len = unsigned(in.get(24));
      if (!type || type == 127) return in.fail("Invalid FLAC metadata block.");
      if (!in.skipBytes(len)) return false;
    }
    const size_t scratch = size_t(std::min(maxBlock, total ? total : limit));
    for (int c = 0; c < 2; ++c) {
      pcm[c].assign(scratch, 0);
      output[c].assign(scratch, 0);
    }
    return !in.error;
  }

  bool counter() {
    const unsigned first = unsigned(in.get(8));
    unsigned count = 0;
    while (first & (128u >> count)) ++count;
    if (count == 1 || count > (variable ? 7u : 6u)) return in.fail("Invalid FLAC frame counter.");
    uint64_t value = first & (127u >> count);
    for (unsigned i = 1; i < count; ++i) {
      const auto byte = in.get(8);
      if ((byte & 192) != 128) return in.fail("Invalid FLAC frame counter.");
      value = (value << 6) | (byte & 63);
    }
    constexpr uint64_t minimum[]{0, 0, 128, 2048, 65536, 2097152, 67108864, 2147483648};
    if (value < minimum[count] || value != uint64_t(variable ? decoded : index))
      return in.fail("Missing or out-of-order FLAC frame.");
    return !in.error;
  }

  // Read folded Rice or escaped residuals and apply the predictor immediately.
  // Each preceding sample has already been checked against its subframe width.
  // Worst-case LPC products use 33-bit samples, 15-bit coefficients, 32 terms.
  bool predicted(int64_t *samples, int n, unsigned width, unsigned type) {
    const bool linear = type >= 32;
    const int order = int(type) - (linear ? 31 : 8);
    if (order >= n) return in.fail("Invalid FLAC predictor order.");
    for (int i = 0; i < order; ++i) samples[i] = in.signedValue(width);
    int32_t coefficients[32]{};
    int shift = 0;
    if (linear) {
      const unsigned precision = unsigned(in.get(4)) + 1;
      shift = int(in.signedValue(5));
      if (precision > 15 || shift < 0) return in.fail("Invalid FLAC linear predictor.");
      for (int i = 0; i < order; ++i) coefficients[i] = int32_t(in.signedValue(precision));
    } else {
      constexpr int fixed[5][4]{{}, {1}, {2, -1}, {3, -3, 1}, {4, -6, 4, -1}};
      for (int i = 0; i < order; ++i) coefficients[i] = fixed[order][i];
    }
    const unsigned method = unsigned(in.get(2));
    const int partitions = 1 << in.get(4);
    const int span = n / partitions;
    if (method > 1 || n % partitions != 0 || span <= order) return in.fail("Invalid FLAC residual partitions.");
    const int64_t high = int64_t{1} << (width - 1);
    int pos = order;
    for (int p = 0; p < partitions && !in.error; ++p) {
      const unsigned k = unsigned(in.get(4 + method));
      const bool escaped = k == (1u << (4 + method)) - 1;
      const unsigned rawWidth = escaped ? unsigned(in.get(5)) : 0;
      const int end = (p + 1) * span;
      while (pos < end && !in.error) {
        int64_t residual;
        if (escaped) {
          residual = in.signedValue(rawWidth);
        } else {
          const auto quotient = in.unary(std::min(unaryLimit, 0xfffffffeu >> k));
          const uint64_t folded = (uint64_t(quotient) << k) | in.get(k);
          if (folded > 0xfffffffeu) return in.fail("Invalid FLAC residual sample.");
          residual = (folded & 1) ? -1 - int64_t(folded >> 1) : int64_t(folded >> 1);
        }
        int64_t sum = 0;
        for (int i = 0; i < order; ++i) sum += coefficients[i] * samples[pos - 1 - i];
        const int64_t value = (sum >> shift) + residual;
        if (value < -high || value >= high) return in.fail("FLAC sample exceeds its declared precision.");
        samples[pos++] = value;
      }
    }
    return !in.error;
  }

  bool subframe(int64_t *samples, unsigned width, int n) {
    if (in.get(1)) return in.fail("Invalid FLAC subframe header.");
    const unsigned type = unsigned(in.get(6));
    const unsigned wasted = in.get(1) ? 1 + in.unary(width - 2) : 0;
    if (in.error || wasted >= width) return in.fail("Invalid wasted bits in FLAC subframe.");
    width -= wasted;
    if (type == 0) {
      const auto value = in.signedValue(width);
      for (int i = 0; i < n; ++i) samples[i] = value;
    } else if (type == 1) {
      for (int i = 0; i < n && !in.error; ++i) samples[i] = in.signedValue(width);
    } else if ((type >= 8 && type <= 12) || type >= 32) {
      if (!predicted(samples, n, width, type)) return false;
    } else {
      return in.fail("Unsupported FLAC subframe type.");
    }
    if (wasted && !in.error) {
      const int64_t factor = int64_t{1} << wasted;
      for (int i = 0; i < n; ++i) samples[i] *= factor;
    }
    return !in.error;
  }

  bool frame() {
    if (lastOnly || (total && decoded == total)) return in.fail("Unexpected data after the final FLAC frame.");
    const auto start = in.position;
    const auto budget = metadataLimit + frameLimit + uint64_t(limit) * 12;
    in.bound = std::min(start + frameLimit, budget);
    in.header = in.frame = true;
    in.crc8 = 0;
    in.crc16 = 0;
    if (in.get(15) != 0x7ffc) return in.fail("Missing FLAC frame header.");
    const bool strategy = in.get(1) != 0;
    if (index && variable != strategy) return in.fail("Inconsistent FLAC blocking strategy.");
    variable = strategy;
    const int sizeCode = int(in.get(4));
    const int rateCode = int(in.get(4));
    const int mode = int(in.get(4));
    const int depthCode = int(in.get(3));
    if (in.get(1) || !sizeCode || rateCode == 15 || depthCode == 3)
      return in.fail("Invalid FLAC frame header.");
    if (channels == 1 ? mode != 0 : (mode != 1 && mode != 8 && mode != 9 && mode != 10))
      return in.fail("Inconsistent FLAC channel layout.");
    if (!counter()) return false;
    int n;
    if (sizeCode == 1) n = 192;
    else if (sizeCode <= 5) n = 576 << (sizeCode - 2);
    else if (sizeCode <= 7) n = int(in.get(sizeCode == 6 ? 8 : 16)) + 1;
    else n = 1 << sizeCode;
    if (n > maxBlock || n > limit - decoded || (total && n > total - decoded))
      return in.fail("Invalid FLAC block length or track exceeds the frame limit.");
    if (!index) firstBlock = n;
    if (!variable && n > firstBlock) return in.fail("Unexpected FLAC block size.");
    lastOnly = n < minBlock || (!variable && n < firstBlock);
    const int depths[]{bits, 8, 12, 0, 16, 20, 24, 32};
    const int rates[]{rate, 88200, 176400, 192000, 8000, 16000, 22050, 24000, 32000, 44100, 48000, 96000};
    const int hz = rateCode < 12 ? rates[rateCode] :
                   rateCode == 12 ? int(in.get(8)) * 1000 : int(in.get(16)) * (rateCode == 14 ? 10 : 1);
    if (depths[depthCode] != bits || hz != rate) return in.fail("The FLAC format changes inside the track.");
    in.get(8);
    in.header = false;
    if (in.error || in.crc8) return in.fail("FLAC header checksum failed.");
    if (!subframe(pcm[0].data(), unsigned(bits) + (mode == 9), n)) return false;
    if (channels == 2 && !subframe(pcm[1].data(), unsigned(bits) + (mode == 8 || mode == 10), n)) return false;
    if (in.get(in.held)) return in.fail("Invalid FLAC frame padding.");
    in.get(16);
    in.frame = false;
    if (in.error || in.crc16) return in.fail("FLAC frame checksum failed.");
    if (in.position - start < uint64_t(minFrame) || (maxFrame && in.position - start > uint64_t(maxFrame)))
      return in.fail("FLAC frame size contradicts stream information.");

    const int64_t scale = int64_t{1} << (bits - 1);
    for (size_t i = 0; i < size_t(n); ++i) {
      int64_t l = pcm[0][i], r = channels == 1 ? l : pcm[1][i];
      if (mode == 8) r = l - r;
      else if (mode == 9) l += r;
      else if (mode == 10) {
        const auto doubled = 2 * l + (r & 1);
        l = (doubled + r) >> 1;
        r = (doubled - r) >> 1;
      }
      if (l < -scale || l >= scale || r < -scale || r >= scale)
        return in.fail("Invalid stereo samples in FLAC frame.");
      output[0][i] = float(double(l) / scale);
      output[1][i] = float(double(r) / scale);
    }
    if (!in.stream.append(output[0].data(), output[1].data(), n, rate, channels, total, limit))
      return in.fail("Not enough memory for the decoded FLAC track.");
    decoded += n;
    ++index;
    return true;
  }

  const char *decode() {
    if (limit <= 0) return "The FLAC frame limit must be positive.";
    if (!in.stream.progress(0)) return "FLAC import cancelled.";
    if (!metadata()) return in.error;
    while (in.available()) {
      if (!frame()) return in.error;
      if (!in.stream.progress(total ? double(decoded) / total : 0)) return "FLAC import cancelled.";
    }
    if (in.error) return in.error;
    if (!decoded || (total && decoded != total)) return "The FLAC file is empty or incomplete.";
    if (!total && !in.stream.progress(1)) return "FLAC import cancelled.";
    return nullptr;
  }
};
} // namespace

#ifdef __wasm__
extern "C" __attribute__((export_name("decodeFlac"))) const char *decodeFlac(int maxFrames) {
  Stream stream;
  Decoder decoder(stream, std::min(maxFrames, int(ebl::kMaxFrames)));
  return decoder.decode();
}
#else
extern "C" ebl_audio *ebl_flac_read(const char *path, int64_t maxFrames, int32_t *channels,
                                     ebl_progress_fn progress, void *ctx, char *err, int32_t len) {
  auto fail = [&](const char *reason) -> ebl_audio * {
    if (err && len > 0) std::snprintf(err, size_t(len), "%s", reason);
    return nullptr;
  };
  if (err && len > 0) err[0] = 0;
  if (channels) *channels = 0;
  if (!path || !*path || maxFrames <= 0) return fail("Invalid FLAC path or frame limit.");
  try {
    std::unique_ptr<std::FILE, decltype(&std::fclose)> file(std::fopen(path, "rb"), std::fclose);
    if (!file) return fail("Could not open the FLAC file.");
    Stream stream{file.get(), progress, ctx};
    Decoder decoder(stream, int(std::min(maxFrames, ebl::kMaxFrames)));
    if (const char *problem = decoder.decode()) return fail(problem);
    auto *audio = ebl::takeAudio(std::move(stream.result));
    if (!audio) return fail("Could not allocate the decoded FLAC track.");
    if (channels) *channels = decoder.channels;
    return audio;
  } catch (...) {
    return fail("Not enough memory to read the FLAC file.");
  }
}
#endif
