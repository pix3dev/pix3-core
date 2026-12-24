import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';

import { readTextOrNull, sha256Hex, writeAtomic } from '../fs-util.ts';
import type { CliIo } from '../io.ts';
import { findProjectRoot } from '../manifest.ts';
import { encodeWav16 } from '../sfx/synth.ts';
import { COMMAND_USAGE } from '../usage.ts';
import { SOUND_MODEL, type SoundModel } from './catalog.ts';
import { openGenerator, SAMPLE_RATE, type SoundGenerator } from './generator.ts';
import { polish } from './polish.ts';
import {
  acceptLicense,
  downloadBytes,
  ensureInstalled,
  isLicenseAccepted,
  isModelInstalled,
  modelDir,
} from './store.ts';

/**
 * `pix3 sound` — sound effects from a local model. A take is kept raw in `.pix3/sounds/takes/`
 * with what made it; `--out` turns one into the file the game plays.
 */

const TAKES_DIR = '.pix3/sounds/takes';
const MAX_SECONDS = 30;
const MAX_TAKES = 16;
const LICENSE_EXIT = 3;

interface SoundArgs {
  readonly action: 'gen' | 'install' | 'status';
  readonly prompt: string;
  readonly seconds: number;
  readonly takes: number;
  readonly seed: number;
  readonly out?: string;
  readonly acceptLicense: boolean;
  readonly json: boolean;
}

const VALUE_FLAGS = ['--seconds', '--takes', '--seed', '--out'];

const parseSoundArgs = (argv: readonly string[]): SoundArgs | { readonly error: string } => {
  const values = new Map<string, string>();
  const words: string[] = [];
  let accept = false;
  let json = false;
  for (let i = 0; i < argv.length; i++) {
    const [flag, inline] = argv[i].startsWith('--') ? argv[i].split(/=(.*)/s, 2) : [argv[i]];
    if (flag === '--json') json = true;
    else if (flag === '--accept-license') accept = true;
    else if (VALUE_FLAGS.includes(flag)) {
      const value = inline ?? argv[++i];
      if (value === undefined || value.startsWith('--')) return { error: `${flag} needs a value` };
      values.set(flag, value);
    } else if (flag.startsWith('-')) return { error: `unknown option ${flag}` };
    else words.push(argv[i]);
  }
  const [action, ...rest] = words;
  if (action !== 'gen' && action !== 'install' && action !== 'status')
    return { error: action ? `unknown action "${action}"` : 'say gen, install or status' };
  const prompt = rest.join(' ').trim();
  if (action === 'gen' && !prompt) return { error: 'gen needs a prompt' };
  if (action !== 'gen' && prompt) return { error: `${action} takes no "${prompt}"` };
  const whole = (flag: string, fallback: number, min: number, max: number): number | null => {
    const value = Number(values.get(flag) ?? fallback);
    return Number.isInteger(value) && value >= min && value <= max ? value : null;
  };
  // Whole seconds only: the model turns fractional lengths into noise.
  const seconds = whole('--seconds', 2, 1, MAX_SECONDS);
  if (seconds === null) return { error: `--seconds takes a whole number 1..${MAX_SECONDS}` };
  const out = values.get('--out');
  const takes = whole('--takes', out === undefined ? 4 : 1, 1, MAX_TAKES);
  if (takes === null) return { error: `--takes takes a whole number 1..${MAX_TAKES}` };
  const seed = whole('--seed', 1, 0, 0xffffffff - MAX_TAKES);
  if (seed === null) return { error: '--seed takes a whole number from 0' };
  if (out !== undefined && !/\.wav$/i.test(out)) return { error: '--out must end in .wav' };
  if (out !== undefined && takes > 1)
    return { error: '--out finishes one take: drop --takes, and say which with --seed' };
  return { action, prompt, seconds, takes, seed, out, acceptLicense: accept, json };
};

const slash = (path: string): string => path.split(sep).join('/');

/** Same prompt, length and model: the same name, so a take is found again without an index. */
const takeStem = (model: SoundModel, prompt: string, seconds: number): string => {
  const words = prompt
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .slice(0, 40)
    .replace(/^-|-$/g, '');
  const id = sha256Hex(JSON.stringify([model.id, prompt, seconds])).slice(0, 8);
  return words ? `${words}-${id}` : id;
};

/** The samples of a take this command wrote (16-bit mono, 44-byte header). */
const readTake = (path: string): Float32Array => {
  const bytes = readFileSync(path);
  return Float32Array.from({ length: (bytes.length - 44) >> 1 }, (_, i) => {
    return bytes.readInt16LE(44 + i * 2) / 0x8000;
  });
};

export interface SoundDeps {
  readonly model: SoundModel;
  readonly install: typeof ensureInstalled;
  readonly open: (model: SoundModel, env: NodeJS.ProcessEnv) => Promise<SoundGenerator>;
}

const DEPS: SoundDeps = { model: SOUND_MODEL, install: ensureInstalled, open: openGenerator };

