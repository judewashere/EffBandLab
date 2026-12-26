// Preview playback with instant original/mastered comparison.
//
// A background thread renders offline takes. An optional live processor
// can override that feed. render() never allocates, locks or blocks.
#pragma once

#include "../include/effbandlab.h"
#include "analysis.hpp"
#include "audio.hpp"

#include <atomic>
#include <memory>
#include <mutex>
#include <vector>

namespace ebl {

struct LayerPlan;

// Mastered audio for [begin, end). `end` only grows while a take is rendering,
// and samples below it are never written again.
struct Take {
  std::vector<float> l, r; // indexed relative to begin, including partial previews
  int64_t begin = 0;
  std::atomic<int64_t> end{0};
  float levelMatch = 1.f; // gain that brings the take to the original's loudness
  uint64_t request = 0, id = 0;
  bool covers(int64_t frame) const { return frame >= begin && frame < end.load(); }
};

// Momentary and short-term loudness of what is playing. Fixed storage.
class LiveMeter {
public:
  void prepare(double sampleRate);
  inline void push(double l, double r) {
    const double a = kl_.tick(l), b = kr_.tick(r);
    sum_ += a * a + b * b;
    if (++count_ >= hop_) {
      ring_[at_] = sum_ / count_;
      at_ = (at_ + 1) % kHops;
      ++hops_;
      if (!fixedHop_) hop_ = static_cast<int>(std::llround((hops_ + 1) * hopFrames_) -
                                             std::llround(hops_ * hopFrames_));
      sum_ = 0;
      count_ = 0;
    }
  }
  double lufs(int hops) const;
  void clear();

private:
  static constexpr int kHops = 30;
  KFilter kl_, kr_;
  double sum_ = 0, ring_[kHops] = {}, hopFrames_ = 4410;
  int64_t hops_ = 0;
  bool fixedHop_ = true;
  int count_ = 0, hop_ = 4410, at_ = 0;
};

class Player {
public:
  // Control thread. C handles can share the immutable sample buffers.
  void setSource(std::shared_ptr<const Audio> data);
  void setSource(const Audio &a) { setSource(std::make_shared<const Audio>(a)); }

  int64_t render(float *left, float *right, int frames, int32_t *advanced = nullptr); // audio thread

  void setPlaying(bool p);
  void seek(double seconds);
  void setOriginal(bool o) { original_.store(o); }
  void setLoop(bool l) { loop_.store(l); }
  void setLevelMatch(bool m) { levelMatch_.store(m); }
  void meters(ebl_meters &out) const;
  bool setLive(const double *stages, int count, const ebl_settings *master, double gain,
               const LayerPlan *layers = nullptr);
  void clearLive();
  int liveLatency() const;

  uint64_t request() { return ++latest_; }
  bool master(const ebl_settings &s, uint64_t request, ebl_stats *stats, int buckets, float *mins,
              float *maxs, const Audio *input = nullptr, const Audio *comparison = nullptr);

private:
  struct Source {
    explicit Source(std::shared_ptr<const Audio> a) : data(std::move(a)) {}
    std::shared_ptr<const Audio> data;
    std::once_flag gainOnce, loudnessOnce;
    double peak = 0, lufs = -120;
  };
  std::shared_ptr<Source> source() const;
  bool playing() const { return (transport_.load() & 1) != 0; }
  void publish(const std::shared_ptr<Take> &take);
  void reclaim(); // drops takes the audio thread can no longer reach
  void waitForAudioThread() const;

  mutable std::mutex control_; // never taken by the audio thread
  std::shared_ptr<Source> source_;
  // Render jobs hold their own reference, so a superseded job can finish
  // writing after its take has been dropped here.
  std::vector<std::shared_ptr<Take>> takes_;
  uint64_t nextId_ = 0;
  struct LiveSlot;
  std::shared_ptr<LiveSlot> liveOwner_, oldOwner_;
  std::atomic<LiveSlot *> live_{nullptr}, oldLive_{nullptr};
  void publishLive(std::shared_ptr<LiveSlot> next);
  void primeJumpLocked(int64_t requested, bool running);

  // shared with the audio thread
  std::atomic<const Audio *> audio_{nullptr};
  // Render() takes atomic snapshots of the active and previous offline and
  // live feeds. Control-side reclamation waits for the current render epoch.
  std::atomic<Take *> current_{nullptr}, previous_{nullptr};
  std::atomic<uint64_t> epoch_{0}; // odd while render() is running
  std::atomic<uint64_t> latest_{0};
  // Bit 0 is playing. A seek or play command increments the generation so
  // an old callback at EOF cannot cancel a newer command.
  std::atomic<uint64_t> transport_{0};
  std::atomic<bool> original_{false}, loop_{false}, levelMatch_{false};
  std::atomic<int64_t> position_{0}, seekTo_{-1};
  std::atomic<float> peakL_{0}, peakR_{0}, momentary_{-120}, short_{-120};

  // audio thread only
  LiveMeter meter_;
  LiveRamp liveMatch_;
  // Keep IDs across callbacks, never pointers into reclaimed takes.
  uint64_t playingId_ = 0, fadeId_ = 0;
  int fadeLeft_ = 0, fadeLength_ = 441;
  // If multiple program changes overtake a callback, the audible
  // predecessor may already have been reclaimed. Keep only its last frame.
  int settleLeft_ = 0, settleLength_ = 44;
  float lastL_ = 0, lastR_ = 0, fromL_ = 0, fromR_ = 0;
  int64_t releasePos_ = -1;
  float wet_ = 1.f, match_ = 0, run_ = 0, peakHoldL_ = 0, peakHoldR_ = 0, peakDecay_ = 1;
};

} // namespace ebl
