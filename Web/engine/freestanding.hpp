// Minimal, freestanding runtime for the exact subset used by EffBandLabCore.
// Selected only by build-wasm.sh (-nostdinc++). No WASI, filesystem, package
// manager or background threads. Unsupported additions to the core fail to build.
#pragma once
#include <stdint.h>
#include <stddef.h>

extern "C" {
extern unsigned char __heap_base;
__attribute__((import_module("host"), import_name("outOfMemory"), noreturn))
void outOfMemory();
}

inline void *operator new(size_t, void *p) noexcept { return p; }
namespace wasm_storage {
// Each Worker owns an instance. Allocations are nested by design: profiles,
// input, result or reference, then temporary work buffers. Release contiguous
// free blocks at the top, even when local vectors destruct out of order.
struct alignas(16) Block {
  Block *previous;
  uint32_t end;
  bool released;
};
inline Block *top = nullptr;
inline void *allocate(size_t count, size_t stride) {
  const uint32_t begin = top ? top->end : (uintptr_t(&__heap_base) + 15u) & ~15u;
  const uint64_t end = (begin + sizeof(Block) + uint64_t(count) * stride + 15) & ~uint64_t(15);
  if (end > 0x80000000ULL) outOfMemory();
  const size_t pages = (end + 65535) >> 16;
  const size_t current = __builtin_wasm_memory_size(0);
  if (pages > current && __builtin_wasm_memory_grow(0, pages - current) == size_t(-1)) outOfMemory();
  auto *b = new (reinterpret_cast<void *>(begin)) Block{top, uint32_t(end), false};
  top = b;
  return b + 1;
}
inline void release(void *p) {
  if (!p) return;
  (static_cast<Block *>(p) - 1)->released = true;
  while (top && top->released) top = top->previous;
}
} // namespace wasm_storage

inline void *operator new[](size_t, void *p) noexcept { return p; }

