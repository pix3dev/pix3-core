/** Below this a sample is silence (-50 dB of the sound's own peak). */
const SILENCE = 0.00316;
const PEAK = 0.891; // -1 dBFS
/** Seconds: kept before the attack, kept after the last audible sample, faded at the end. */
const LEAD = 0.005;
const TAIL = 0.02;
const FADE = 0.05;

/**
 * A take as the game plays it: the silence at both ends gone (at the start it is heard as
 * input lag), a short fade so the cut does not click, the peak at -1 dBFS. Null for a silent take.
 */
export const polish = (take: Float32Array, rate: number): Float32Array | null => {
  let peak = 0;
  for (const value of take) peak = Math.max(peak, Math.abs(value));
  if (!(peak > 1e-4)) return null;
  const audible = (value: number): boolean => Math.abs(value) > peak * SILENCE;
  const from = Math.max(0, take.findIndex(audible) - Math.round(LEAD * rate));
  const to = Math.min(take.length, take.findLastIndex(audible) + 1 + Math.round(TAIL * rate));
  const out = take.slice(from, to).map(value => (value / peak) * PEAK);
  const fade = Math.min(Math.round(FADE * rate), Math.floor(out.length / 4));
  for (let i = 0; i < fade; i++) out[out.length - 1 - i] *= i / fade;
  return out;
};
