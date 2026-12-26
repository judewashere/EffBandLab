#include "player.hpp"

#include "engine.hpp"
#include "layers.hpp"

#include <chrono>
#include <thread>

namespace ebl {

// Publication owns prepared storage on the control thread. During a knob
// move, only the immutable controls change. The audio thread applies the
// latest generation at a block boundary without disturbing delay history.
struct Player::LiveSlot {
  struct Edit {
    double rows[EBL_LIVE_MAX_STAGES * EBL_FX_STRIDE]{};
    ebl_settings settings{};
    bool master = false;
    int count = 0;
    double gain = 0;
    uint64_t generation = 0;
    std::unique_ptr<LayerPlan> layers;
  };
  Live dsp;
  std::unique_ptr<LayerBus> bus;
  std::vector<float> delayL, delayR;
  int cursor = 0;
  bool pass = false;
  uint64_t id = 0, applied = 0;
  std::unique_ptr<Edit> owner;
  std::atomic<const Edit *> edit{nullptr};

  int64_t position = -1;
  int ahead = 0, seekBudget = 0;
  bool looping = false, consumed = false;
  float l[EBL_LIVE_MAX_FRAMES], r[EBL_LIVE_MAX_FRAMES];
  float mixL[EBL_LIVE_MAX_FRAMES], mixR[EBL_LIVE_MAX_FRAMES];

  int latency() const { return dsp.latency() + (bus ? bus->latency() : 0); }

  void feed(const Audio &a, int64_t start, int n, bool loop) {
    const int64_t total = a.frames();
    int skip = 0;
    if (bus) {
      skip = bus->process(l, r, n, loop);
      if (skip == n) return;
      start += skip - bus->latency();
      // Hold the pre-master mix for exactly the master's latency. Mix
      // and Master remain sample-aligned throughout an A/B transition.
      for (int i = skip; i < n; ++i) {
        if (dsp.latency()) {
          mixL[i] = delayL[cursor];
          mixR[i] = delayR[cursor];
          delayL[cursor] = l[i];
          delayR[cursor] = r[i];
          if (++cursor == dsp.latency()) cursor = 0;
        } else {
          mixL[i] = l[i];
          mixR[i] = r[i];
        }
      }
      if (pass) return;
    } else {
      int64_t at = loop ? start % total : start;
      for (int i = 0; i < n; ++i, ++at) {
        if (loop && at == total) at = 0;
        l[i] = at < total ? a.l[at] : 0;
        r[i] = at < total ? a.r[at] : 0;
      }
    }
    // An internal sum can exceed the raw decoder's +/-64 safety bound.
    // Allow that headroom to reach a subsequent master trim.
    dsp.process(l + skip, r + skip, n - skip, loop ? int(kMaxFrames) : int(total - start),
                bus ? 1.e8f : 64.f);
  }

