import { existsSync } from 'node:fs';
import { join } from 'node:path';

import { readTextOrNull, sha256Hex, writeAtomic } from '../fs-util.ts';
import { encodeWav16 } from '../sfx/synth.ts';
import type { Comments } from '../sound/comments.ts';
import {
  defaultCut,
  finishSound,
  ORIGINAL_TAKE,
  SAMPLE_RATE,
  type SoundCut,
} from '../sound/finish.ts';
import { cutProblem, keepFile, type SoundState } from '../sound/project-sounds.ts';
import {
  listTakes,
  nextTakeName,
  readTake,
  takesDir,
  writeTake,
  type Take,
  type TakeOrigin,
} from '../sound/takes.ts';
import { readSoundFile } from '../sound/wav.ts';
import { isRecord } from '../validate/yaml-doc.ts';
import { readScript, type Script } from './spoken-lines.ts';

/**
 * The game's spoken lines and their recordings, one per line and language. The lines are found in
 * the scenes and conversations, their words in the locale tables; `design/voices.json` holds what
 * neither has: how a speaker sounds, what makes the recordings, which take was picked. A picked take
 * becomes a WAV and the `voices` entry of its table, which is all the game reads.
 */

export const VOICES_FILE = 'design/voices.json';

export interface VoicePick extends SoundCut {
  readonly take: string;
  /** What made it. */
  readonly origin: TakeOrigin;
  /** The words of the line when it was picked: other words now, and the recording is out of date. */
  readonly text: string;
  readonly unheard?: true;
}

/** One language's recording of a line. */
interface Recording {
  comment?: string;
  pick?: VoicePick;
}

interface LineNotes {
  /** For a line no scene or conversation names (a script says it). */
  readonly speaker?: string;
  /** How it is said here, on top of the speaker's own voice. */
  manner?: string;
  recordings?: Record<string, Recording>;
}

interface VoicesFile {
  readonly version: 1;
  /** Makes one recording: see `speak.ts`. */
  readonly command?: string;
  /** Languages that are recorded. */
  readonly locales?: readonly string[];
  /** Whatever the command wants to know of a speaker. */
  readonly speakers?: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
  lines?: Record<string, LineNotes>;
}

/** `stale`: the words changed since the take was picked; the rest as with sounds. */
export type VoiceState = SoundState | 'stale';

export interface ProjectVoice {
  /** `voice/<locale>/<line>`: no sound has a slash in its id. Its takes lie there too. */
  readonly id: string;
  readonly key: string;
  readonly locale: string;
  readonly speaker: string;
  /** The words, in this language; empty when the table has none yet. */
  readonly text: string;
  readonly manner: string;
  readonly files: readonly string[];
  /** Where a picked take goes, from the project's root. */
  readonly file: string;
  /** The recording the table names now. */
  readonly recorded: string | null;
  /** Its length, as the table has it. */
  readonly seconds: number | null;
  readonly comment?: string;
  readonly pick?: VoicePick;
}

export interface VoiceList {
  readonly voices: readonly ProjectVoice[];
  readonly locales: readonly string[];
  readonly command: string | null;
  readonly speakers: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
}

