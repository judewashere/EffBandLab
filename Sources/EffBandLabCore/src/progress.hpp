// A callback scoped to a subrange of a larger operation. The freestanding
// WebAssembly build uses a function pointer for the same callback type.
#pragma once
#include <functional>

namespace ebl {

class Progress {
public:
  Progress() = default;
  template <class F> Progress(F callback) : callback_(callback) {}
  explicit operator bool() const { return bool(callback_); }
  bool operator()(double value) const {
    if (cancelled_) return false;
    if (callback_) cancelled_ = !callback_(begin_ + (end_ - begin_) * value);
    return !cancelled_;
  }
  bool cancelled() const { return cancelled_; }
  Progress range(double begin, double end) const {
    Progress part = *this;
    part.begin_ = begin_ + (end_ - begin_) * begin;
    part.end_ = begin_ + (end_ - begin_) * end;
    return part;
  }

private:
  std::function<bool(double)> callback_{};
  double begin_ = 0, end_ = 1;
  mutable bool cancelled_ = false;
};

} // namespace ebl
