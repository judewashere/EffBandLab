#include "audio.hpp"
#include "dsp.hpp"

#ifndef __wasm__
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <memory>
#include <unistd.h>
#endif

namespace ebl {

#ifndef __wasm__
namespace {

uint32_t u32(const uint8_t *p) {
  return uint32_t(p[0]) | uint32_t(p[1]) << 8 | uint32_t(p[2]) << 16 | uint32_t(p[3]) << 24;
}
uint16_t u16(const uint8_t *p) { return uint16_t(p[0] | p[1] << 8); }

} // namespace

bool parseWav(const uint8_t *data, size_t size, Audio &out, std::string &error) {
  if (!data || size < 12 || std::memcmp(data, "RIFF", 4) != 0 ||
      std::memcmp(data + 8, "WAVE", 4) != 0) {
    error = "This is not a WAV file.";
    return false;
  }
  // Pipes may use the all-ones marker for unknown RIFF and data sizes.
  // A finite declared length is binding, so a partial copy never passes as
  // a successful decode of a shorter file.
  const uint32_t riff = u32(data + 4);
  if (riff != UINT32_MAX) {
    if (riff < 4 || riff > size - 8) {
      error = "Invalid or incomplete WAV file.";
      return false;
    }
    size = size_t(riff) + 8;
  }
  int format = 0, channels = 0, bits = 0, blockAlign = 0;
  uint32_t rate = 0;
  const uint8_t *pcm = nullptr;
  size_t pcmSize = 0;
  size_t at = 12;
  while (size - at >= 8) {
    const uint8_t *h = data + at;
    size_t len = u32(h + 4);
    const size_t avail = size - at - 8;
    const bool isData = std::memcmp(h, "data", 4) == 0;
    if (isData && len == UINT32_MAX && riff == UINT32_MAX) len = avail;
    if (len > avail) {
      error = "A WAV chunk is incomplete.";
      return false;
    }
    if (std::memcmp(h, "fmt ", 4) == 0 && len >= 16) {
      format = u16(h + 8);
      channels = u16(h + 10);
      rate = u32(h + 12);
      blockAlign = u16(h + 20);
      bits = u16(h + 22);
      if (format == 0xFFFE) {
        // The extension's complete subtype GUID must identify PCM or IEEE float.
        constexpr uint8_t suffix[] = {0, 0, 0, 0, 0x10, 0, 0x80, 0, 0, 0xaa, 0, 0x38, 0x9b, 0x71};
        if (len < 40 || u16(h + 24) < 22 || u16(h + 24) > len - 18 ||
            u16(h + 26) > bits || std::memcmp(h + 34, suffix, sizeof suffix)) {
          error = "Unsupported extended WAV format.";
          return false;
        }
        format = u16(h + 32);
      }
    } else if (isData) {
      pcm = h + 8;
      pcmSize = len;
    }
    at += 8 + len;
    if ((len & 1) && at < size) ++at;
  }
  if (!pcm || channels == 0) {
    error = "The WAV file has no audio data.";
    return false;
  }
  if (channels > 32 || rate < 8000 || rate > 384000) {
    error = "Unsupported channel count or sample rate.";
    return false;
  }
  const bool isFloat = format == 3;
  const bool ok = (format == 1 && (bits == 8 || bits == 16 || bits == 24 || bits == 32)) ||
                  (isFloat && (bits == 32 || bits == 64));
  if (!ok) {
    error = "Unsupported WAV encoding. Use PCM or float.";
    return false;
  }
  const size_t bytes = bits / 8;
  const size_t frameSize = bytes * channels;
  if (size_t(blockAlign) != frameSize || pcmSize % frameSize != 0) {
    error = "WAV data does not contain complete sample frames.";
    return false;
  }
  const int64_t frames = static_cast<int64_t>(pcmSize / frameSize);
  if (frames <= 0) {
    error = "The file contains no samples.";
    return false;
  }
  if (frames > kMaxFrames) {
    error = "The file is too long (the limit is about one hour).";
    return false;
  }
  Audio decoded;
  decoded.sampleRate = rate;
  decoded.resize(frames);
  auto sample = [&](const uint8_t *p) -> float {
    if (isFloat) {
      if (bits == 32) { float f; std::memcpy(&f, p, 4); return f; }
      double d;
      std::memcpy(&d, p, 8);
      return std::isfinite(d) ? static_cast<float>(std::clamp(d, -64., 64.)) : 0.f;
    }
    if (bits == 8) return (int(*p) - 128) / 128.f;
    if (bits == 16) return static_cast<float>(static_cast<int16_t>(u16(p)) / 32768.0);
    if (bits == 24) {
      int32_t v = int32_t(p[0]) | int32_t(p[1]) << 8 | int32_t(p[2]) << 16;
      if (v & 0x800000) v -= 0x1000000;
      return static_cast<float>(v / 8388608.0);
    }
    return static_cast<float>(static_cast<int32_t>(u32(p)) / 2147483648.0);
  };
  const size_t right = channels > 1 ? bytes : 0;
  for (int64_t i = 0; i < frames; ++i) {
    const uint8_t *p = pcm + i * frameSize;
    decoded.l[i] = sample(p);
    decoded.r[i] = sample(p + right);
  }
  sanitize(decoded);
  out = std::move(decoded);
  return true;
}

bool readWav(const std::string &path, Audio &out, std::string &error) {
  std::unique_ptr<std::FILE, decltype(&std::fclose)> f(std::fopen(path.c_str(), "rb"), &std::fclose);
  if (!f) { error = "The file could not be opened."; return false; }
  constexpr size_t limit = size_t(3) << 30;
  try {
    std::vector<uint8_t> data;
    if (std::fseek(f.get(), 0, SEEK_END) == 0) {
      const long length = std::ftell(f.get());
      if (length < 0 || std::fseek(f.get(), 0, SEEK_SET) != 0) {
        error = "The WAV file could not be read.";
        return false;
      }
      if (size_t(length) > limit) { error = "WAV file exceeds the 3 GiB input limit."; return false; }
      data.reserve(static_cast<size_t>(length));
    }
    uint8_t chunk[1 << 16];
    while (const size_t n = std::fread(chunk, 1, sizeof chunk, f.get())) {
      if (n > limit - data.size()) { error = "WAV file exceeds the 3 GiB input limit."; return false; }
      data.insert(data.end(), chunk, chunk + n);
    }
    if (std::ferror(f.get())) { error = "Reading WAV data failed."; return false; }
    return parseWav(data.data(), data.size(), out, error);
  } catch (const std::bad_alloc &) {
    error = "Not enough memory to decode the file.";
    return false;
  }
}

bool writeWav(const std::string &path, const Audio &a, int bits, std::string &error) {
  if (bits != 16 && bits != 24 && bits != 32) { error = "Unsupported bit depth."; return false; }
  if (path.empty() || a.frames() == 0 || a.l.size() != a.r.size() ||
      !(a.sampleRate >= 8000 && a.sampleRate <= 384000)) {
    error = "Invalid audio or output path.";
    return false;
  }
  const size_t bytes = bits / 8;
  const uint64_t dataSize = uint64_t(a.frames()) * 2 * bytes;
  if (dataSize > 0xFFFF0000ull) { error = "Too long for a WAV file."; return false; }
  std::vector<uint8_t> buf;
  buf.reserve((1 << 16) + 8); // complete one stereo frame before flushing
  // A unique file in the destination's directory allows atomic replacement
  // without touching another export or any pre-existing ".partial" file.
  std::string tmp = path.substr(0, path.find_last_of('/') + 1) + ".effbandlab-XXXXXX";
  const int fd = ::mkstemp(tmp.data());
  std::FILE *f = fd < 0 ? nullptr : ::fdopen(fd, "wb");
  if (!f) {
    if (fd >= 0) { ::close(fd); std::remove(tmp.c_str()); }
    error = "Could not create the file there. Check the folder's permissions.";
    return false;
  }
  auto put = [&](const void *p, size_t n) {
    const uint8_t *b = static_cast<const uint8_t *>(p);
    buf.insert(buf.end(), b, b + n);
  };
  auto put32 = [&](uint32_t v) { uint8_t b[4] = {uint8_t(v), uint8_t(v >> 8), uint8_t(v >> 16), uint8_t(v >> 24)}; put(b, 4); };
  auto put16 = [&](uint16_t v) { uint8_t b[2] = {uint8_t(v), uint8_t(v >> 8)}; put(b, 2); };
  bool ok = true;
  auto flush = [&] {
    if (!buf.empty() && std::fwrite(buf.data(), 1, buf.size(), f) != buf.size()) ok = false;
    buf.clear();
  };

  put("RIFF", 4); put32(uint32_t(36 + dataSize)); put("WAVE", 4);
  put("fmt ", 4); put32(16);
  put16(bits == 32 ? 3 : 1); put16(2);
  const uint32_t rate = uint32_t(std::llround(a.sampleRate));
  put32(rate); put32(rate * 2 * uint32_t(bytes)); put16(uint16_t(2 * bytes)); put16(uint16_t(bits));
  put("data", 4); put32(uint32_t(dataSize));

  Dither dither;
  const double scale = bits == 16 ? 32768.0 : 8388608.0;
  for (int64_t i = 0; i < a.frames() && ok; ++i) {
    for (float v : {a.l[i], a.r[i]}) {
      if (!std::isfinite(v)) v = 0;
      if (bits == 32) { put(&v, 4); continue; }
      double q = std::floor(double(v) * scale + 0.5 + dither.tpdf());
      q = std::clamp(q, -scale, scale - 1);
      const int32_t s = static_cast<int32_t>(q);
      const uint8_t b[3] = {uint8_t(s), uint8_t(s >> 8), uint8_t(s >> 16)};
      put(b, bytes);
    }
    if (buf.size() >= (1 << 16)) flush();
  }
  flush();
  if (std::fclose(f) != 0) ok = false;
  if (ok && std::rename(tmp.c_str(), path.c_str()) != 0) ok = false;
  if (!ok) {
    std::remove(tmp.c_str());
    error = "Writing the file failed. Check that the disk has space.";
  }
  return ok;
}

#endif // The web worker handles file I/O and PCM decoding.

// Windowed-sinc conversion. 128 input-rate taps at unity ratio; the passband
// reaches about 0.92 of the lower Nyquist frequency.
Audio resample(const Audio &in, double outRate) {
  return resample(in, outRate, {});
}

#ifdef __wasm__
Audio resample(const Audio &in, double outRate, const Progress &progress) {
  constexpr int64_t offset = 0, duration = 0;
#else
Audio resample(const Audio &in, double outRate, const Progress &progress) {
  return resampleWindow(in, outRate, 0, 0, progress);
}

Audio resampleWindow(const Audio &in, double outRate, int64_t offset, int64_t duration,
                     const Progress &progress) {
#endif
  if (!(outRate >= 8000 && outRate <= 384000) ||
      !(in.sampleRate >= 8000 && in.sampleRate <= 384000) ||
      in.frames() == 0 || in.frames() > kMaxFrames || in.l.size() != in.r.size()) return {};
  const double ratio = outRate / in.sampleRate;
  int64_t frames = std::max<int64_t>(1, std::llround(in.frames() * ratio));
  int64_t firstFrame = 0, capacity = frames;
  if (duration) {
    if (duration < 0 || duration > kMaxFrames || offset < -kMaxFrames || offset >= duration ||
        offset + frames <= 0 || outRate == in.sampleRate) return {};
    firstFrame = std::max<int64_t>(0, -offset);
    frames = std::min(frames, duration - offset) - firstFrame;
    capacity = duration;
  }
  if (frames > kMaxFrames) return {};
  if (progress && !progress(0)) return {};
  if (outRate == in.sampleRate) {
    if (!progress) return in;
    // C++ callers receive an independent buffer. The C API can share the
    // immutable source instead, so it only needs the endpoint callbacks.
    Audio copy;
    copy.sampleRate = outRate;
    copy.l.reserve(frames);
    copy.r.reserve(frames);
    for (int64_t at = 0; at < frames;) {
      const int64_t end = std::min(frames, at + 65536);
      copy.l.insert(copy.l.end(), in.l.begin() + at, in.l.begin() + end);
      copy.r.insert(copy.r.end(), in.r.begin() + at, in.r.begin() + end);
      if (!progress(double(end) / frames)) return {};
      at = end;
    }
    return copy;
  }
  const double scale = std::min(1.0, ratio);
  const double cutoff = 0.5 * scale * 0.97; // cycles per input sample
  const int half = static_cast<int>(std::ceil(64 / scale));
  const int res = 2048; // table points per input sample
  std::vector<double> table(size_t(half) * res + 2, 0.0);
  const double beta = 10.0, i0 = besselI0(beta);
  constexpr double setup = 0.05;
  for (size_t i = 0; i < table.size(); ++i) {
    if (progress && i && i % 16384 == 0 && !progress(setup * i / table.size())) return {};
    const double t = double(i) / res;
    const double x = t / half;
    if (x >= 1) continue;
    table[i] = 2 * cutoff * sinc(2 * cutoff * t) * besselI0(beta * std::sqrt(1 - x * x)) / i0;
  }
  if (progress && !progress(setup)) return {};
  Audio out;
  out.sampleRate = outRate;
  // Allocate capacity once without first zero-filling a long track.
  out.l.reserve(capacity);
  out.r.reserve(capacity);
  // Offset and trailing silence can themselves span minutes. Keep them
  // cancellable and include them in the same monotone progress timeline.
  const auto padTo = [&](int64_t end) {
    while (out.frames() < end) {
      const int64_t next = std::min(end, out.frames() + 65536);
      while (out.frames() < next) {
        out.l.push_back(0);
        out.r.push_back(0);
      }
      if (progress && next < capacity && !progress(setup + (1.0 - setup) * next / capacity))
        return false;
    }
    return true;
  };
  const int64_t lead = duration ? std::max<int64_t>(0, offset) : 0;
  if (lead && !padTo(lead)) return {};
  // Bound the work between callbacks even at the widest downsampling kernels.
  const int64_t interval = 262144 / half;
  int64_t next = interval;
  const int64_t n = in.frames();
  for (int64_t j = 0; j < frames; ++j) {
    if (progress && j == next) {
      if (!progress(setup + (1.0 - setup) * (lead + j) / capacity)) return {};
      next += interval;
    }
    const double t = double(firstFrame + j) / ratio;
    const int64_t base = static_cast<int64_t>(std::floor(t));
    double sl = 0, sr = 0;
    const int64_t first = std::max<int64_t>(0, base - half + 1);
    const int64_t last = std::min<int64_t>(n - 1, base + half);
    for (int64_t k = first; k <= last; ++k) {
      const double d = std::fabs(t - double(k)) * res;
      const size_t i = static_cast<size_t>(d);
      if (i + 1 >= table.size()) continue;
      const double h = table[i] + (d - double(i)) * (table[i + 1] - table[i]);
      sl += h * in.l[k];
      sr += h * in.r[k];
    }
    out.l.push_back(static_cast<float>(sl));
    out.r.push_back(static_cast<float>(sr));
  }
  if (duration && !padTo(capacity)) return {};
  if (progress && !progress(1)) return {};
  return out;
}

#ifndef __wasm__
void computePeaks(const std::vector<float> &l, const std::vector<float> &r, int buckets, float *mins,
                  float *maxs) {
  const int64_t n = static_cast<int64_t>(std::min(l.size(), r.size()));
  for (int b = 0; b < buckets; ++b) {
    const int64_t from = n * b / buckets, to = std::max<int64_t>(from + 1, n * (b + 1) / buckets);
    float lo = n ? l[from] : 0, hi = lo;
    for (int64_t i = from; i < std::min(to, n); ++i) {
      lo = std::min({lo, l[i], r[i]});
      hi = std::max({hi, l[i], r[i]});
    }
    mins[b] = lo;
    maxs[b] = hi;
  }
}

#endif

} // namespace ebl