const problemOf = (data: unknown): string | null => {
  if (!isRecord(data) || data.version !== 1) return 'needs "version": 1';
  if (data.command !== undefined && typeof data.command !== 'string')
    return 'has a "command" that is not text';
  if (
    data.locales !== undefined &&
    !(Array.isArray(data.locales) && data.locales.every(locale => typeof locale === 'string'))
  )
    return 'has "locales" that are not a list of names';
  for (const section of ['speakers', 'lines'] as const) {
    const entries = data[section] ?? {};
    if (!isRecord(entries) || !Object.values(entries).every(isRecord))
      return `has "${section}" that are not objects by name`;
  }
  for (const [key, line] of Object.entries((data.lines ?? {}) as Record<string, LineNotes>)) {
    for (const name of ['speaker', 'manner'] as const)
      if (line[name] !== undefined && typeof line[name] !== 'string')
        return `: line "${key}" has a "${name}" that is not text`;
    const recordings: unknown = line.recordings ?? {};
    if (!isRecord(recordings)) return `: line "${key}" has "recordings" that are not by language`;
    for (const [locale, recording] of Object.entries(recordings)) {
      const at = `: line "${key}", ${locale},`;
      if (!isRecord(recording)) return `${at} is not an object`;
      if (recording.comment !== undefined && typeof recording.comment !== 'string')
        return `${at} has a "comment" that is not text`;
      if (recording.pick === undefined) continue;
      const problem = cutProblem(recording.pick);
      if (problem) return `${at} ${problem}`;
      if (!isRecord(recording.pick) || typeof recording.pick.text !== 'string')
        return `${at} has a "pick" without its "text"`;
    }
  }
  return null;
};

const readVoicesFile = (root: string): VoicesFile => {
  const text = readTextOrNull(join(root, VOICES_FILE));
  if (text === null) return { version: 1 };
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (error) {
    throw new Error(`${VOICES_FILE}: ${error instanceof Error ? error.message : String(error)}`);
  }
  const problem = problemOf(data);
  if (problem) throw new Error(`${VOICES_FILE} ${problem}`.replace(' :', ':'));
  return data as VoicesFile;
};

const tableFile = (locale: string): string => `locales/${locale}.json`;
interface Table {
  readonly strings: Readonly<Record<string, unknown>>;
  readonly voices: Readonly<Record<string, unknown>>;
}
/** The table as it is on the disk, for changing it. */
const readTableData = (root: string, locale: string): Record<string, unknown> => {
  const text = readTextOrNull(join(root, tableFile(locale)));
  if (text === null) return {};
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (error) {
    throw new Error(
      `${tableFile(locale)}: ${error instanceof Error ? error.message : String(error)}`
    );
  }
  if (!isRecord(data)) throw new Error(`${tableFile(locale)} is not an object`);
  return data;
};
const readTable = (root: string, locale: string): Table => {
  const { strings, voices } = readTableData(root, locale);
  return { strings: isRecord(strings) ? strings : {}, voices: isRecord(voices) ? voices : {} };
};

/** What an entry names, when that is a file of the project. */
const recordedFile = (entry: unknown): string | null => {
  if (!isRecord(entry) || typeof entry.file !== 'string') return null;
  const file = entry.file.replace(/^res:\/\/\/?/, '');
  const odd = /[\\:]/.test(file) || file.split('/').some(part => ['', '.', '..'].includes(part));
  return odd ? null : file;
};

/** A line's key as a file name: itself, or its letters and a hash (a key may be anything). */
const fileNameOf = (key: string): string => {
  if (/^[a-z0-9]([a-z0-9._-]*[a-z0-9])?$/i.test(key)) return key;
  const letters = key.replace(/[^a-z0-9]+/gi, '-').slice(0, 40);
  return `${letters.replace(/^-|-$/g, '') || 'line'}-${sha256Hex(key).slice(0, 8)}`;
};

