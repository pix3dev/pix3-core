import type { CliIo } from '../io.ts';
import { resolveProjectRoot } from '../manifest.ts';
import type { SoundCut } from './finish.ts';

/** What the command lines of `pix3 sound` and `pix3 voice` have in common. */

/** A wrong command line: printed with the usage, exit 2. */
export class UsageError extends Error {}

type Flags = Readonly<Record<string, unknown>>;

export const numberFlag = (
  flags: Flags,
  name: string,
  fallback: number,
  min: number,
  max: number
): number => {
  const value = Number(flags[name] ?? fallback);
  if (Number.isFinite(value) && value >= min && value <= max) return value;
  throw new UsageError(`--${name} takes a number ${min}..${max}`);
};

export const wholeFlag = (
  flags: Flags,
  name: string,
  fallback: number,
  min: number,
  max: number
): number => {
  const value = numberFlag(flags, name, fallback, min, max);
  if (Number.isInteger(value)) return value;
  throw new UsageError(`--${name} takes a whole number ${min}..${max}`);
};

/** The cut of a picked take. */
export const CUT_FLAGS = {
  from: { type: 'string' },
  to: { type: 'string' },
  'fade-in': { type: 'string' },
  'fade-out': { type: 'string' },
  gain: { type: 'string' },
} as const;

/** `auto` where a flag does not say otherwise; `length` of the take, seconds. */
export const cutFromFlags = (flags: Flags, auto: SoundCut, length: number): SoundCut => {
  const cut = {
    from: numberFlag(flags, 'from', auto.from, 0, length),
    to: numberFlag(flags, 'to', auto.to, 0, length),
    fadeIn: numberFlag(flags, 'fade-in', auto.fadeIn, 0, length),
    fadeOut: numberFlag(flags, 'fade-out', auto.fadeOut, 0, length),
    gain: numberFlag(flags, 'gain', auto.gain, -40, 20),
  };
  if (cut.to <= cut.from) throw new UsageError('--to must come after --from');
  return cut;
};

export const print = (io: CliIo, value: unknown): void =>
  io.stdout(`${JSON.stringify(value, null, 2)}\n`);

export const projectRoot = (io: CliIo): string => {
  const project = resolveProjectRoot(io.cwd, undefined);
  if ('error' in project) throw new Error(project.error);
  return project.root;
};
