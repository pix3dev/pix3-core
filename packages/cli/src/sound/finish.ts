/** From a take to the file the game plays. Pure: the lab's page runs it too, so it plays what the file will be. */

/** Of every take and finished file. */
export const SAMPLE_RATE = 44100;

/** The take that is the game's own sound from before the first pick; always the first in the list. */
export const ORIGINAL_TAKE = 'original';

/** Below this a sample is silence (-50 dB of the sound's own peak). */
const SILENCE = 0.00316;
/** Seconds kept before the attack and after the last audible sample. */
const LEAD = 0.005;
const TAIL = 0.02;
/** A loop's end is blended into its start over this long, seconds. */
const LOOP_SEAM = 0.15;
/** Loudness is judged by the loudest stretch of this long, seconds. */
const LOUDNESS_WINDOW = 0.05;

/**
 * How loud a sound is by how often it plays: dBFS of the peak and of the loudest 50 ms, whichever
 * is reached first — so a dense whoosh does not drown a click of the same peak.
 */
export const SOUND_LEVELS = {
  /** Every tap, every step. */
  quiet: { peak: -14, loudness: -24 },
  normal: { peak: -6, loudness: -16 },
  /** Rare: a win, an explosion. */
  loud: { peak: -1, loudness: -9 },
} as const;
export type SoundLevel = keyof typeof SOUND_LEVELS;

/** The cut of a take, seconds; `gain` in dB on top of the level. */
export interface SoundCut {
  readonly from: number;
  readonly to: number;
  readonly fadeIn: number;
  readonly fadeOut: number;
  readonly gain: number;
}

const peakOf = (samples: Float32Array): number => {
  let peak = 0;
  for (const value of samples) peak = Math.max(peak, Math.abs(value));
  return peak;
};

/** The loudest window's RMS. */
const loudnessOf = (samples: Float32Array, rate: number): number => {
  const size = Math.max(1, Math.min(samples.length, Math.round(LOUDNESS_WINDOW * rate)));
  let sum = 0;
  let loudest = 0;
  for (let i = 0; i < samples.length; i++) {
    sum += samples[i] ** 2;
    if (i >= size) sum -= samples[i - size] ** 2;
    loudest = Math.max(loudest, sum);
  }
  return Math.sqrt(loudest / size);
};

const round = (seconds: number): number => Math.round(seconds * 1000) / 1000;
/** For an end: rounded up it would lie past the take. */
const roundDown = (seconds: number): number => Math.floor(seconds * 1000) / 1000;

/**
 * The cut nobody chose by hand: the silence at both ends off (at the start it is heard as input
 * lag) and a short fade so the end does not click; a loop is kept whole. Null for a silent take.
 */
export const defaultCut = (take: Float32Array, rate: number, loop = false): SoundCut | null => {
  const peak = peakOf(take);
  if (!(peak > 1e-4)) return null;
  const length = take.length / rate;
  if (loop) return { from: 0, to: roundDown(length), fadeIn: 0, fadeOut: 0, gain: 0 };
  const audible = (value: number): boolean => Math.abs(value) > peak * SILENCE;
  const from = round(Math.max(0, take.findIndex(audible) / rate - LEAD));
  const to = roundDown(Math.min(length, (take.findLastIndex(audible) + 1) / rate + TAIL));
  return { from, to, fadeIn: 0, fadeOut: round(Math.min(0.05, (to - from) / 4)), gain: 0 };
};

/** The last stretch blended into the start at equal power: the end then runs into the start. */
const closeLoop = (samples: Float32Array, rate: number): Float32Array => {
  const seam = Math.min(Math.round(LOOP_SEAM * rate), Math.floor(samples.length / 3));
  const length = samples.length - seam;
  const out = samples.slice(0, length);
  for (let i = 0; i < seam; i++) {
    const angle = (((i + 0.5) / seam) * Math.PI) / 2;
    out[i] = samples[i] * Math.sin(angle) + samples[length + i] * Math.cos(angle);
  }
  return out;
};

/** What {@link SOUND_LEVELS} speak of, dBFS: the peak and the loudest 50 ms. */
export const measure = (
  samples: Float32Array,
  rate: number
): { readonly peak: number; readonly loudness: number } => {
  const db = (value: number): number => 20 * Math.log10(Math.max(value, 1e-6));
  return { peak: db(peakOf(samples)), loudness: db(loudnessOf(samples, rate)) };
};

export const finishSound = (
  take: Float32Array,
  rate: number,
  cut: SoundCut,
  options: { readonly level: SoundLevel; readonly loop?: boolean }
): Float32Array => {
  let out = take.slice(Math.round(cut.from * rate), Math.round(cut.to * rate));
  if (options.loop) out = closeLoop(out, rate);
  else {
    const fadeIn = Math.min(Math.round(cut.fadeIn * rate), out.length);
    const fadeOut = Math.min(Math.round(cut.fadeOut * rate), out.length);
    for (let i = 0; i < fadeIn; i++) out[i] *= i / fadeIn;
    for (let i = 0; i < fadeOut; i++) out[out.length - 1 - i] *= i / fadeOut;
  }
  const level = SOUND_LEVELS[options.level];
  const db = (value: number): number => 10 ** (value / 20);
  const peak = Math.max(peakOf(out), 1e-6);
  const loudness = Math.max(loudnessOf(out, rate), 1e-6);
  const scale = Math.min(db(level.peak) / peak, db(level.loudness) / loudness) * db(cut.gain);
  // A gain by hand may ask for more than there is: never past the full scale.
  const safe = Math.min(scale, 1 / peak);
  return out.map(value => value * safe);
};
