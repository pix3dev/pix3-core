import { basename, resolve } from 'node:path';
import { parseArgs } from 'node:util';

import type { CliIo } from '../io.ts';
import {
  CUT_FLAGS,
  cutFromFlags,
  numberFlag,
  print,
  projectRoot,
  UsageError,
  wholeFlag,
} from '../sound/cli-args.ts';
import { waitForComment } from '../sound/comments.ts';
import { defaultCut, SAMPLE_RATE } from '../sound/finish.ts';
import { listTakes, readTake } from '../sound/takes.ts';
import { COMMAND_USAGE } from '../usage.ts';
import {
  addVoiceTake,
  buildVoice,
  freshTakes,
  pickVoice,
  readVoices,
  voiceComments,
  voiceState,
  type ProjectVoice,
  type VoiceList,
} from './project-voices.ts';
import { speak } from './speak.ts';

/**
 * `pix3 voice` — recordings of the spoken lines: what is there to record, takes from the project's
 * own command or from files, a take picked, the finished files and their entries in the tables.
 */

const MAX_TAKES = 16;

const FLAGS = {
  locale: { type: 'string' },
  line: { type: 'string', multiple: true },
  speaker: { type: 'string' },
  all: { type: 'boolean' },
  takes: { type: 'string' },
  wait: { type: 'boolean' },
  timeout: { type: 'string' },
  source: { type: 'string' },
  heard: { type: 'boolean' },
  ...CUT_FLAGS,
  json: { type: 'boolean' },
} as const;
type Flag = keyof typeof FLAGS;

const parse = (argv: readonly string[]) => {
  try {
    return parseArgs({ args: [...argv], options: FLAGS, allowPositionals: true });
  } catch (error) {
    throw new UsageError(error instanceof Error ? error.message : String(error));
  }
};

interface Context {
  readonly io: CliIo;
  readonly words: readonly string[];
  readonly flags: ReturnType<typeof parse>['values'];
}

/** The lines `keys` name, or all, in the recorded languages or in `--locale`. */
const chosen = (
  { voices, locales }: VoiceList,
  { locale }: Context['flags'],
  keys: readonly string[]
): ProjectVoice[] => {
  if (locale !== undefined && !locales.includes(locale))
    throw new Error(`"${locale}" is not recorded, only ${locales.join(', ') || 'nothing'}`);
  const unknown = keys.find(key => !voices.some(voice => voice.key === key));
  if (unknown !== undefined) throw new Error(`nobody says the line "${unknown}"`);
  return voices.filter(
    voice =>
      (locale === undefined || voice.locale === locale) &&
      (keys.length === 0 || keys.includes(voice.key))
  );
};

const one = (list: VoiceList, flags: Context['flags'], key: string): ProjectVoice => {
  const found = chosen(list, flags, [key]);
  if (found.length > 1)
    throw new UsageError(`say which language: --locale ${list.locales.join(' | ')}`);
  return found[0];
};

const list = async ({ io, flags, words }: Context): Promise<number> => {
  if (words.length > 0) throw new UsageError('list takes no arguments');
  if (flags.timeout !== undefined && !flags.wait)
    throw new UsageError('--timeout goes with --wait');
  const timeout = numberFlag(flags, 'timeout', 3600, 1, 86400);
  const root = projectRoot(io);
  chosen(readVoices(root), flags, []); // a wrong --locale is said now, not after the wait
  const comments = (from: string) => voiceComments(from, flags.locale);
  if (flags.wait && !(await waitForComment(root, 'voices', comments, timeout * 1000)))
    throw new Error(`no comment in ${timeout} s`);
  const voices = chosen(readVoices(root), flags, []).map(voice => ({
    line: voice.key,
    locale: voice.locale,
    state: voiceState(root, voice),
    speaker: voice.speaker,
    text: voice.text,
    manner: voice.manner,
    comment: voice.comment ?? null,
    file: voice.file,
    pick: voice.pick?.take ?? null,
    takes: listTakes(root, voice.id).map(take => take.name),
    in: voice.files,
  }));
  if (flags.json) print(io, voices);
  else if (voices.length === 0) io.stdout('nobody says anything in this game yet\n');
  for (const { line, locale, state, speaker, text, takes, comment } of flags.json ? [] : voices) {
    const who = speaker ? `${speaker}: ` : '';
    io.stdout(
      `${state.padEnd(8)}  ${locale}  ${line}  ${who}${text || '(no text)'} (${takes.length} takes)\n`
    );
    if (comment) io.stdout(`          "${comment}"\n`);
  }
  return 0;
};