namespace std {
using ::size_t;
template<class T> struct numeric_limits;
template<> struct numeric_limits<float> {
  static constexpr float epsilon() { return __FLT_EPSILON__; }
};
template<class T> struct initializer_list {
  const T *start;
  size_t n;
  const T *begin() const { return start; }
  const T *end() const { return start + n; }
};
template<class T> constexpr T min(T a, T b) { return b < a ? b : a; }
template<class T> constexpr T max(T a, T b) { return a < b ? b : a; }
template<class T> constexpr T clamp(T x, T lo, T hi) { return x < lo ? lo : hi < x ? hi : x; }
template<class T> inline T max(initializer_list<T> values) {
  T result = *values.begin();
  for (T v : values) result = max(result, v);
  return result;
}
template<class T> inline void swap(T &a, T &b) { T t = a; a = b; b = t; }

// In-place heapsort for loudness range percentiles.
inline void sort(double *values, double *end) {
  const size_t n = end - values;
  auto sift = [values](size_t root, size_t size) {
    while (root * 2 + 1 < size) {
      size_t child = root * 2 + 1;
      if (child + 1 < size && values[child] < values[child + 1]) ++child;
      if (values[root] >= values[child]) break;
      swap(values[root], values[child]);
      root = child;
    }
  };
  for (size_t i = n / 2; i > 0; --i) sift(i - 1, n);
  for (size_t i = n; i > 1; --i) { swap(values[0], values[i - 1]); sift(0, i - 1); }
}

template<class T, size_t N> struct array {
  T buffer[N];
  constexpr size_t size() const { return N; }
  T *begin() { return buffer; }
  T *end() { return buffer + N; }
  const T *begin() const { return buffer; }
  const T *end() const { return buffer + N; }
  T &operator[](size_t i) { return buffer[i]; }
  const T &operator[](size_t i) const { return buffer[i]; }
};

template<class T> class vector {
  static_assert(__is_trivially_copyable(T) && __is_trivially_destructible(T) && alignof(T) <= 16);
  T *ptr = nullptr;
  size_t used = 0, capacity = 0;
public:
  vector() = default;
  explicit vector(size_t n, T value = {}) { assign(n, value); }
  vector(const vector &src) { *this = src; }
  vector(vector &&src) noexcept { *this = static_cast<vector &&>(src); }
  ~vector() { wasm_storage::release(ptr); }
  vector &operator=(const vector &src) {
    if (this != &src) {
      reserve(src.used);
      if (src.used) __builtin_memcpy(ptr, src.ptr, src.used * sizeof(T));
      used = src.used;
    }
    return *this;
  }
  vector &operator=(vector &&src) noexcept {
    if (this != &src) {
      wasm_storage::release(ptr);
      ptr = src.ptr; used = src.used; capacity = src.capacity;
      src.ptr = nullptr; src.used = src.capacity = 0;
    }
    return *this;
  }
  void reserve(size_t n) {
    if (n <= capacity) return;
    T *dst = new (wasm_storage::allocate(n, sizeof(T))) T[n];
    if (used) __builtin_memcpy(dst, ptr, used * sizeof(T));
    wasm_storage::release(ptr);
    ptr = dst; capacity = n;
  }
  void push_back(T value) {
    if (used == capacity) reserve(capacity ? capacity * 2 : 4);
    ptr[used++] = value;
  }
  // The shared resampler only appends ranges from a distinct input vector.
  void insert(T *at, const T *first, const T *last) {
    if (at != end() || last < first) __builtin_trap();
    const size_t n = last - first;
    reserve(used + n);
    if (n) __builtin_memcpy(ptr + used, first, n * sizeof(T));
    used += n;
  }
  void assign(size_t n, T value) {
    reserve(n); used = n;
    for (size_t i = 0; i < n; ++i) ptr[i] = value;
  }
  size_t size() const { return used; }
  T *data() { return ptr; }
  const T *data() const { return ptr; }
  T *begin() { return ptr; }
  T *end() { return ptr + used; }
  const T *begin() const { return ptr; }
  const T *end() const { return ptr + used; }
  T &operator[](size_t i) { return ptr[i]; }
  const T &operator[](size_t i) const { return ptr[i]; }
};

// Matching errors are immutable literals. The render callback is noncapturing.
using string = const char *;
template<class F> using function = F *;

inline double fabs(double x) { return __builtin_fabs(x); }
inline float fabs(float x) { return __builtin_fabsf(x); }
inline double sqrt(double x) { return __builtin_sqrt(x); }
inline double floor(double x) { return __builtin_floor(x); }
inline double ceil(double x) { return __builtin_ceil(x); }
inline bool isfinite(double x) { return __builtin_isfinite(x); }
inline long lround(double x) { return long(x < 0 ? ceil(x - 0.5) : floor(x + 0.5)); }
inline long long llround(double x) { return static_cast<long long>(x < 0 ? ceil(x - 0.5) : floor(x + 0.5)); }

#define MATH(name) __attribute__((import_module("math"), import_name(#name))) double name
MATH(cos)(double);
MATH(sin)(double);
MATH(tan)(double);
MATH(tanh)(double);
MATH(exp)(double);
MATH(pow)(double, double);
MATH(log)(double);
MATH(log10)(double);
#undef MATH

template<class T> struct complex {
  T re, im;
  complex(T r = 0, T i = 0) : re(r), im(i) {}
  complex operator+(complex b) const { return {re + b.re, im + b.im}; }
  complex operator-(complex b) const { return {re - b.re, im - b.im}; }
  complex operator*(complex b) const { return {re * b.re - im * b.im, re * b.im + im * b.re}; }
  complex &operator*=(complex b) { return *this = *this * b; }
};
inline complex<double> polar(double r, double t) { return {r * cos(t), r * sin(t)}; }
inline double norm(complex<double> x) { return x.re * x.re + x.im * x.im; }
} // namespace std