/** Every line in every recorded language. `script`: what `readScript` found, when that is known. */
export const readVoices = (root: string, script: Script = readScript(root)): VoiceList => {
  const notes = readVoicesFile(root);
  const { speakers = {}, lines: noted = {}, command = null } = notes;
  if (!script.locales) {
    if (script.lines.length === 0) return { voices: [], locales: [], command, speakers };
    throw new Error('recordings belong to locale tables: put the lines into locales/<locale>.json');
  }
  const unknown = notes.locales?.find(locale => !script.locales?.all.includes(locale));
  if (unknown !== undefined) throw new Error(`${VOICES_FILE}: the game has no locale "${unknown}"`);
  const tables = new Map(script.locales.all.map(locale => [locale, readTable(root, locale)]));
  const withVoices = script.locales.all.filter(
    locale => Object.keys(tables.get(locale)?.voices ?? {}).length > 0
  );
  const locales = [
    ...new Set(notes.locales ?? (withVoices.length > 0 ? withVoices : [script.locales.default])),
  ];

  /** How many entries name a file: another line's is never written over. */
  const uses = new Map<string, number>();
  for (const { voices } of tables.values())
    for (const entry of Object.values(voices)) {
      const file = recordedFile(entry)?.toLowerCase();
      if (file) uses.set(file, (uses.get(file) ?? 0) + 1);
    }
  const said = new Map(script.lines.map(line => [line.key, line]));
  const keys = new Set([
    ...said.keys(),
    ...Object.keys(noted),
    ...locales.flatMap(locale => Object.keys(tables.get(locale)?.voices ?? {})),
  ]);

  const voices = [...keys].flatMap(key =>
    locales.map((locale): ProjectVoice => {
      const { strings, voices: entries } = tables.get(locale) as Table;
      const text = strings[key];
      const own = recordedFile(entries[key]);
      const reusable = own !== null && /\.wav$/i.test(own) && uses.get(own.toLowerCase()) === 1;
      const name = `audio/voice/${locale}/${fileNameOf(key)}`;
      const taken = uses.has(`${name}.wav`.toLowerCase());
      const entry = entries[key];
      const seconds = isRecord(entry) ? entry.seconds : undefined;
      const { comment, pick } = noted[key]?.recordings?.[locale] ?? {};
      return {
        id: `voice/${locale}/${fileNameOf(key)}`,
        key,
        locale,
        speaker: noted[key]?.speaker ?? said.get(key)?.speaker ?? '',
        text: typeof text === 'string' ? text : '',
        manner: noted[key]?.manner ?? '',
        files: said.get(key)?.files ?? [],
        file: reusable ? own : `${name}${taken ? `-${sha256Hex(key).slice(0, 8)}` : ''}.wav`,
        recorded: own,
        seconds: typeof seconds === 'number' ? seconds : null,
        ...(comment ? { comment } : {}),
        ...(pick ? { pick } : {}),
      };
    })
  );
  return { voices, locales, command, speakers };
};

/** Takes made for the words as they are now. */
export const freshTakes = (root: string, { id, text }: ProjectVoice): Take[] =>
  listTakes(root, id).filter(({ origin }) => 'text' in origin && origin.text === text);

export const voiceState = (root: string, voice: ProjectVoice): VoiceState => {
  const { comment, pick, recorded, text, id } = voice;
  if (comment) return 'rework';
  if (pick) return pick.text !== text ? 'stale' : pick.unheard ? 'picked' : 'accepted';
  if (listTakes(root, id).some(take => take.name !== ORIGINAL_TAKE)) return 'choose';
  // Recorded before anybody kept a list: taken as it is.
  return recorded && existsSync(join(root, recorded)) ? 'accepted' : 'new';
};

/** What the listener wants changed, for an agent (`sound/comments.ts`). */
export const voiceComments = (root: string, only?: string): Comments =>
  readVoices(root).voices.flatMap(({ id, locale, comment }) =>
    comment && (only === undefined || locale === only) ? [[id, comment] as const] : []
  );

/** Change the notes of one line in the file as it is now. */
const updateNotes = (root: string, key: string, change: (line: LineNotes) => void): void => {
  const notes = readVoicesFile(root);
  const lines = (notes.lines ??= {});
  const line = Object.hasOwn(lines, key) ? lines[key] : {};
  change(line);
  for (const [locale, recording] of Object.entries(line.recordings ?? {}))
    if (Object.keys(recording).length === 0) delete line.recordings?.[locale];
  if (line.recordings && Object.keys(line.recordings).length === 0) delete line.recordings;
  if (Object.keys(line).length > 0) lines[key] = line;
  else delete lines[key];
  const problem = problemOf(notes);
  if (problem) throw new Error(`${VOICES_FILE} ${problem}`.replace(' :', ':'));
  writeAtomic(join(root, VOICES_FILE), `${JSON.stringify(notes, null, 2)}\n`);
};

