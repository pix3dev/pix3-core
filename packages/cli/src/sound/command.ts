import { basename, dirname, relative, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';

import { writeAtomic } from '../fs-util.ts';
import type { CliIo } from '../io.ts';
import { findProjectRoot, resolveProjectRoot } from '../manifest.ts';
import { encodeWav16 } from '../sfx/synth.ts';
import { COMMAND_USAGE } from '../usage.ts';
import { SOUND_MODEL, type SoundModel } from './catalog.ts';
import { defaultCut, finishSound, SAMPLE_RATE } from './finish.ts';
import { openGenerator, type SoundGenerator } from './generator.ts';
import {
  buildSound,
  importTake,
  MAX_SECONDS,
  pickTake,
  readSounds,
  soundFile,
  SOUNDS_FILE,
  soundState,
  waitForComment,
  type ProjectSound,
} from './project-sounds.ts';
import {
  acceptLicense,
  downloadBytes,
  ensureInstalled,
  isLicenseAccepted,
  isModelInstalled,
  modelDir,
} from './store.ts';
import {
  DEFAULT_TAKES,
  generateTakes,
  listTakes,
  nextSeed,
  readTake,
  requestTakes,
  takesDir,
  takeStem,
  type TakeRequest,
} from './takes.ts';

/**
 * `pix3 sound` — sound effects from a local model: loose takes from a prompt (`gen "<prompt>"`), or
 * the project's list (`design/sounds.json`): takes for it, a take picked, the finished files.
 */

const MAX_TAKES = 16;
const LICENSE_EXIT = 3;

export interface SoundDeps {
  readonly model: SoundModel;
  readonly install: typeof ensureInstalled;
  readonly open: (model: SoundModel, env: NodeJS.ProcessEnv) => Promise<SoundGenerator>;
}

const DEPS: SoundDeps = { model: SOUND_MODEL, install: ensureInstalled, open: openGenerator };

/** A wrong command line: printed with the usage, exit 2. */
class UsageError extends Error {}
/** The model's license is not accepted: exit 3. */
class LicenseError extends Error {}

const FLAGS = {
  seconds: { type: 'string' },
  takes: { type: 'string' },
  seed: { type: 'string' },
  out: { type: 'string' },
  sound: { type: 'string', multiple: true },
  all: { type: 'boolean' },
  more: { type: 'boolean' },
  heard: { type: 'boolean' },
  wait: { type: 'boolean' },
  timeout: { type: 'string' },
  source: { type: 'string' },
  from: { type: 'string' },
  to: { type: 'string' },
  'fade-in': { type: 'string' },
  'fade-out': { type: 'string' },
  gain: { type: 'string' },
  'accept-license': { type: 'boolean' },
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
type Flags = ReturnType<typeof parse>['values'];

/** What each action takes besides `--json`. */
const ACTIONS: Record<string, readonly Flag[]> = {
  gen: ['seconds', 'takes', 'seed', 'out', 'sound', 'all', 'more', 'accept-license'],
  list: ['wait', 'timeout'],
  import: ['source'],
  pick: ['from', 'to', 'fade-in', 'fade-out', 'gain', 'heard'],
  build: [],
  install: ['accept-license'],
  status: [],
};

interface Context {
  readonly io: CliIo;
  readonly env: NodeJS.ProcessEnv;
  readonly deps: SoundDeps;
  readonly words: readonly string[];
  readonly flags: Flags;
}

const numberFlag = (flags: Flags, name: Flag, fallback: number, min: number, max: number) => {
  const value = Number(flags[name] ?? fallback);
  if (Number.isFinite(value) && value >= min && value <= max) return value;
  throw new UsageError(`--${name} takes a number ${min}..${max}`);
};

const wholeFlag = (flags: Flags, name: Flag, fallback: number, min: number, max: number) => {
  const value = numberFlag(flags, name, fallback, min, max);
  if (Number.isInteger(value)) return value;
  throw new UsageError(`--${name} takes a whole number ${min}..${max}`);
};

const slash = (path: string): string => path.split(sep).join('/');
const print = (io: CliIo, value: unknown): void => io.stdout(`${JSON.stringify(value, null, 2)}\n`);

const projectRoot = (io: CliIo): string => {
  const project = resolveProjectRoot(io.cwd, undefined);
  if ('error' in project) throw new Error(project.error);
  return project.root;
};

const licenseText = (model: SoundModel): string =>
  `${model.title} — ${model.license.name}\n${model.license.url}\n\n${model.license.notice}\n`;

const checkLicense = ({ deps: { model }, env, flags }: Context): void => {
  if (isLicenseAccepted(model, env)) return;
  if (flags['accept-license']) return acceptLicense(model, env);
  throw new LicenseError(
    `the model (a ${(downloadBytes(model) / 1e9).toFixed(1)} GB download, once) has a license of its own.\n\n` +
      `${licenseText(model)}\n` +
      'If you agree, repeat the command with --accept-license. An agent: show this to the\n' +
      'person you work for and add the flag only on their yes.'
  );
};

/** Generate what is missing; the model loads only when something is. */
const makeTakes = async (context: Context, takes: readonly TakeRequest[]): Promise<void> => {
  const { deps, env, io } = context;
  const missing = takes.filter(take => !take.reused);
  if (missing.length === 0) return;
  checkLicense(context);
  const log = (line: string): void => io.stderr(`${line}\n`);
  await deps.install(deps.model, env, log);
  const generator = await deps.open(deps.model, env);
  try {
    await generateTakes(deps.model, generator, missing, log);
  } finally {
    await generator.close();
  }
};

/** The listed sounds `ids` name; every one without ids. */
const chosenSounds = (root: string, ids: readonly string[]): ProjectSound[] => {
  const { sounds } = readSounds(root);
  if (sounds.length === 0) throw new Error(`${SOUNDS_FILE} lists no sounds yet`);
  const unknown = ids.find(id => !sounds.some(sound => sound.id === id));
  if (unknown !== undefined) throw new Error(`${SOUNDS_FILE} has no sound "${unknown}"`);
  return ids.length === 0 ? sounds : sounds.filter(sound => ids.includes(sound.id));
};

const genForList = async (context: Context): Promise<number> => {
  const { io, flags, words, deps } = context;
  if (words.length > 0 || flags.out !== undefined || flags.seconds !== undefined)
    throw new UsageError(
      `--sound and --all take the prompt and seconds from ${SOUNDS_FILE}, and no --out (pick)`
    );
  if (flags.more && flags.seed !== undefined)
    throw new UsageError('--more counts on from the last seed: drop --seed');
  const seeds = {
    first: wholeFlag(flags, 'seed', 1, 0, 0xffffffff - MAX_TAKES),
    count: wholeFlag(flags, 'takes', DEFAULT_TAKES, 1, MAX_TAKES),
  };
  const root = projectRoot(io);
  const named = flags.sound ?? [];
  // --all is "what is left to do": a sound that has its take is asked for by name.
  const sounds = chosenSounds(root, named).filter(sound => named.length > 0 || !sound.pick);
  const jobs = sounds.map(sound => ({
    id: sound.id,
    takes: requestTakes(deps.model, takesDir(root, sound.id), sound, {
      ...seeds,
      ...(flags.more ? { first: nextSeed(deps.model, root, sound) } : {}),
    }),
  }));
  await makeTakes(
    context,
    jobs.flatMap(job => job.takes)
  );
  const report = jobs.map(({ id, takes }) => ({
    id,
    takes: takes.map(({ path, seed, reused }) => ({ take: basename(path, '.wav'), seed, reused })),
  }));
  if (flags.json) print(io, report);
  else for (const { id, takes } of report) io.stdout(`${id}: ${takes.length} takes\n`);
  return 0;
};

const gen = async (context: Context): Promise<number> => {
  const { io, flags, words, deps } = context;
  if (flags.sound || flags.all) return genForList(context);
  if (flags.more) throw new UsageError('--more goes with --sound or --all');
  const prompt = words.join(' ').trim();
  if (!prompt) throw new UsageError('gen needs a prompt, --sound <id> or --all');
  // Whole seconds only: the model turns fractional lengths into noise.
  const seconds = wholeFlag(flags, 'seconds', 2, 1, MAX_SECONDS);
  const { out } = flags;
  const first = wholeFlag(flags, 'seed', 1, 0, 0xffffffff - MAX_TAKES);
  const count = wholeFlag(flags, 'takes', out === undefined ? DEFAULT_TAKES : 1, 1, MAX_TAKES);
  if (out !== undefined && !/\.wav$/i.test(out)) throw new UsageError('--out must end in .wav');
  if (out !== undefined && count > 1)
    throw new UsageError('--out finishes one take: drop --takes, and say which with --seed');
  const root = findProjectRoot(io.cwd) ?? io.cwd;
  const takes = requestTakes(deps.model, takesDir(root), { prompt, seconds }, { first, count });
  await makeTakes(context, takes);
  const shown = (path: string): string => slash(relative(io.cwd, path));
  let written: { path: string; res: string | null; durationMs: number; bytes: number } | null =
    null;
  if (out !== undefined) {
    const take = readTake(takes[0].path);
    const cut = defaultCut(take, SAMPLE_RATE);
    if (!cut) throw new Error(`take ${first} is silent; try another --seed or prompt`);
    const samples = finishSound(take, SAMPLE_RATE, cut, { level: 'loud' });
    const wav = encodeWav16(samples, SAMPLE_RATE);
    const target = resolve(io.cwd, out);
    writeAtomic(target, wav);
    const project = findProjectRoot(dirname(target));
    written = {
      path: shown(target),
      res: project ? `res://${slash(relative(project, target))}` : null,
      durationMs: Math.round((samples.length / SAMPLE_RATE) * 1000),
      bytes: wav.byteLength,
    };
  }
  if (flags.json) {
    const report = takes.map(({ seed, path, reused }) => ({ seed, path: shown(path), reused }));
    print(io, { model: deps.model.id, prompt, seconds, takes: report, out: written });
  } else if (written) {
    const { path, res, durationMs, bytes } = written;
    io.stdout(`wrote ${path}  ${durationMs} ms, ${(bytes / 1024).toFixed(1)} KiB\n`);
    if (res) io.stdout(`  use it as ${res}\n`);
  } else {
    for (const take of takes) io.stdout(`seed ${take.seed}  ${shown(take.path)}\n`);
    io.stdout('Finish one: repeat the command with its --seed and --out audio/<name>.wav\n');
  }
  return 0;
};

const list = async ({ io, flags, words }: Context): Promise<number> => {
  if (words.length > 0) throw new UsageError('list takes no arguments');
  if (flags.timeout !== undefined && !flags.wait)
    throw new UsageError('--timeout goes with --wait');
  const timeout = numberFlag(flags, 'timeout', 3600, 1, 86400);
  const root = projectRoot(io);
  if (flags.wait && !(await waitForComment(root, timeout * 1000)))
    throw new Error(`no comment in ${timeout} s`);
  const sounds = readSounds(root).sounds.map(sound => ({
    id: sound.id,
    state: soundState(root, sound),
    use: sound.use,
    file: soundFile(sound),
    comment: sound.comment ?? null,
    pick: sound.pick?.take ?? null,
    takes: listTakes(root, sound.id).map(take => take.name),
  }));
  if (flags.json) print(io, sounds);
  else if (sounds.length === 0) io.stdout(`${SOUNDS_FILE} lists no sounds yet\n`);
  for (const { id, state, use, takes, comment } of flags.json ? [] : sounds) {
    io.stdout(`${state.padEnd(8)}  ${id}  ${use} (${takes.length} takes)\n`);
    if (comment) io.stdout(`          "${comment}"\n`);
  }
  return 0;
};

const importFile = ({ io, flags, words }: Context): number => {
  const [id, file, ...rest] = words;
  if (!id || !file || rest.length > 0) throw new UsageError('import needs a sound id and a file');
  const root = projectRoot(io);
  chosenSounds(root, [id]);
  const name = importTake(root, id, resolve(io.cwd, file), {
    name: basename(file),
    source: flags.source,
  });
  if (flags.json) print(io, { id, take: name });
  else io.stdout(`${id}: take ${name}\n`);
  return 0;
};

const pick = ({ io, flags, words, deps }: Context): number => {
  const [id, wanted, ...rest] = words;
  if (!id || !wanted || rest.length > 0) throw new UsageError('pick needs a sound id and a take');
  const root = projectRoot(io);
  const [sound] = chosenSounds(root, [id]);
  // A bare number is a seed of the current prompt.
  const bySeed = `${takeStem(deps.model, sound.prompt, sound.seconds)}-${wanted}`;
  const takes = listTakes(root, id);
  const take =
    takes.find(entry => entry.name === wanted) ?? takes.find(entry => entry.name === bySeed);
  if (!take)
    throw new Error(`${id} has no take ${wanted}: ${takes.map(t => t.name).join(', ') || 'none'}`);
  const samples = readTake(take.path);
  const auto = defaultCut(samples, SAMPLE_RATE, sound.loop);
  if (!auto) throw new Error(`take ${take.name} is silent`);
  const length = samples.length / SAMPLE_RATE;
  const cut = {
    from: numberFlag(flags, 'from', auto.from, 0, length),
    to: numberFlag(flags, 'to', auto.to, 0, length),
    fadeIn: numberFlag(flags, 'fade-in', auto.fadeIn, 0, length),
    fadeOut: numberFlag(flags, 'fade-out', auto.fadeOut, 0, length),
    gain: numberFlag(flags, 'gain', auto.gain, -40, 20),
  };
  if (cut.to <= cut.from) throw new UsageError('--to must come after --from');
  const updated = pickTake(root, id, take, cut, !flags.heard);
  if (flags.json) print(io, { id, pick: updated.pick, res: `res://${soundFile(updated)}` });
  else io.stdout(`${id}: ${take.name} -> res://${soundFile(updated)}\n`);
  return 0;
};

const build = ({ io, flags, words }: Context): number => {
  const root = projectRoot(io);
  const picked = chosenSounds(root, words).filter(sound => sound.pick);
  const report = picked.map(sound => ({
    id: sound.id,
    file: soundFile(sound),
    built: buildSound(root, sound),
  }));
  if (flags.json) print(io, report);
  for (const { id, file, built } of flags.json ? [] : report) {
    io.stdout(
      built ? `${id} -> ${file}\n` : `${id}: its take is not on this machine, ${file} kept\n`
    );
  }
  return 0;
};

const install = async (context: Context): Promise<number> => {
  const { deps, env, io } = context;
  checkLicense(context);
  await deps.install(deps.model, env, line => io.stderr(`${line}\n`));
  io.stdout(`${deps.model.title} is installed in ${modelDir(deps.model, env)}\n`);
  return 0;
};

const status = ({ deps: { model }, env, io, flags }: Context): number => {
  const report = {
    model: model.id,
    installed: isModelInstalled(model, env),
    licenseAccepted: isLicenseAccepted(model, env),
    dir: modelDir(model, env),
  };
  if (flags.json) print(io, report);
  else {
    io.stdout(
      `${model.title}: ${report.installed ? `installed in ${report.dir}` : 'not installed'}, ` +
        `license ${report.licenseAccepted ? 'accepted' : 'not accepted'}\n\n${licenseText(model)}`
    );
  }
  return 0;
};

const run = async (argv: readonly string[], io: CliIo, deps: SoundDeps): Promise<number> => {
  const { values: flags, positionals } = parse(argv);
  const [action, ...words] = positionals;
  const allowed = action !== undefined && Object.hasOwn(ACTIONS, action) ? ACTIONS[action] : null;
  if (!allowed) {
    const known = Object.keys(ACTIONS).join(', ');
    throw new UsageError(action ? `unknown action "${action}" (${known})` : `say one of ${known}`);
  }
  const stray = (Object.keys(flags) as Flag[]).find(f => f !== 'json' && !allowed.includes(f));
  if (stray) throw new UsageError(`${action} takes no --${stray}`);
  const context: Context = { io, env: io.env ?? process.env, deps, words, flags };
  switch (action) {
    case 'gen':
      return gen(context);
    case 'list':
      return list(context);
    case 'import':
      return importFile(context);
    case 'pick':
      return pick(context);
    case 'build':
      return build(context);
    case 'install':
      return install(context);
    default:
      return status(context);
  }
};

export const runSoundCli = async (
  argv: readonly string[],
  io: CliIo,
  deps: SoundDeps = DEPS
): Promise<number> => {
  if (argv.includes('--help') || argv.includes('-h')) {
    io.stdout(COMMAND_USAGE.sound);
    return 0;
  }
  try {
    return await run(argv, io, deps);
  } catch (error) {
    io.stderr(`pix3 sound: ${error instanceof Error ? error.message : String(error)}\n`);
    if (error instanceof UsageError) {
      io.stderr(`\n${COMMAND_USAGE.sound}`);
      return 2;
    }
    return error instanceof LicenseError ? LICENSE_EXIT : 1;
  }
};
