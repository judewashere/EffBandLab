// A short final moov atom may still decode with its last bytes missing.
// Walk top-level ISO BMFF boxes only. Never load or descend into payloads.
#include "../include/effbandlab.h"

#include <cstdio>
#include <cstring>
#include <memory>
#include <sys/stat.h>

namespace {
uint64_t sizeField(const uint8_t *p, int bytes) {
  uint64_t n = 0;
  for (int i = 0; i < bytes; ++i) n = (n << 8) | p[i];
  return n;
}
} // namespace

extern "C" int32_t ebl_m4a_is_truncated(const char *path) {
  struct stat info{};
  if (!path || ::stat(path, &info) || !S_ISREG(info.st_mode)) return 0;
  std::unique_ptr<FILE, decltype(&std::fclose)> f(std::fopen(path, "rb"), std::fclose);
  if (!f || ::fstat(fileno(f.get()), &info) || info.st_size <= 0) return 0;
  uint64_t remaining = uint64_t(info.st_size);
  bool container = false;
  for (int i = 0; i < 4096 && remaining >= 8; ++i) {
    uint8_t header[8];
    if (std::fread(header, 1, 8, f.get()) != 8) return 0;
    const bool required = !std::memcmp(header + 4, "moov", 4) || !std::memcmp(header + 4, "mdat", 4);
    const bool ftyp = !std::memcmp(header + 4, "ftyp", 4);
    uint64_t size = sizeField(header, 4);
    if (!size) return 0; // Box extends through EOF. No known length to compare.
    const uint64_t overhead = size == 1 ? 16 : 8;
    if (size == 1) {
      if (remaining < 16) return container && required;
      if (std::fread(header, 1, 8, f.get()) != 8) return 0;
      size = sizeField(header, 8);
    }
    if (size < overhead) return 0; // Invalid size alone is not evidence of a short copy.
    if (size > remaining) return container && required;
    const uint64_t body = size - overhead;
    // ftyp contains a major brand, a minor version and zero or more brands.
    if (ftyp && body >= 8 && body % 4 == 0) container = true;
    remaining -= size;
    if (remaining < 8 || ::fseeko(f.get(), static_cast<off_t>(body), SEEK_CUR)) return 0;
  }
  return 0;
}