const licenseText = (model: SoundModel): string =>
  `${model.title} — ${model.license.name}\n${model.license.url}\n\n${model.license.notice}\n`;

const generateTakes = async (args: SoundArgs, io: CliIo, deps: SoundDeps): Promise<number> => {
  const env = io.env ?? process.env;
  const root = findProjectRoot(io.cwd) ?? io.cwd;
  const stem = takeStem(deps.model, args.prompt, args.seconds);
  const takes = Array.from({ length: args.takes }, (_, i) => {
    const path = join(root, ...TAKES_DIR.split('/'), `${stem}-${args.seed + i}.wav`);
    // The sidecar is written after the sound: with it, the take is whole.
    return { seed: args.seed + i, path, reused: readTextOrNull(`${path}.json`) !== null };
  });
  const missing = takes.filter(take => !take.reused);
  if (missing.length > 0) {
    await deps.install(deps.model, env, line => io.stderr(`${line}\n`));
    const generator = await deps.open(deps.model, env);
    try {
      for (const take of missing) {
        const startedAt = performance.now();
        const samples = await generator.generate(args.prompt, args.seconds, take.seed);
        mkdirSync(dirname(take.path), { recursive: true });
        writeAtomic(take.path, encodeWav16(samples, SAMPLE_RATE));
        const { prompt, seconds } = args;
        writeAtomic(
          `${take.path}.json`,
          `${JSON.stringify({ model: deps.model.id, prompt, seconds, seed: take.seed }, null, 2)}\n`
        );
        const took = ((performance.now() - startedAt) / 1000).toFixed(1);
        io.stderr(`seed ${take.seed}: ${took} s\n`);
      }
    } finally {
      await generator.close();
    }
  }
  const shown = (path: string): string => slash(relative(io.cwd, path));
  let out: { path: string; res: string | null; durationMs: number; bytes: number } | null = null;
  if (args.out !== undefined) {
    const samples = polish(readTake(takes[0].path), SAMPLE_RATE);
    if (samples === null) {
      io.stderr(`pix3 sound: take ${args.seed} is silent; try another --seed or prompt\n`);
      return 1;
    }
    const target = resolve(io.cwd, args.out);
    const wav = encodeWav16(samples, SAMPLE_RATE);
    writeAtomic(target, wav);
    const project = findProjectRoot(dirname(target));
    out = {
      path: shown(target),
      res: project ? `res://${slash(relative(project, target))}` : null,
      durationMs: Math.round((samples.length / SAMPLE_RATE) * 1000),
      bytes: wav.byteLength,
    };
  }
  if (args.json) {
    const report = {
      model: deps.model.id,
      prompt: args.prompt,
      seconds: args.seconds,
      takes: takes.map(take => ({ ...take, path: shown(take.path) })),
      out,
    };
    io.stdout(`${JSON.stringify(report, null, 2)}\n`);
  } else if (out) {
    io.stdout(`wrote ${out.path}  ${out.durationMs} ms, ${(out.bytes / 1024).toFixed(1)} KiB\n`);
    if (out.res) io.stdout(`  use it as ${out.res}\n`);
  } else {
    for (const take of takes) io.stdout(`seed ${take.seed}  ${shown(take.path)}\n`);
    io.stdout('Finish one: repeat the command with its --seed and --out audio/<name>.wav\n');
  }
  return 0;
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
  const args = parseSoundArgs(argv);
  if ('error' in args) {
    io.stderr(`pix3 sound: ${args.error}\n\n${COMMAND_USAGE.sound}`);
    return 2;
  }
  const { model } = deps;
  const env = io.env ?? process.env;
  if (args.action === 'status') {
    const status = {
      model: model.id,
      installed: isModelInstalled(model, env),
      licenseAccepted: isLicenseAccepted(model, env),
      dir: modelDir(model, env),
    };
    if (args.json) io.stdout(`${JSON.stringify(status, null, 2)}\n`);
    else {
      io.stdout(
        `${model.title}: ${status.installed ? `installed in ${status.dir}` : 'not installed'}, ` +
          `license ${status.licenseAccepted ? 'accepted' : 'not accepted'}\n\n${licenseText(model)}`
      );
    }
    return 0;
  }
  if (!isLicenseAccepted(model, env)) {
    if (!args.acceptLicense) {
      const size = (downloadBytes(model) / 1e9).toFixed(1);
      io.stderr(
        `pix3 sound: the model (a ${size} GB download, once) has a license of its own.\n\n` +
          `${licenseText(model)}\n` +
          'If you agree, repeat the command with --accept-license. An agent: show this to the\n' +
          'person you work for and add the flag only on their yes.\n'
      );
      return LICENSE_EXIT;
    }
    acceptLicense(model, env);
  }
  try {
    if (args.action === 'gen') return await generateTakes(args, io, deps);
    await deps.install(model, env, line => io.stderr(`${line}\n`));
    io.stdout(`${model.title} is installed in ${modelDir(model, env)}\n`);
    return 0;
  } catch (error) {
    io.stderr(`pix3 sound: ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
};