const gen = async ({ io, flags, words }: Context): Promise<number> => {
  const { line: lines = [], speaker, all } = flags;
  if (words.length > 0) throw new UsageError('gen takes its lines by --line, --speaker or --all');
  if (lines.length === 0 && speaker === undefined && !all)
    throw new UsageError('gen needs --line <key>, --speaker <id> or --all');
  const count = wholeFlag(flags, 'takes', 1, 1, MAX_TAKES);
  const root = projectRoot(io);
  const voices = readVoices(root);
  const jobs = chosen(voices, flags, lines).filter(voice => {
    if (speaker !== undefined && voice.speaker !== speaker) return false;
    // Lines asked for by name get a take whatever they have; the rest is what is left to do.
    if (lines.length > 0) return true;
    const state = voiceState(root, voice);
    const waits = state === 'new' || state === 'stale' || state === 'choose';
    return waits && voice.text !== '' && freshTakes(root, voice).length === 0;
  });
  const made: { line: string; locale: string; take: string }[] = [];
  const failed: string[] = [];
  for (const voice of jobs) {
    for (let i = 0; i < count; i += 1) {
      try {
        const take = await speak(root, voices, voice).done;
        made.push({ line: voice.key, locale: voice.locale, take });
        io.stderr(`${voice.locale} ${voice.key}: take ${take}\n`);
      } catch (error) {
        const why = error instanceof Error ? error.message : String(error);
        // The first failure is likely everybody's: a missing key, no network.
        if (made.length === 0) throw error;
        failed.push(`${voice.locale} ${voice.key}: ${why}`);
        break;
      }
    }
  }
  if (flags.json) print(io, made);
  else io.stdout(`${made.length} takes; listen and pick in the sound lab, or pix3 voice pick\n`);
  for (const line of failed) io.stderr(`${line}\n`);
  return failed.length > 0 ? 1 : 0;
};

const importFile = ({ io, flags, words }: Context): number => {
  const [key, file, ...rest] = words;
  if (!key || !file || rest.length > 0) throw new UsageError('import needs a line and a file');
  const root = projectRoot(io);
  const voice = one(readVoices(root), flags, key);
  const take = addVoiceTake(root, voice, resolve(io.cwd, file), flags.source ?? basename(file));
  if (flags.json) print(io, { line: key, locale: voice.locale, take });
  else io.stdout(`${voice.locale} ${key}: take ${take}\n`);
  return 0;
};

const pick = ({ io, flags, words }: Context): number => {
  const [key, wanted, ...rest] = words;
  if (!key || !wanted || rest.length > 0) throw new UsageError('pick needs a line and a take');
  const root = projectRoot(io);
  const voice = one(readVoices(root), flags, key);
  const takes = listTakes(root, voice.id);
  const take = takes.findLast(({ name }) => name === wanted || name.startsWith(`${wanted}-`));
  if (!take)
    throw new Error(`${key} has no take ${wanted}: ${takes.map(t => t.name).join(', ') || 'none'}`);
  const samples = readTake(take.path);
  const auto = defaultCut(samples, SAMPLE_RATE);
  if (!auto) throw new Error(`take ${take.name} is silent`);
  const cut = cutFromFlags(flags, auto, samples.length / SAMPLE_RATE);
  const picked = pickVoice(root, voice, take, cut, !flags.heard);
  if (flags.json) print(io, { line: key, locale: voice.locale, pick: picked, file: voice.file });
  else io.stdout(`${voice.locale} ${key}: take ${take.name} -> ${voice.file}\n`);
  return 0;
};

const build = ({ io, flags, words }: Context): number => {
  const root = projectRoot(io);
  const report = chosen(readVoices(root), flags, words)
    .filter(voice => voice.pick)
    .map(voice => ({
      line: voice.key,
      locale: voice.locale,
      file: voice.file,
      built: buildVoice(root, voice),
    }));
  if (flags.json) print(io, report);
  for (const { line, locale, file, built } of flags.json ? [] : report)
    io.stdout(
      `${locale} ${line} -> ${file}${built ? '' : ' (kept: its take is not on this machine)'}\n`
    );
  return 0;
};

/** What each action takes besides `--json` and `--locale`. */
const ACTIONS: Record<
  string,
  {
    readonly run: (context: Context) => number | Promise<number>;
    readonly flags: readonly Flag[];
  }
> = {
  list: { run: list, flags: ['wait', 'timeout'] },
  gen: { run: gen, flags: ['line', 'speaker', 'all', 'takes'] },
  import: { run: importFile, flags: ['source'] },
  pick: { run: pick, flags: ['heard', ...(Object.keys(CUT_FLAGS) as Flag[])] },
  build: { run: build, flags: [] },
};

const run = async (argv: readonly string[], io: CliIo): Promise<number> => {
  const { values: flags, positionals } = parse(argv);
  const [name, ...words] = positionals;
  const action = name !== undefined && Object.hasOwn(ACTIONS, name) ? ACTIONS[name] : null;
  if (!action) {
    const known = Object.keys(ACTIONS).join(', ');
    throw new UsageError(name ? `unknown action "${name}" (${known})` : `say one of ${known}`);
  }
  const allowed: readonly Flag[] = ['json', 'locale', ...action.flags];
  const stray = (Object.keys(flags) as Flag[]).find(flag => !allowed.includes(flag));
  if (stray) throw new UsageError(`${name} takes no --${stray}`);
  return action.run({ io, words, flags });
};

export const runVoiceCli = async (argv: readonly string[], io: CliIo): Promise<number> => {
  if (argv.includes('--help') || argv.includes('-h')) {
    io.stdout(COMMAND_USAGE.voice);
    return 0;
  }
  try {
    return await run(argv, io);
  } catch (error) {
    io.stderr(`pix3 voice: ${error instanceof Error ? error.message : String(error)}\n`);
    if (!(error instanceof UsageError)) return 1;
    io.stderr(`\n${COMMAND_USAGE.voice}`);
    return 2;
  }
};
