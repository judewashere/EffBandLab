// Loudness (ITU-R BS.1770-4 / EBU R 128), true peak, spectrum and stereo measures.
#pragma once

#include "../include/effbandlab.h"
#include "audio.hpp"
#include "dsp.hpp"
#include "progress.hpp"

#include <array>
#include <complex>
#include <vector>

namespace ebl {

// K-weighting for one channel, at any sample rate.
struct KFilter {
  Biquad shelf, highpass;
  void prepare(double sampleRate);
  inline double tick(double x) { return highpass.tick(shelf.tick(x)); }
};

struct Loudness {
  double integrated = -120, momentaryMax = -120, shortMax = -120, range = 0;
};
Loudness measureLoudness(const Audio &a, const Progress &progress = {});
double truePeak(const Audio &a); // linear

// Iterative radix-2 FFT; size must be a power of two.
void fft(std::vector<std::complex<double>> &x);

// Centre frequencies of the 31 third-octave bands, 20 Hz .. 20 kHz.
const std::array<double, EBL_SPECTRUM_BANDS> &bandCentres();

struct SpectrumPair {
  std::array<double, EBL_SPECTRUM_BANDS> mid{}, side{}; // mean power per band
};
SpectrumPair bandPowers(const Audio &a, const Progress &progress = {});

void analyze(const Audio &a, ebl_stats &out);

} // namespace ebl