export const updateVoice = (
  root: string,
  { key, locale }: ProjectVoice,
  change: { readonly manner?: string; readonly comment?: string; readonly pick?: VoicePick | null }
): void =>
  updateNotes(root, key, line => {
    if (change.manner?.trim()) line.manner = change.manner.trim();
    else if (change.manner !== undefined) delete line.manner;
    if (change.comment === undefined && change.pick === undefined) return;
    const recording = ((line.recordings ??= {})[locale] ??= {});
    if (change.comment?.trim()) recording.comment = change.comment.trim();
    else if (change.comment !== undefined) delete recording.comment;
    if (change.pick) recording.pick = change.pick;
    else if (change.pick === null) delete recording.pick;
  });

/** The locale table learns of the recording; untouched when it knows it already. */
const writeEntry = (root: string, { key, locale, file }: ProjectVoice, seconds: number): void => {
  const data = readTableData(root, locale);
  const voices = isRecord(data.voices) ? data.voices : {};
  const entry = { file: `res://${file}`, seconds };
  const before = voices[key];
  if (isRecord(before) && before.file === entry.file && before.seconds === seconds) return;
  data.voices = { ...voices, [key]: { ...(isRecord(before) ? before : {}), ...entry } };
  // The form the editor writes a table in.
  writeAtomic(join(root, tableFile(locale)), `${JSON.stringify(data, null, 2)}\n`);
};

/** Write the picked take's recording and its entry. False when the take is not on this machine. */
export const buildVoice = (root: string, voice: ProjectVoice): boolean => {
  if (!voice.pick) return false;
  const take = join(takesDir(root, voice.id), `${voice.pick.take}.wav`);
  if (!existsSync(take)) return false;
  const samples = finishSound(readTake(take), SAMPLE_RATE, voice.pick, { level: 'normal' });
  writeAtomic(join(root, voice.file), encodeWav16(samples, SAMPLE_RATE));
  writeEntry(root, voice, Math.round((samples.length / SAMPLE_RATE) * 100) / 100);
  return true;
};

/** The recording from before the first pick stays as a take. */
export const keepOriginalVoice = (root: string, voice: ProjectVoice): void => {
  if (voice.recorded && !voice.pick) keepFile(root, voice.id, voice.recorded);
};

/**
 * This take is the line's from now on, for the words as they are: a person may well find that the
 * old recording still does after a changed comma.
 */
export const pickVoice = (
  root: string,
  voice: ProjectVoice,
  take: Take,
  cut: SoundCut,
  unheard = false
): VoicePick => {
  const { from, to, fadeIn, fadeOut, gain } = cut;
  const pick: VoicePick = {
    take: take.name,
    ...{ from, to, fadeIn, fadeOut, gain },
    origin: take.origin,
    text: voice.text,
    ...(unheard ? { unheard } : {}),
  };
  const problem = cutProblem(pick);
  if (problem) throw new Error(`${voice.key} ${problem}`);
  keepOriginalVoice(root, voice);
  if (!buildVoice(root, { ...voice, pick })) throw new Error(`the take ${take.name} is gone`);
  updateVoice(root, voice, { pick, comment: '' });
  return pick;
};

/** Any sound file as one more take of the line, for its words of now; the take's name. */
export const addVoiceTake = (
  root: string,
  voice: ProjectVoice,
  file: string,
  source: string
): string => {
  const samples = readSoundFile(file);
  if (!defaultCut(samples, SAMPLE_RATE)) throw new Error(`${source} is silent`);
  const name = nextTakeName(root, voice.id, samples);
  const { text, manner } = voice;
  writeTake(join(takesDir(root, voice.id), `${name}.wav`), samples, {
    source,
    text,
    ...(manner ? { manner } : {}),
  });
  return name;
};
