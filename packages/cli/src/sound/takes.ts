import { existsSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';

import { readTextOrNull, sha256Hex, writeAtomic } from '../fs-util.ts';
import { encodeWav16 } from '../sfx/synth.ts';
import type { SoundModel } from './catalog.ts';
import { ORIGINAL_TAKE, SAMPLE_RATE } from './finish.ts';
import type { SoundGenerator } from './generator.ts';
import { decodeWav } from './wav.ts';

/**
 * Takes: raw sounds to choose from, in `.pix3/sounds/takes/` (not in git) — in a folder of its own
 * for a sound of the project's list. Beside each a `.json` with what made it, written after the
 * sound: with it, the take is whole.
 */

/** What made a take: the model's input, or where an imported file came from. */
export type TakeOrigin =
  | {
      readonly model: string;
      readonly prompt: string;
      readonly seconds: number;
      readonly seed: number;
    }
  | {
      readonly source: string;
      /** Of a recorded line: the words, and how they were to be said. */
      readonly text?: string;
      readonly manner?: string;
    };

export interface TakeRequest {
  readonly path: string;
  readonly prompt: string;
  readonly seconds: number;
  readonly seed: number;
  readonly reused: boolean;
}

export interface Take {
  /** File name without `.wav`. */
  readonly name: string;
  readonly path: string;
  readonly origin: TakeOrigin;
}

export const takesDir = (root: string, soundId?: string): string =>
  join(root, '.pix3', 'sounds', 'takes', ...(soundId === undefined ? [] : [soundId]));

/** Few: takes of one prompt are much alike, other words change more than another seed. */
export const DEFAULT_TAKES = 2;

/** The same prompt, length and model give the same name: a take is found again without an index. */
export const takeStem = (model: SoundModel, prompt: string, seconds: number): string => {
  const words = prompt
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .slice(0, 40)
    .replace(/^-|-$/g, '');
  const id = sha256Hex(JSON.stringify([model.id, prompt, seconds])).slice(0, 8);
  return words ? `${words}-${id}` : id;
};

export const requestTakes = (
  model: SoundModel,
  dir: string,
  sound: { readonly prompt: string; readonly seconds: number },
  seeds: { readonly first: number; readonly count: number }
): TakeRequest[] =>
  Array.from({ length: seeds.count }, (_, i) => {
    const { prompt, seconds } = sound;
    const seed = seeds.first + i;
    const path = join(dir, `${takeStem(model, prompt, seconds)}-${seed}.wav`);
    return { path, prompt, seconds, seed, reused: existsSync(path) && existsSync(`${path}.json`) };
  });

export const writeTake = (path: string, samples: Float32Array, origin: TakeOrigin): void => {
  writeAtomic(path, encodeWav16(samples, SAMPLE_RATE));
  writeAtomic(`${path}.json`, `${JSON.stringify(origin, null, 2)}\n`);
};

export const readTake = (path: string): Float32Array => decodeWav(readFileSync(path)).samples;

/** Every origin in the folder, the original and then oldest first; a deleted take leaves its own behind. */
const origins = (dir: string): { readonly path: string; readonly origin: TakeOrigin }[] => {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter(file => file.endsWith('.wav.json'))
    .map(file => {
      const isOriginal = file === `${ORIGINAL_TAKE}.wav.json`;
      return { file, madeAt: isOriginal ? 0 : statSync(join(dir, file)).mtimeMs };
    })
    .sort((a, b) => a.madeAt - b.madeAt || a.file.localeCompare(b.file, 'en', { numeric: true }))
    .flatMap(({ file }) => {
      const text = readTextOrNull(join(dir, file));
      const path = join(dir, file.slice(0, -'.json'.length));
      return text === null ? [] : [{ path, origin: JSON.parse(text) as TakeOrigin }];
    });
};

/** A sound's takes in the order they were made. */
export const listTakes = (root: string, soundId: string): Take[] =>
  origins(takesDir(root, soundId))
    .filter(({ path }) => existsSync(path))
    .map(({ path, origin }) => ({ name: basename(path, '.wav'), path, origin }));

/**
 * `<number>-<digest of the sound>`, for takes that have no prompt to be named by. Takes stay on the
 * machine that made them and picks do not: the digest tells another machine's take 1 from this one.
 * The number of a deleted take is not used again.
 */
export const nextTakeName = (root: string, id: string, samples: Float32Array): string => {
  const numbers = origins(takesDir(root, id)).map(({ path }) => parseInt(basename(path), 10));
  const digest = sha256Hex(encodeWav16(samples, SAMPLE_RATE)).slice(0, 6);
  return `${Math.max(0, ...numbers.filter(Number.isInteger)) + 1}-${digest}`;
};

/** The sound goes, its origin stays: `nextSeed` then does not make the same take again. */
export const deleteTake = (take: Take): void => rmSync(take.path, { force: true });

/** The first seed above those a sound's current prompt already had takes of. */
export const nextSeed = (
  model: SoundModel,
  root: string,
  sound: { readonly id: string; readonly prompt: string; readonly seconds: number }
): number => {
  const seeds = origins(takesDir(root, sound.id)).flatMap(({ origin }) =>
    'seed' in origin &&
    origin.model === model.id &&
    origin.prompt === sound.prompt &&
    origin.seconds === sound.seconds
      ? origin.seed
      : []
  );
  return Math.max(0, ...seeds) + 1;
};

/** Generate the takes that are not there yet, one by one. */
export const generateTakes = async (
  model: SoundModel,
  generator: SoundGenerator,
  takes: readonly TakeRequest[],
  log: (line: string) => void
): Promise<void> => {
  for (const { path, prompt, seconds, seed } of takes) {
    const startedAt = performance.now();
    const samples = await generator.generate(prompt, seconds, seed);
    writeTake(path, samples, { model: model.id, prompt, seconds, seed });
    log(`seed ${seed}: ${((performance.now() - startedAt) / 1000).toFixed(1)} s`);
  }
};
