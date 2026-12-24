import { existsSync, rmSync, statSync } from 'node:fs';
import { basename, extname, join } from 'node:path';

import { readTextOrNull, sha256Hex, writeAtomic } from '../fs-util.ts';
import { encodeWav16 } from '../sfx/synth.ts';
import {
  defaultCut,
  finishSound,
  ORIGINAL_TAKE,
  SAMPLE_RATE,
  SOUND_LEVELS,
  type SoundCut,
  type SoundLevel,
} from './finish.ts';
import { listTakes, readTake, takesDir, writeTake, type Take, type TakeOrigin } from './takes.ts';
import { readSoundFile } from './wav.ts';

/**
 * `design/sounds.json`: the sounds the game needs, what to generate each from, and the take a
 * person picked. The agent and the lab both write it. A sound's state is derived, never stored,
 * so it cannot disagree with the files.
 */

export const SOUNDS_FILE = 'design/sounds.json';
export const MAX_SECONDS = 30;

export interface SoundPick extends SoundCut {
  /** A take's name in `.pix3/sounds/takes/<id>/`. */
  readonly take: string;
  /** What made it: enough to make it again where the takes are missing. */
  readonly origin: TakeOrigin;
  /** Chosen without anyone listening (an agent, so the game has a sound): for a person to confirm. */
  readonly unheard?: true;
}

export interface ProjectSound {
  readonly id: string;
  /** When it plays, for whoever listens. */
  readonly use: string;
  /** English, for the model. */
  prompt: string;
  seconds: number;
  level?: SoundLevel;
  loop?: boolean;
  /** Where the finished sound goes; default `audio/<id>.wav`. */
  readonly file?: string;
  /** What the listener wants changed; the agent removes it once acted on. */
  comment?: string;
  pick?: SoundPick;
}

export interface SoundList {
  readonly version: 1;
  readonly sounds: ProjectSound[];
}

/** `rework`: has a comment; `accepted`: a pick; `picked`: one nobody heard; `choose`: takes; else `new`. */
export type SoundState = 'new' | 'choose' | 'picked' | 'accepted' | 'rework';

export const soundState = (root: string, sound: ProjectSound): SoundState => {
  if (sound.comment) return 'rework';
  if (sound.pick) return sound.pick.unheard ? 'picked' : 'accepted';
  return listTakes(root, sound.id).length > 0 ? 'choose' : 'new';
};

export const soundFile = (sound: ProjectSound): string => sound.file ?? `audio/${sound.id}.wav`;
export const soundLevel = (sound: ProjectSound): SoundLevel => sound.level ?? 'normal';

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** What is wrong with one entry, or null. */
const problemOf = (sound: unknown): string | null => {
  if (!isObject(sound)) return 'is not an object';
  if (typeof sound.id !== 'string' || !/^[a-z0-9][a-z0-9_-]*$/.test(sound.id))
    return 'needs an "id" of a-z, 0-9, - and _';
  for (const key of ['use', 'prompt'])
    if (typeof sound[key] !== 'string' || !sound[key].trim()) return `needs "${key}" (text)`;
  const { seconds, level, loop, file, comment, pick } = sound;
  if (!Number.isInteger(seconds) || Number(seconds) < 1 || Number(seconds) > MAX_SECONDS)
    return `needs whole "seconds", 1..${MAX_SECONDS}`;
  if (level !== undefined && !(typeof level === 'string' && Object.hasOwn(SOUND_LEVELS, level)))
    return `has a "level" that is not ${Object.keys(SOUND_LEVELS).join(', ')}`;
  if (loop !== undefined && typeof loop !== 'boolean') return 'has a "loop" that is not true/false';
  if (comment !== undefined && typeof comment !== 'string')
    return 'has a "comment" that is not text';
  if (
    file !== undefined &&
    !(
      typeof file === 'string' &&
      /^[^/\\:][^\\:]*\.wav$/i.test(file) &&
      !file.split('/').some(part => part === '' || part === '.' || part === '..')
    )
  )
    return 'has a "file" that is not a .wav path inside the project';
  if (pick !== undefined) {
    if (!isObject(pick) || typeof pick.take !== 'string' || /[/\\]/.test(pick.take))
      return 'has a "pick" without a take name';
    for (const key of ['from', 'to', 'fadeIn', 'fadeOut', 'gain'])
      if (typeof pick[key] !== 'number') return `has a "pick" without a number "${key}"`;
    if (Number(pick.from) < 0 || Number(pick.to) <= Number(pick.from))
      return 'has a "pick" that ends before it starts';
  }
  return null;
};

