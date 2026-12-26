// One forward, normal-speed edit. Movie durations use a separate clock from
// audio. A millisecond clock can round a full track by almost a millisecond.
export function m4aEditRange(total, sampleRate, movieRate, lead, duration) {
  if (![total, sampleRate, movieRate, lead, duration].every(Number.isSafeInteger) ||
      total <= 0 || sampleRate <= 0 || movieRate <= 0 || lead < 0 ||
      lead >= total || duration <= 0 || !Number.isSafeInteger(duration * sampleRate)) return null;
  const remaining = total - lead;
  const scaled = duration * sampleRate / movieRate;
  const roundedEnd = movieRate < sampleRate && Math.abs(remaining - scaled) < sampleRate / movieRate;
  const frames = roundedEnd ? remaining : Math.min(remaining, Math.round(scaled));
  if (!frames || scaled - remaining > Math.max(1, sampleRate / movieRate)) return null;
  return {lead, frames};
}
