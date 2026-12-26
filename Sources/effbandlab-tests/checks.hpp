#pragma once

#include "analysis.hpp"
#include "engine.hpp"
#include "signals.hpp"

#include <cstdio>
#include <memory>
#include <stdexcept>
#include <string>

namespace test {

// Unlike assert(), these checks stay enabled in release builds.
inline void require(bool success, const char *what, const char *file, int line) {
  if (!success)
    throw std::runtime_error(std::string(file) + ":" + std::to_string(line) + " " + what);
}

#define CHECK(expr) ::test::require(bool(expr), #expr, __FILE__, __LINE__)

inline void near(double actual, double expected, double tolerance, const char *expr,
                 const char *file, int line) {
  if (std::isfinite(actual) && std::abs(actual - expected) <= tolerance) return;
  char details[512];
  std::snprintf(details, sizeof details, "%s = %.12g, expected %.12g +/- %.3g",
                expr, actual, expected, tolerance);
  require(false, details, file, line);
}

#define NEAR(actual, expected, tolerance) \
  ::test::near((actual), (expected), (tolerance), #actual, __FILE__, __LINE__)

inline ebl_settings defaults() {
  ebl_settings s;
  ebl_settings_default(&s);
  return s;
}

using AudioHandle = std::unique_ptr<ebl_audio, decltype(&ebl_audio_free)>;
inline AudioHandle handle(const ebl::Audio &a) {
  AudioHandle h(ebl_audio_create(a.l.data(), a.r.data(), a.frames(), a.sampleRate), ebl_audio_free);
  CHECK(h);
  return h;
}

void api();
void filters();
void metering();
void rendering();
void ceilings();
void matching();
void wavDecode();
void wavExport();
void flac();
void resampling();
void transport();
void comparison();
void concurrency();

} // namespace test
