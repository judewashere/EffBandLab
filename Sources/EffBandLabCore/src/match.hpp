// Reference matching: derive a gentle EQ, width and loudness change that moves
// a source toward a reference track.
#pragma once

#include "../include/effbandlab.h"
#include "audio.hpp"
#include "progress.hpp"

#include <string>

namespace ebl {

// Fills s.match_* (amount 0..1). `s` otherwise describes the chain the
// correction sits inside.
bool matchReference(const Audio &source, const Audio &reference, ebl_settings &s, double amount,
                    std::string &error, const Progress &progress = {});

} // namespace ebl