  // Read ahead without moving the audible playhead. Transport changes
  // prime on the control thread, with bounded extra work on render().
  void prime(const Audio &a, int64_t pos, bool loop, int budget, bool force = false) {
    if (force || position != pos || looping != loop) {
      if (position >= 0) dsp.reset();
      if (bus) bus->reset(pos);
      cursor = ahead = 0;
      position = pos;
      looping = loop;
      consumed = false;
    }
    while (budget && ahead < latency()) {
      const int n = std::min(budget, std::min(EBL_LIVE_MAX_FRAMES, latency() - ahead));
      feed(a, pos + ahead, n, loop);
      ahead += n;
      budget -= n;
    }
  }
  bool applyEdit() {
    if (const Edit *p = edit.load(); p && p->generation != applied) {
      dsp.update(p->rows, p->count, p->master ? &p->settings : nullptr, p->gain);
      if (bus) bus->update(*p->layers);
      applied = p->generation;
      return true;
    }
    return false;
  }
  bool readyAt(const Audio &a, int64_t pos, bool loop, int frames) {
    applyEdit();
    prime(a, pos, loop, std::max(256, frames));
    return ahead == latency();
  }
  bool block(const Audio &a, int64_t pos, bool loop, int frames) {
    const bool ready = readyAt(a, pos, loop, frames);
    feed(a, pos + ahead, frames, loop);
    consumed = true;
    position = loop ? (pos + frames) % a.frames() : pos + frames;
    return ready;
  }
};

void Player::publishLive(std::shared_ptr<LiveSlot> next) {
  oldLive_.store(playing() ? liveOwner_.get() : nullptr);
  live_.store(next.get());
  waitForAudioThread();
  oldOwner_ = oldLive_.load() ? std::move(liveOwner_) : nullptr;
  liveOwner_ = std::move(next);
}

bool Player::setLive(const double *rows, int count, const ebl_settings *master, double gain,
                     const LayerPlan *layers) {
  std::lock_guard<std::mutex> lock(control_);
  if (!source_ || !Live::validGain(gain)) return false;
  const Audio &a = *source_->data;
  if (layers && (count > EBL_FX_MAX_STAGES || !layers->fits(a.sampleRate, a.frames()))) return false;
  if (liveOwner_ && bool(liveOwner_->bus) == bool(layers) &&
      (!layers || (playing() && liveOwner_->bus->compatible(*layers))) &&
      liveOwner_->dsp.compatible(rows, count, master, gain)) {
    auto edit = std::make_unique<LiveSlot::Edit>();
    if (master) { edit->settings = *master; edit->master = true; }
    edit->count = count;
    edit->gain = gain;
    if (layers) edit->layers = std::make_unique<LayerPlan>(*layers);
    edit->generation = ++nextId_;
    for (int i = 0; i < count * EBL_FX_STRIDE; ++i) edit->rows[i] = rows[i];
    liveOwner_->edit.store(edit.get());
    waitForAudioThread();
    liveOwner_->owner = std::move(edit);
    return true;
  }
  bool compact = false;
  if (layers) {
    auto fits = [&](bool small) {
      return LayerBus::fitsBudget(*layers, a.sampleRate, rows, count, Live::mastering(master), small);
    };
    compact = !fits(false);
    if (compact && !fits(true)) return false;
  } else if (Live::estimate(a.sampleRate, rows, count, Live::mastering(master)) < 0) return false;
  // Bound resident storage to the active and upcoming graphs.
  if (oldOwner_) {
    oldLive_.store(nullptr);
    waitForAudioThread();
    oldOwner_.reset();
  }
  auto next = std::make_shared<LiveSlot>();
  if (!next->dsp.prepare(a.sampleRate, rows, count, master, gain, compact)) return false;
  int cost = 1 + count + (Live::mastering(master) ? 16 : 0);
  if (layers) {
    next->bus = std::make_unique<LayerBus>();
    if (!next->bus->prepare(*layers, a.sampleRate, a.frames(), compact)) return false;
    next->delayL.resize(next->dsp.latency());
    next->delayR.resize(next->dsp.latency());
    next->pass = !count && !Live::mastering(master);
    for (int i = 0; i < layers->count; ++i) cost += 1 + layers->clips[i].count;
  }
  // Bound control-side seek work both in frames and across dense racks.
  next->seekBudget = std::min(16384, 262144 / cost);
  next->id = ++nextId_;
  const int64_t pending = seekTo_.load();
  const int64_t pos = pending >= 0 ? pending : position_.load();
  next->prime(a, pos < a.frames() ? pos : 0, loop_.load(), next->latency());
  publishLive(std::move(next));
  return true;
}

void Player::clearLive() {
  std::lock_guard<std::mutex> lock(control_);
  if (liveOwner_) publishLive(nullptr);
}

int Player::liveLatency() const {
  std::lock_guard<std::mutex> lock(control_);
  return liveOwner_ ? liveOwner_->latency() : 0;
}

void LiveMeter::prepare(double sampleRate) {
  kl_.prepare(sampleRate);
  kr_.prepare(sampleRate);
  hopFrames_ = sampleRate / 10;
  fixedHop_ = std::round(hopFrames_) == hopFrames_;
  clear();
}

void LiveMeter::clear() {
  kl_.shelf.reset();
  kl_.highpass.reset();
  kr_.shelf.reset();
  kr_.highpass.reset();
  hops_ = 0;
  hop_ = std::max(1, static_cast<int>(std::llround(hopFrames_)));
  for (double &v : ring_) v = 0;
  sum_ = 0;
  count_ = 0;
  at_ = 0;
}

double LiveMeter::lufs(int hops) const {
  if (hops <= 0 || hops > kHops || hops_ < hops) return -120;
  double e = 0;
  for (int i = 1; i <= hops; ++i) e += ring_[(at_ - i + 2 * kHops) % kHops];
  e /= hops;
  return e > 0 ? std::max(-120.0, -0.691 + 10 * std::log10(e)) : -120;
}

std::shared_ptr<Player::Source> Player::source() const {
  std::lock_guard<std::mutex> lock(control_);
  return source_;
}

void Player::waitForAudioThread() const {
  const uint64_t seen = epoch_.load();
  if ((seen & 1) == 0) return; // not inside render()
  while (epoch_.load() == seen) std::this_thread::sleep_for(std::chrono::microseconds(100));
}

void Player::setSource(std::shared_ptr<const Audio> data) {
  if (!data || data->frames() == 0) return;
  auto next = std::make_shared<Source>(std::move(data));
  std::shared_ptr<Source> old;
  std::vector<std::shared_ptr<Take>> oldTakes;
  {
    std::lock_guard<std::mutex> lock(control_);
    ++latest_; // cancel renders of the old file
    transport_.store((transport_.load() + 2) & ~uint64_t(1));
    audio_.store(nullptr);
    current_.store(nullptr);
    previous_.store(nullptr);
    live_.store(nullptr);
    oldLive_.store(nullptr);
    waitForAudioThread();
    liveOwner_.reset();
    oldOwner_.reset();
    // From here render() sees no source and touches none of its own state.
    old = std::move(source_);
    oldTakes.swap(takes_);
    source_ = next;
    position_.store(0);
    seekTo_.store(-1);
    meter_.prepare(next->data->sampleRate);
    playingId_ = fadeId_ = 0;
    fadeLength_ = std::max(1, static_cast<int>(next->data->sampleRate * 0.01));
    settleLength_ = std::max(1, fadeLength_ / 10);
    settleLeft_ = fadeLeft_ = 0;
    lastL_ = lastR_ = 0;
    releasePos_ = -1;
    peakHoldL_ = peakHoldR_ = 0;
    peakL_.store(0);
    peakR_.store(0);
    momentary_.store(-120);
    short_.store(-120);
    peakDecay_ = static_cast<float>(dbToLin(-24 / next->data->sampleRate));
    wet_ = original_.load() ? 0.f : 1.f;
    match_ = levelMatch_.load() ? 1.f : 0.f;
    liveMatch_.set(1., 0);
    run_ = 0;
    audio_.store(next->data.get());
  }
}

// The same epoch handoff as source replacement grants exclusive access to
// a live slot without copying its histories or allocating another graph.
// Concurrent callbacks see silence and leave the transport untouched.
void Player::primeJumpLocked(int64_t requested, bool running) {
  const Audio &a = *source_->data;
  audio_.store(nullptr);
  waitForAudioThread();
  int64_t pos = requested >= 0 ? requested : seekTo_.load();
  if (pos < 0) pos = position_.load();
  if (pos >= a.frames()) pos = 0;
  auto &slot = *liveOwner_;
  const bool edited = slot.applyEdit();
  const bool loop = loop_.load();
  const bool reset = edited || (requested >= 0 && slot.consumed);
  if (reset || slot.position != pos || slot.looping != loop)
    slot.prime(a, pos, loop, slot.seekBudget, reset);
  seekTo_.store(pos);
  transport_.store(((transport_.load() + 2) & ~uint64_t(1)) | uint64_t(running));
  audio_.store(&a);
}

void Player::setPlaying(bool p) {
  std::lock_guard<std::mutex> lock(control_);
  if (!source_) return;
  if (p && !playing() && liveOwner_ && liveOwner_->latency()) {
    primeJumpLocked(-1, true);
    return;
  }
  if (p && seekTo_.load() < 0 && position_.load() >= source_->data->frames())
    seekTo_.store(0);
  transport_.store(((transport_.load() + 2) & ~uint64_t(1)) | uint64_t(p));
}

void Player::seek(double seconds) {
  if (!std::isfinite(seconds)) return;
  std::lock_guard<std::mutex> lock(control_);
  if (!source_) return;
  const Audio &a = *source_->data;
  const double t = std::clamp(seconds, 0.0, a.frames() / a.sampleRate);
  const int64_t f = std::min<int64_t>(std::llround(t * a.sampleRate), a.frames() - 1);
  if (liveOwner_ && liveOwner_->latency()) {
    primeJumpLocked(f, playing());
    return;
  }
  seekTo_.store(f);
  transport_.fetch_add(2);
}

void Player::publish(const std::shared_ptr<Take> &take) {
  {
    std::lock_guard<std::mutex> lock(control_);
    if (take->request != latest_.load()) return;
    Take *cur = current_.load();
    if (cur == take.get()) return;
    take->id = ++nextId_;
    takes_.push_back(take);
    previous_.store(playing() ? cur : nullptr);
    current_.store(take.get());
  }
  reclaim();
}

void Player::reclaim() {
  std::lock_guard<std::mutex> lock(control_);
  // After this, any later render() call loads the new current_/previous_.
  waitForAudioThread();
  const Take *cur = current_.load(), *prev = previous_.load();
  takes_.erase(std::remove_if(takes_.begin(), takes_.end(),
                              [&](const std::shared_ptr<Take> &t) { return t.get() != cur && t.get() != prev; }),
               takes_.end());
}

int64_t Player::render(float *left, float *right, int frames, int32_t *advanced) {
  if (advanced) *advanced = 0;
  if (!left || !right || frames <= 0) return 0;
  epoch_.fetch_add(1);
  const Audio *a = audio_.load();
  if (!a) {
    std::fill_n(left, frames, 0.f);
    std::fill_n(right, frames, 0.f);
    epoch_.fetch_add(1);
    return 0;
  }
  Take *cur = current_.load(), *prev = previous_.load();
  LiveSlot *live = live_.load(), *retiring = oldLive_.load();
  if (retiring == live) retiring = nullptr;
  const int64_t total = a->frames();
  uint64_t command = transport_.load();
  const bool running = (command & 1) != 0;
  const int64_t jump = seekTo_.exchange(-1);
  int64_t pos = jump >= 0 ? jump : position_.load();
  if (jump >= 0) {
    // A seek discards the previous release tail and loudness history.
    run_ = peakHoldL_ = peakHoldR_ = 0;
    releasePos_ = -1;
    meter_.clear();
    settleLeft_ = fadeLeft_ = 0;
    playingId_ = fadeId_ = 0;
  }
  const int64_t pausedAt = pos;
  if (!running && releasePos_ >= 0) pos = releasePos_;
  const bool loop = loop_.load();
  const int64_t start = loop && pausedAt == total ? 0 : pausedAt;
  const bool canRetire = retiring && (retiring->id == playingId_ ||
                         (fadeLeft_ > 0 && retiring->id == fadeId_));
  if (running && live && pos < total && !canRetire && !live->readyAt(*a, pos, loop, frames)) {
    // An unusually long chain may need more than the transport budget.
    // Keep the first audible frame and never bypass a gain or mute stage.
    std::fill_n(left, frames, 0.f);
    std::fill_n(right, frames, 0.f);
    run_ = peakHoldL_ = peakHoldR_ = 0;
    playingId_ = fadeId_ = 0;
    settleLeft_ = fadeLeft_ = 0;
    meter_.clear();
    peakL_.store(0);
    peakR_.store(0);
    momentary_.store(-120);
    short_.store(-120);
    position_.store(pos);
    epoch_.fetch_add(1);
    return start;
  }
  const float step = 1.f / static_cast<float>(fadeLength_);
  const float wetTarget = original_.load() ? 0.f : 1.f;
  const float matchTarget = levelMatch_.load() ? 1.f : 0.f;
  const int64_t curEnd = cur ? cur->end.load() : 0, prevEnd = prev ? prev->end.load() : 0;
  auto ramp = [step](float v, float target) {
    return v < target ? std::min(target, v + step) : std::max(target, v - step);
  };
  auto gain = [&](const Take *take) { return 1.f + match_ * (take->levelMatch - 1.f); };
  // A second replacement can retire a program before it was ever heard.
  // Bridge from the last actual output over 1 ms without retaining a
  // third graph or substituting raw input for an attenuated predecessor.
  auto settle = [&] {
    fadeLeft_ = 0;
    settleLeft_ = settleLength_;
    fromL_ = lastL_;
    fromR_ = lastR_;
  };

  int blockBegin = 0, blockEnd = 0, audible = 0;
  bool ready = false, previousReady = false;
  for (int i = 0; i < frames; ++i) {
    peakHoldL_ *= peakDecay_;
    peakHoldR_ *= peakDecay_;
    if (pos == total && loop) pos = 0;
    const bool silent = run_ == 0;
    run_ = ramp(run_, running && pos < total ? 1.f : 0.f);
    wet_ = silent ? wetTarget : ramp(wet_, wetTarget);
    match_ = silent ? matchTarget : ramp(match_, matchTarget);
    if (run_ <= 0 || pos >= total) {
      left[i] = right[i] = 0.f;
      settleLeft_ = fadeLeft_ = 0;
      meter_.push(0, 0);
      continue;
    }
    if (i == blockEnd && (live || retiring)) {
      const int n = std::min(EBL_LIVE_MAX_FRAMES, frames - i);
      blockBegin = i;
      blockEnd = i + n;
      ready = live && live->block(*a, pos, loop, n);
      const bool fading = retiring && (retiring->id == playingId_ ||
                           (fadeLeft_ > 0 && retiring->id == fadeId_));
      // A retired program is only a transition source. Never resurrect a
      // previously dismissed preset while catching up after a later seek.
      previousReady = fading && retiring->block(*a, pos, loop, n);
    }
    const int index = i - blockBegin;
    const LiveSlot *selected = ready ? live : (live && previousReady ? retiring : nullptr);
    if (live && !selected) {
      // Neither side of a simultaneous program and transport change is
      // ready. A dry fallback could defeat a user's attenuation here.
      left[i] = right[i] = 0;
      run_ = 0;
      settleLeft_ = fadeLeft_ = 0;
      playingId_ = fadeId_ = 0;
      meter_.push(0, 0);
      ++pos;
      continue;
    }
    Take *take = nullptr;
    if (cur && pos >= cur->begin && pos < curEnd) take = cur;
    else if (prev && pos >= prev->begin && pos < prevEnd) take = prev;
    const uint64_t id = selected ? selected->id : (take ? take->id : 0);
    if (id != playingId_) {
      fadeId_ = playingId_;
      playingId_ = id;
      if (silent) settleLeft_ = fadeLeft_ = 0;
      else if (fadeLeft_ || settleLeft_) settle();
      else fadeLeft_ = fadeLength_;
    }
    float ol = a->l[pos], orr = a->r[pos];
    if (selected && selected->bus) {
      ol = selected->mixL[index];
      orr = selected->mixR[index];
    }
    float wl = ol, wr = orr;
    float matched = take ? gain(take) : 1.f;
    if (selected) {
      // Background loudness measurements can arrive mid-block sequence.
      // Slew their comparison factor independently of the A/B switch.
      liveMatch_.set(take ? take->levelMatch : 1.f, silent ? 0 : fadeLength_);
      matched = 1.f + match_ * (float(liveMatch_.next()) - 1.f);
      wl = selected->l[index] * matched;
      wr = selected->r[index] * matched;
    } else if (take) {
      const float g = matched;
      wl = take->l[pos - take->begin] * g;
      wr = take->r[pos - take->begin] * g;
    }
    if (fadeLeft_ > 0) {
      // The preceding dry timeline can differ from the incoming layer
      // mix. Never substitute the new pre-master signal for that source.
      float oldL = a->l[pos], oldR = a->r[pos];
      float fl = oldL, fr = oldR;
      const Take *f = cur && cur->id == fadeId_ ? cur :
                      prev && prev->id == fadeId_ ? prev : nullptr;
      if (previousReady && retiring && retiring->id == fadeId_) {
        fl = retiring->l[index] * matched;
        fr = retiring->r[index] * matched;
        oldL = retiring->bus ? retiring->mixL[index] : a->l[pos];
        oldR = retiring->bus ? retiring->mixR[index] : a->r[pos];
      } else if (f && pos >= f->begin && pos < (f == cur ? curEnd : prevEnd)) {
        const float g = gain(f);
        fl = f->l[pos - f->begin] * g;
        fr = f->r[pos - f->begin] * g;
      } else if (fadeId_ != 0) {
        // A zero ID is a deliberate transition from the original.
        settle();
      }
      if (fadeLeft_ > 0) {
        const float t = static_cast<float>(fadeLeft_--) / static_cast<float>(fadeLength_);
        ol += (oldL - ol) * t;
        orr += (oldR - orr) * t;
        wl += (fl - wl) * t;
        wr += (fr - wr) * t;
      }
    }
    // Avoid subtract/add roundoff at the endpoints. Steady playback of
    // either side of the A/B switch must be bit-identical to that buffer.
    left[i] = (wet_ == 1 ? wl : ol + (wl - ol) * wet_) * run_;
    right[i] = (wet_ == 1 ? wr : orr + (wr - orr) * wet_) * run_;
    if (settleLeft_ > 0) {
      const float t = float(settleLeft_--) / settleLength_;
      left[i] = t * fromL_ + (1 - t) * left[i];
      right[i] = t * fromR_ + (1 - t) * right[i];
    }
    lastL_ = left[i];
    lastR_ = right[i];
    if (running) ++audible;
    meter_.push(left[i], right[i]);
    peakHoldL_ = std::max(std::fabs(left[i]), peakHoldL_);
    peakHoldR_ = std::max(std::fabs(right[i]), peakHoldR_);
    ++pos;
  }
  if (loop && pos == total) pos = 0;
  // The release can sound for 10 ms without changing the paused position.
  releasePos_ = running ? -1 : pos;
  position_.store(running ? pos : pausedAt);
  if (running && pos == total) {
    run_ = 0;
    transport_.compare_exchange_strong(command, command & ~uint64_t(1));
  }
  peakL_.store(peakHoldL_);
  peakR_.store(peakHoldR_);
  momentary_.store(static_cast<float>(meter_.lufs(4)));
  short_.store(static_cast<float>(meter_.lufs(30)));
  epoch_.fetch_add(1);
  if (advanced) *advanced = audible;
  return start;
}

void Player::meters(ebl_meters &m) const {
  std::lock_guard<std::mutex> lock(control_);
  const int64_t pending = seekTo_.load();
  const int64_t pos = pending >= 0 ? pending : position_.load();
  const Take *cur = current_.load(), *prev = previous_.load();
  m.position_seconds = source_ ? double(pos) / source_->data->sampleRate : 0;
  m.peak_l_db = static_cast<float>(linToDb(peakL_.load()));
  m.peak_r_db = static_cast<float>(linToDb(peakR_.load()));
  m.lufs_momentary = momentary_.load();
  m.lufs_short = short_.load();
  m.playing = playing() ? 1 : 0;
  m.has_master = live_.load() || (cur && cur->covers(pos)) || (prev && prev->covers(pos));
}

bool Player::master(const ebl_settings &raw, uint64_t request, ebl_stats *stats, int buckets,
                    float *mins, float *maxs, const Audio *input, const Audio *comparison) {
  const auto src = source();
  if (!src || request == 0) return false;
  const Audio &dry = *src->data;
  const Audio &in = input ? *input : dry;
  if (in.frames() != dry.frames() || in.r.size() != dry.r.size() ||
      in.sampleRate != dry.sampleRate) return false;
  if (comparison && (comparison->frames() != dry.frames() ||
                     comparison->sampleRate != dry.sampleRate)) return false;
  const ebl_settings s = checked(raw);
  const int64_t n = in.frames();
  auto stale = [&] { return latest_.load() != request; };
  if (stale()) return false;
  const double sr = in.sampleRate;

  auto makeTake = [&](int64_t begin) {
    auto t = std::make_shared<Take>();
    t->begin = begin;
    t->end.store(begin);
    t->request = request;
    std::lock_guard<std::mutex> lock(control_);
    if (const Take *cur = current_.load()) t->levelMatch = cur->levelMatch; // until measured
    return t;
  };

  // Pass 1: from just before the playhead, so the change is heard at once.
  const int64_t playhead = position_.load();
  if (!s.bypass && playing() && playhead > 0 && playhead < n) {
    if (!input) std::call_once(src->gainOnce, [&] { src->peak = samplePeak(dry); });
    if (stale()) return false;
    const double gainDb = resolveInputGainDb(s, input ? samplePeak(in) : src->peak);
    const int64_t begin = std::max<int64_t>(0, playhead - static_cast<int64_t>(sr * 0.05));
    const int64_t from = std::max<int64_t>(0, begin - static_cast<int64_t>(sr));
    const int64_t limit = std::min(n, playhead + static_cast<int64_t>(sr * 20));
    const std::shared_ptr<Take> take = makeTake(begin);
    take->l.resize(limit - begin);
    take->r.resize(limit - begin);
    Engine engine(sr, s, gainDb);
    const int64_t latency = engine.latency();
    float l[2048], r[2048];
    bool published = false;
    for (int64_t at = from; at < limit + latency; at += 2048) {
      if (stale()) return false;
      for (int i = 0; i < 2048; ++i) {
        const int64_t j = at + i;
        l[i] = j < n ? in.l[j] : 0.f;
        r[i] = j < n ? in.r[j] : 0.f;
      }
      engine.process(l, r, 2048);
      int64_t done = take->end.load();
      for (int i = 0; i < 2048; ++i) {
        const int64_t j = at + i - latency;
        if (j >= begin && j < limit) {
          take->l[j - begin] = l[i];
          take->r[j - begin] = r[i];
          done = j + 1;
        }
      }
      take->end.store(done);
      if (!published && done >= std::min(n, position_.load() + static_cast<int64_t>(sr * 0.5))) {
        publish(take);
        published = true;
      }
    }
    if (!published) publish(take);
  }

  // Pass 2: the whole file, identical to what export writes.
  Audio out = ebl::render(in, s, [&](double) { return !stale(); });
  if (stale() || out.frames() != n) return false;
  ebl_stats local{};
  ebl_stats &st = stats ? *stats : local;
  analyze(out, st);
  if (stale()) return false;
  if (!comparison) std::call_once(src->loudnessOnce, [&] {
    src->lufs = measureLoudness(dry).integrated;
  });
  const double originalLufs = comparison ? measureLoudness(*comparison).integrated : src->lufs;
  if (stale()) return false;
  auto full = makeTake(0);
  full->l = std::move(out.l);
  full->r = std::move(out.r);
  full->levelMatch = st.lufs_integrated > -70 && originalLufs > -70
                         ? static_cast<float>(dbToLin(originalLufs - st.lufs_integrated))
                         : 1.f;
  // never let level matching push the comparison into clipping
  full->levelMatch = std::min(full->levelMatch, static_cast<float>(dbToLin(-st.true_peak_db)));
  full->end.store(n);
  if (buckets > 0 && mins && maxs) computePeaks(full->l, full->r, buckets, mins, maxs);
  publish(full);
  return !stale();
}

} // namespace ebl
