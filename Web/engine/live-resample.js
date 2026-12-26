// Host-prepared polyphase FIR for the live sample-rate converter. The
// function is self-contained so it can also serve direct mixer callers.
// Its coefficient math mirrors the 2,048-point-per-frame lookup used by
// EffBandLabCore audio.cpp, including rounding the support UP in input frames.
export function liveResampler(inputRate, rate, unitFilter) {
  const unit = inputRate === undefined && rate === undefined;
  if (!unit && ![inputRate, rate].every(v => Number.isFinite(v) && v >= 8000 && v <= 384000))
    throw new RangeError('Invalid live sample rate.');
  const scale = unit ? 1 : Math.min(1, rate / inputRate);
  const half = Math.ceil(64 / scale), width = 2 * half;
  const resolution = 2048, cutoff = .97 * scale;
  function i0(x) {
    let term = 1, sum = 1;
    for (let k = 1; k < 64; ++k) {
      const a = x / (2 * k);
      term *= a * a;
      sum += term;
      if (term < sum * 1e-17) break;
    }
    return sum;
  }
  const normalization = i0(10);
  function coefficient(index) {
    const t = index / resolution;
    if (t >= half) return 0;
    const x = t / half, a = Math.PI * (cutoff * t);
    const sinc = a ? Math.sin(a) / a : 1;
    return cutoff * sinc * i0(10 * Math.sqrt(1 - x * x)) / normalization;
  }
  // liveFilter() exposes the reusable unit-scale kernel for callers that
  // configure the mixer directly. The worklet receives ready-to-use banks.
  if (unit) return Float64Array.from({length: half * resolution + 2}, (_, i) => coefficient(i));

  // An exact rate pair repeats every outputRate / gcd frames. This avoids
  // interpolating filters in the audio callback for all common media rates.
  let period = Infinity;
  if (Number.isInteger(inputRate) && Number.isInteger(rate)) {
    let a = inputRate, b = rate;
    while (b) [a, b] = [b, a % b];
    period = rate / a;
  }
  // Unusual coprime and fractional rates use adjacent rows. Bound the bank
  // to ~2 MiB even for 384 kHz input, scaling the grid with the cutoff.
  const phases = Math.min(period, Math.floor(262144 / width));
  const weights = new Float64Array(width * (phases + 1));
  const reuse = scale === 1 && unitFilter?.length === half * resolution + 2;
  for (let p = 0; p <= phases / 2; ++p) {
    const fraction = p / phases;
    const row = p * width;
    for (let k = 0; k < width; ++k) {
      const distance = Math.abs(k - half + 1 - fraction) * resolution;
      const i = Math.floor(distance), f = distance - i;
      const a = reuse ? unitFilter[i] : coefficient(i);
      const b = !f ? a : reuse ? unitFilter[i + 1] : coefficient(i + 1);
      const h = a + (b - a) * f;
      weights[row + k] = h;
      // Phase p and its complement are time reversals of each other.
      weights[weights.length - 1 - row - k] = h;
    }
  }
  return {inputRate, rate, half, phases, interpolate: phases !== period, weights};
}
