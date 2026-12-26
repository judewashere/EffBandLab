#include "player.hpp"

#include "engine.hpp"

#include <chrono>
#include <thread>

namespace ebl {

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
    waitForAudioThread();
    // From here render() sees no source and touches none of its own state.
    old = std::move(source_);
    oldTakes.swap(takes_);
    source_ = next;
    position_.store(0);
    seekTo_.store(-1);
    meter_.prepare(next->data->sampleRate);
    playingId_ = fadeId_ = 0;
    fadeLength_ = std::max(1, static_cast<int>(next->data->sampleRate * 0.01));
    fadeLeft_ = 0;
    releasePos_ = -1;
    peakHoldL_ = peakHoldR_ = 0;
    peakL_.store(0);
    peakR_.store(0);
    momentary_.store(-120);
    short_.store(-120);
    peakDecay_ = static_cast<float>(dbToLin(-24 / next->data->sampleRate));
    wet_ = original_.load() ? 0.f : 1.f;
    match_ = levelMatch_.load() ? 1.f : 0.f;
    run_ = 0;
    audio_.store(next->data.get());
  }
}

void Player::setPlaying(bool p) {
  std::lock_guard<std::mutex> lock(control_);
  if (!source_) return;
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

void Player::render(float *left, float *right, int frames) {
  if (!left || !right || frames <= 0) return;
  epoch_.fetch_add(1);
  const Audio *a = audio_.load();
  if (!a) {
    std::fill_n(left, frames, 0.f);
    std::fill_n(right, frames, 0.f);
    epoch_.fetch_add(1);
    return;
  }
  Take *cur = current_.load(), *prev = previous_.load();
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
    fadeLeft_ = 0;
    playingId_ = fadeId_ = 0;
  }
  const int64_t pausedAt = pos;
  if (!running && releasePos_ >= 0) pos = releasePos_;
  const bool loop = loop_.load();
  const float step = 1.f / static_cast<float>(fadeLength_);
  const float wetTarget = original_.load() ? 0.f : 1.f;
  const float matchTarget = levelMatch_.load() ? 1.f : 0.f;
  const int64_t curEnd = cur ? cur->end.load() : 0, prevEnd = prev ? prev->end.load() : 0;
  auto ramp = [step](float v, float target) {
    return v < target ? std::min(target, v + step) : std::max(target, v - step);
  };
  auto gain = [&](const Take *take) { return 1.f + match_ * (take->levelMatch - 1.f); };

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
      meter_.push(0, 0);
      continue;
    }
    Take *take = nullptr;
    if (cur && pos >= cur->begin && pos < curEnd) take = cur;
    else if (prev && pos >= prev->begin && pos < prevEnd) take = prev;
    const uint64_t id = take ? take->id : 0;
    if (id != playingId_) {
      fadeId_ = playingId_;
      playingId_ = id;
      fadeLeft_ = silent ? 0 : fadeLength_;
    }
    const float ol = a->l[pos], orr = a->r[pos];
    float wl = ol, wr = orr;
    if (take) {
      const float g = gain(take);
      wl = take->l[pos - take->begin] * g;
      wr = take->r[pos - take->begin] * g;
    }
    if (fadeLeft_ > 0) {
      float fl = ol, fr = orr;
      const Take *f = cur && cur->id == fadeId_ ? cur :
                      prev && prev->id == fadeId_ ? prev : nullptr;
      if (f && pos >= f->begin && pos < (f == cur ? curEnd : prevEnd)) {
        const float g = gain(f);
        fl = f->l[pos - f->begin] * g;
        fr = f->r[pos - f->begin] * g;
      }
      const float t = static_cast<float>(fadeLeft_) / static_cast<float>(fadeLength_);
      wl += (fl - wl) * t;
      wr += (fr - wr) * t;
      --fadeLeft_;
    }
    // Avoid subtract/add roundoff at the endpoints. Steady playback of
    // either side of the A/B switch must be bit-identical to that buffer.
    left[i] = (wet_ == 1 ? wl : ol + (wl - ol) * wet_) * run_;
    right[i] = (wet_ == 1 ? wr : orr + (wr - orr) * wet_) * run_;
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
  m.has_master = (cur && cur->covers(pos)) || (prev && prev->covers(pos));
}

bool Player::master(const ebl_settings &raw, uint64_t request, ebl_stats *stats, int buckets,
                    float *mins, float *maxs, const Audio *input) {
  const auto src = source();
  if (!src || request == 0) return false;
  const Audio &dry = *src->data;
  const Audio &in = input ? *input : dry;
  if (in.frames() != dry.frames() || in.r.size() != dry.r.size() ||
      in.sampleRate != dry.sampleRate) return false;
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
  std::call_once(src->loudnessOnce, [&] { src->lufs = measureLoudness(dry).integrated; });
  const double originalLufs = src->lufs;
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