/** The list; an empty one when the project has none. Throws with the entry that is wrong. */
export const readSounds = (root: string): SoundList => {
  const text = readTextOrNull(join(root, SOUNDS_FILE));
  if (text === null) return { version: 1, sounds: [] };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new Error(`${SOUNDS_FILE}: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!isObject(parsed) || parsed.version !== 1 || !Array.isArray(parsed.sounds))
    throw new Error(`${SOUNDS_FILE} needs { "version": 1, "sounds": [ … ] }`);
  const ids = new Set<string>();
  const files = new Set<string>();
  parsed.sounds.forEach((sound: unknown, i) => {
    const name = isObject(sound) && typeof sound.id === 'string' ? `"${sound.id}"` : `#${i + 1}`;
    const problem = problemOf(sound);
    if (problem) throw new Error(`${SOUNDS_FILE}: sound ${name} ${problem}`);
    const valid = sound as ProjectSound;
    if (ids.has(valid.id)) throw new Error(`${SOUNDS_FILE}: two sounds are called ${name}`);
    const file = soundFile(valid).toLowerCase(); // one file on Windows and macOS
    if (files.has(file))
      throw new Error(`${SOUNDS_FILE}: sound ${name} writes the file of another`);
    ids.add(valid.id);
    files.add(file);
  });
  return parsed as unknown as SoundList;
};

/**
 * Change one sound in the file as it is now (the lab and the agent both write it: never write back
 * a list read earlier).
 */
export const updateSound = (
  root: string,
  id: string,
  change: (sound: ProjectSound) => void
): ProjectSound => {
  const list = readSounds(root);
  const sound = list.sounds.find(entry => entry.id === id);
  if (!sound) throw new Error(`${SOUNDS_FILE} has no sound "${id}"`);
  change(sound);
  const problem = problemOf(sound);
  if (problem) throw new Error(`sound "${id}" ${problem}`);
  writeAtomic(join(root, SOUNDS_FILE), `${JSON.stringify(list, null, 2)}\n`);
  return sound;
};

/** Write the picked take's finished file. False when the take is not on this machine. */
export const buildSound = (root: string, sound: ProjectSound): boolean => {
  if (!sound.pick) return false;
  const take = join(takesDir(root, sound.id), `${sound.pick.take}.wav`);
  if (!existsSync(take)) return false;
  const samples = finishSound(readTake(take), SAMPLE_RATE, sound.pick, {
    level: soundLevel(sound),
    loop: sound.loop,
  });
  writeAtomic(join(root, soundFile(sound)), encodeWav16(samples, SAMPLE_RATE));
  return true;
};

/**
 * The sound the game had before the first pick, as a take: to compare with and to go back to.
 * Once: its origin file says it was done, also where there was nothing to keep.
 */
export const keepOriginal = (root: string, sound: ProjectSound, picking = false): void => {
  const file = join(root, soundFile(sound));
  const take = join(takesDir(root, sound.id), `${ORIGINAL_TAKE}.wav`);
  if (sound.pick || existsSync(`${take}.json`) || !(picking || existsSync(file))) return;
  const origin = { source: `${soundFile(sound)} before pix3 sound` };
  try {
    const samples = readSoundFile(file);
    if (defaultCut(samples, SAMPLE_RATE)) return writeTake(take, samples, origin);
  } catch {
    // No sound there, or not one that can be read.
  }
  writeAtomic(`${take}.json`, `${JSON.stringify(origin, null, 2)}\n`);
};

/** Record the take as the sound's and write its file; the listener's comment is done with. */
export const pickTake = (
  root: string,
  id: string,
  take: Take,
  cut: SoundCut,
  unheard = false
): ProjectSound => {
  const sound = readSounds(root).sounds.find(entry => entry.id === id);
  if (!sound) throw new Error(`${SOUNDS_FILE} has no sound "${id}"`);
  const { from, to, fadeIn, fadeOut, gain } = cut;
  const pick: SoundPick = {
    take: take.name,
    ...{ from, to, fadeIn, fadeOut, gain },
    origin: take.origin,
    ...(unheard ? { unheard } : {}),
  };
  const problem = problemOf({ ...sound, pick });
  if (problem) throw new Error(`sound "${id}" ${problem}`);
  keepOriginal(root, sound, true);
  // The file first: when it cannot be written, the list keeps the pick and the comment it had.
  if (!buildSound(root, { ...sound, pick })) throw new Error(`the take ${take.name} is gone`);
  return updateSound(root, id, entry => {
    entry.pick = pick;
    delete entry.comment;
  });
};

/** Any sound file as one more take of a listed sound; the take's name. */
export const importTake = (
  root: string,
  id: string,
  file: string,
  origin: { readonly name: string; readonly source?: string }
): string => {
  const samples = readSoundFile(file);
  if (!defaultCut(samples, SAMPLE_RATE)) throw new Error(`${origin.name} is silent`);
  const stem = basename(origin.name, extname(origin.name)).replace(/[^\w-]+/g, '-');
  // The sound's own bytes in the name: a new version of the same file is a new take.
  const name = `${stem}-${sha256Hex(encodeWav16(samples, SAMPLE_RATE)).slice(0, 8)}`;
  writeTake(join(takesDir(root, id), `${name}.wav`), samples, {
    source: origin.source ?? origin.name,
  });
  return name;
};

/** An agent waits for comments (`pix3 sound list --wait`): it says so here every second. */
const waitingFile = (root: string): string => join(root, '.pix3', 'sounds', 'agent-waiting');
const WAITING_FRESH_MS = 5000;

export const isAgentWaiting = (root: string): boolean => {
  const stat = statSync(waitingFile(root), { throwIfNoEntry: false });
  return stat !== undefined && Date.now() - stat.mtimeMs < WAITING_FRESH_MS;
};

/** The comments a waiting agent was given, by sound id. */
const givenFile = (root: string): string => join(root, '.pix3', 'sounds', 'agent-given.json');

/** Whether an agent has this comment, as it is worded now. */
export const givenComments = (root: string): ((sound: ProjectSound) => boolean) => {
  const text = readTextOrNull(givenFile(root));
  const given = text === null ? {} : (JSON.parse(text) as Record<string, string>);
  return ({ id, comment }) => comment !== undefined && given[id] === comment;
};

/** The sound gets a new comment: the same words again are news to the agent. */
export const forgetGiven = (root: string, id: string): void => {
  const text = readTextOrNull(givenFile(root));
  if (text === null) return;
  const given = JSON.parse(text) as Record<string, string>;
  delete given[id];
  writeAtomic(givenFile(root), `${JSON.stringify(given)}\n`);
};

/** Until a listener has sent a sound back; false when the time ran out first. */
export const waitForComment = async (root: string, timeoutMs: number): Promise<boolean> => {
  const until = Date.now() + timeoutMs;
  try {
    for (;;) {
      const comments = readSounds(root).sounds.flatMap(({ id, comment }) =>
        comment ? [[id, comment]] : []
      );
      if (comments.length > 0) {
        writeAtomic(givenFile(root), `${JSON.stringify(Object.fromEntries(comments))}\n`);
        return true;
      }
      if (Date.now() >= until) return false;
      writeAtomic(waitingFile(root), `${process.pid}\n`);
      await new Promise(resolve => setTimeout(resolve, Math.min(1000, until - Date.now())));
    }
  } finally {
    rmSync(waitingFile(root), { force: true });
  }
};
