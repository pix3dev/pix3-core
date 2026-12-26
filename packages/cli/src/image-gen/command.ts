import { copyFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { basename, dirname, extname, join, relative, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';

import { writeAtomic } from '../fs-util.ts';
import { decodePng, encodePng, type RgbaImage } from '../image/png.ts';
import type { CliIo } from '../io.ts';
import { findProjectRoot } from '../manifest.ts';
import { runSliceCli } from '../slice/command.ts';
import { COMMAND_USAGE } from '../usage.ts';
import { buildRequest, ImageApiError, send, type Drawing, type Reference } from './api.ts';
import { findKey, KEY_ENV } from './keys.ts';
import {
  BACKGROUNDS,
  estimatePrice,
  findModel,
  MODELS,
  PROVIDERS,
  type Background,
  type ImageModel,
  type ImageSize,
} from './models.ts';

/**
 * `pix3 image gen` — a picture from Gemini or OpenAI with the person's own key, for an agent: what
 * the editor's Asset Generator is for a person. The result is a candidate in `.pix3/images/`;
 * `--out` also puts it into the project.
 */

const MAX_IMAGES = 4;
const NO_KEY_EXIT = 3;

/** A wrong command line: printed with the usage, exit 2. */
class UsageError extends Error {}
/** No API key: exit 3. */
class NoKeyError extends Error {}

const FLAGS = {
  ref: { type: 'string', multiple: true },
  bg: { type: 'string' },
  aspect: { type: 'string' },
  size: { type: 'string' },
  quality: { type: 'string' },
  model: { type: 'string' },
  number: { type: 'string', short: 'n' },
  'hard-alpha': { type: 'string' },
  slice: { type: 'boolean' },
  names: { type: 'string' },
  out: { type: 'string' },
  force: { type: 'boolean' },
  dry: { type: 'boolean' },
  json: { type: 'boolean' },
} as const;

const parse = (argv: readonly string[]) => {
  try {
    return parseArgs({ args: [...argv], options: FLAGS, allowPositionals: true });
  } catch (error) {
    throw new UsageError(error instanceof Error ? error.message : String(error));
  }
};
type Flags = ReturnType<typeof parse>['values'];

const slash = (path: string): string => path.split(sep).join('/');
const print = (io: CliIo, value: unknown): void => io.stdout(`${JSON.stringify(value, null, 2)}\n`);
const dollars = (price: number): string => `$${price.toFixed(price < 0.1 ? 3 : 2)}`;

const wholeFlag = (text: string | undefined, name: string, max: number): number | undefined => {
  if (text === undefined) return undefined;
  const value = Number(text);
  if (/^\d+$/.test(text) && value >= 1 && value <= max) return value;
  throw new UsageError(`${name} takes a whole number 1..${max}`);
};

/** The prompt, and the name its files get. */
const readPrompt = (words: readonly string[], cwd: string): { text: string; name: string } => {
  const said = words.join(' ').trim();
  const isFile = words.length === 1 && /\.(prompt|txt|md)$/i.test(said);
  if (isFile && !existsSync(resolve(cwd, said))) throw new UsageError(`no prompt file ${said}`);
  const text = isFile ? readFileSync(resolve(cwd, said), 'utf8').trim() : said;
  if (!text) throw new UsageError('gen needs a prompt, or a .prompt file');
  const from = isFile ? basename(said, extname(said)) : text;
  const slug = from
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .slice(0, 32)
    .replace(/^-|-$/g, '');
  return { text, name: slug || 'image' };
};

const mimeOf = (bytes: Buffer): string | null => {
  if (bytes.toString('latin1', 1, 4) === 'PNG') return 'image/png';
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return 'image/jpeg';
  if (bytes.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  return null;
};

/** A JPEG's size, from its frame header (SOF); null when there is none to read. */
const jpegSize = (bytes: Buffer): { width: number; height: number } | null => {
  let at = 2;
  while (at + 9 <= bytes.length && bytes[at] === 0xff) {
    const marker = bytes[at + 1];
    // C0..CF are frame headers, but for C4 (tables), C8 (reserved) and CC (tables).
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker))
      return { width: bytes.readUInt16BE(at + 7), height: bytes.readUInt16BE(at + 5) };
    at += 2 + bytes.readUInt16BE(at + 2);
  }
  return null;
};

/** `[name=]<file>`; the name the prompt can use is the file's own unless given. */
const readReference = (arg: string, cwd: string): Reference => {
  const eq = arg.indexOf('=');
  const named = eq > 0 && !existsSync(resolve(cwd, arg));
  const file = named ? arg.slice(eq + 1) : arg;
  if (!existsSync(resolve(cwd, file))) throw new UsageError(`no reference ${file}`);
  const bytes = readFileSync(resolve(cwd, file));
  const mime = mimeOf(bytes);
  if (!mime) throw new UsageError(`${file} is not a PNG, JPEG or WebP`);
  return { name: named ? arg.slice(0, eq) : basename(file), mime, bytes };
};

const pickModel = (name: string | undefined, hasKey: (m: ImageModel) => boolean): ImageModel => {
  if (name === undefined) return MODELS.find(hasKey) ?? MODELS[0];
  const model = findModel(name);
  if (model) return model;
  throw new UsageError(`no model "${name}": ${MODELS.map(m => m.alias).join(', ')} (or a full id)`);
};

const pickBackground = (value: string | undefined, model: ImageModel): Background => {
  if (value === undefined) return model.alpha ? 'transparent' : 'auto';
  const background = BACKGROUNDS.find(known => known === value);
  if (!background) throw new UsageError(`--bg takes ${BACKGROUNDS.join(', ')}`);
  if (background === 'transparent' && !model.alpha) {
    const able = MODELS.filter(m => m.alpha).map(m => m.alias);
    throw new UsageError(`${model.id} draws no transparency; --model ${able.join(' | ')} does`);
  }
  return background;
};

const pickSize = (flags: Flags, model: ImageModel): ImageSize => {
  const value = flags.size ?? '1K';
  if (value in model.sizes) return value;
  const [, width, height] = /^(\d+)x(\d+)$/.exec(value) ?? [];
  if (width && model.exactSize) {
    if (flags.aspect) throw new UsageError('--size WxH sets the aspect too: drop --aspect');
    return { width: Number(width), height: Number(height) };
  }
  const takes = [...Object.keys(model.sizes), ...(model.exactSize ? ['WxH'] : [])];
  throw new UsageError(`--size for ${model.id} takes ${takes.join(', ')}`);
};

const readDrawing = (flags: Flags, prompt: string, model: ImageModel, cwd: string): Drawing => {
  const { aspect, quality } = flags;
  if (aspect !== undefined && !/^[1-9]\d*:[1-9]\d*$/.test(aspect))
    throw new UsageError('--aspect takes W:H, like 16:9');
  if (quality !== undefined && !(quality in (model.qualities ?? {})))
    throw new UsageError(
      model.qualities
        ? `--quality takes ${Object.keys(model.qualities).join(', ')}`
        : `${model.id} has no --quality`
    );
  const references = (flags.ref ?? []).map(arg => readReference(arg, cwd));
  if (references.length > model.maxRefs)
    throw new UsageError(`${model.id} takes at most ${model.maxRefs} references`);
  const names = references.map(ref => ref.name);
  const twice = names.find((name, i) => names.indexOf(name) !== i);
  if (twice) throw new UsageError(`two references are called ${twice}: --ref other.png=<file>`);
  const background = pickBackground(flags.bg, model);
  const size = pickSize(flags, model);
  return { model, prompt, references, background, size, aspect, quality };
};

/** Share of clear and of half-clear pixels. */
const measureAlpha = ({ data }: RgbaImage): { clear: number; partial: number } => {
  let clear = 0;
  let partial = 0;
  for (let i = 3; i < data.length; i += 4) {
    if (data[i] === 0) clear++;
    else if (data[i] < 255) partial++;
  }
  const share = (count: number): number => Number(((count * 4) / data.length).toFixed(4));
  return { clear: share(clear), partial: share(partial) };
};

const hardenAlpha = ({ data }: RgbaImage, threshold: number): void => {
  for (let i = 3; i < data.length; i += 4) data[i] = data[i] >= threshold ? 255 : 0;
};

interface SavedImage {
  readonly file: string;
  readonly mime: string;
  /** Null for what the CLI cannot decode (a JPEG). */
  readonly width: number | null;
  readonly height: number | null;
  readonly alpha: { readonly clear: number; readonly partial: number } | null;
  readonly seconds: number;
}

/** Draw one, save it with its record. The bytes are paid for: they are saved whatever they are. */
const drawOne = async (
  drawing: Drawing,
  key: string,
  env: NodeJS.ProcessEnv,
  stem: string,
  threshold: number | undefined,
  warn: (text: string) => void
): Promise<SavedImage> => {
  const { model, background } = drawing;
  const started = Date.now();
  const drawn = await send(model.provider, buildRequest(drawing), key, env);
  const seconds = Math.round((Date.now() - started) / 100) / 10;
  let { bytes } = drawn;
  let pixels: RgbaImage | null = null;
  if (mimeOf(bytes) === 'image/png') {
    try {
      pixels = decodePng(bytes);
    } catch (error) {
      warn(`the PNG was saved but not read: ${(error as Error).message}`);
    }
  }
  if (threshold !== undefined) {
    if (pixels) {
      hardenAlpha(pixels, threshold);
      bytes = encodePng(pixels);
    } else warn('--hard-alpha was skipped: the picture is not a readable PNG');
  }
  const alpha = pixels && measureAlpha(pixels);
  if (background === 'transparent' && !alpha?.clear)
    warn('asked for a transparent background, got an opaque picture');
  const mime = mimeOf(bytes) ?? drawn.mime;
  const file = `${stem}.${mime === 'image/jpeg' ? 'jpg' : mime === 'image/webp' ? 'webp' : 'png'}`;
  writeAtomic(file, bytes);
  const { references, size, prompt, aspect, quality } = drawing;
  const record = {
    prompt,
    model: model.id,
    references: references.map(ref => ref.name),
    background,
    size: typeof size === 'string' ? size : `${size.width}x${size.height}`,
    aspect,
    quality,
    hardAlpha: threshold,
    created: new Date(started).toISOString(),
    seconds,
    usage: drawn.usage,
  };
  writeAtomic(`${stem}.json`, `${JSON.stringify(record, null, 2)}\n`);
  const known = pixels ?? (mime === 'image/jpeg' ? jpegSize(bytes) : null);
  const { width = null, height = null } = known ?? {};
  return { file, mime, width, height, alpha, seconds };
};

const stamp = (): string => new Date().toISOString().replace(/\D/g, '').slice(0, 14);

const gen = async (io: CliIo, flags: Flags, words: readonly string[]): Promise<number> => {
  const env = io.env ?? process.env;
  const project = findProjectRoot(io.cwd);
  const { text, name } = readPrompt(words, io.cwd);
  const count = wholeFlag(flags.number, '-n', MAX_IMAGES) ?? 1;
  const threshold = wholeFlag(flags['hard-alpha'], '--hard-alpha', 255);
  const model = pickModel(flags.model, m => findKey(m.provider, env, project) !== null);
  const drawing = readDrawing(flags, text, model, io.cwd);
  const { out, slice, names } = flags;
  if (names !== undefined && !slice) throw new UsageError('--names goes with --slice');
  if (out !== undefined && count > 1)
    throw new UsageError('--out takes one picture: drop -n, or look first and copy the good one');
  if (out !== undefined && !slice) {
    if (!/\.(png|jpe?g|webp)$/i.test(out)) throw new UsageError('--out must be an image file');
    if (existsSync(resolve(io.cwd, out)) && !flags.force)
      throw new Error(`${out} exists; --force replaces it`);
  }

  const price = estimatePrice(model, drawing.size, drawing.quality) * count;
  const refs = drawing.references.map(ref => ref.name).join(', ') || 'none';
  const log = (line: string): void => io.stderr(`${line}\n`);
  log(`${model.id}, background ${drawing.background}, references: ${refs}`);
  log(
    `${count} image${count > 1 ? 's' : ''}, about ${dollars(price)}${flags.dry ? '; --dry, nothing sent' : ''}`
  );
  if (flags.dry) {
    if (flags.json) print(io, { model: model.id, prompt: text, price, images: [] });
    else io.stdout(`${text}\n`);
    return 0;
  }
  const found = findKey(model.provider, env, project);
  if (!found) {
    throw new NoKeyError(
      `no ${model.provider} API key on this machine, nothing was sent. The person adds one: in the\n` +
        `editor (Window -> Asset Generator, the key icon) or as ${KEY_ENV[model.provider]} in the environment.\n` +
        'An agent: do not ask for the key in the chat; without one draw an SVG or use a placeholder.'
    );
  }

  const warnings: string[] = [];
  const warn = (warning: string): void => {
    warnings.push(warning);
    log(`warning: ${warning}`);
  };
  const shown = (path: string): string => slash(relative(io.cwd, path));
  const res = (path: string): string | null => {
    const root = findProjectRoot(dirname(path));
    return root ? `res://${slash(relative(root, path))}` : null;
  };
  const base = join(project ?? io.cwd, '.pix3', 'images', `${name}-${stamp()}`);
  /**
   * Copy a saved picture to `--out`. The provider picks the format of an opaque picture, so the
   * name follows the bytes; null when that name is taken.
   */
  const putInto = (saved: SavedImage, wanted: string): string | null => {
    const same = extname(wanted).toLowerCase().replace('jpeg', 'jpg') === extname(saved.file);
    const target = same ? wanted : wanted.replace(/\.\w+$/, extname(saved.file));
    if (!same) warn(`the picture came as ${saved.mime}: --out is ${shown(target)}`);
    if (!same && existsSync(target) && !flags.force) {
      warn(`${shown(target)} exists, left alone; --force replaces it`);
      return null;
    }
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(saved.file, target);
    return target;
  };
  const images: { file: string; out: string | null; res: string | null }[] = [];
  let failed = false;
  for (let i = 1; i <= count; i++) {
    let saved: SavedImage;
    try {
      const stem = count > 1 ? `${base}-${i}` : base;
      saved = await drawOne(drawing, found.key, env, stem, threshold, warn);
    } catch (error) {
      if (!(error instanceof ImageApiError)) throw error;
      // The pictures before this one are paid for: they are still reported.
      log(`pix3 image: ${error.message}`);
      failed = true;
      break;
    }
    const target = out !== undefined && !slice ? putInto(saved, resolve(io.cwd, out)) : null;
    if (target === null && out !== undefined && !slice) failed = true;
    images.push({
      ...saved,
      file: shown(saved.file),
      out: target && shown(target),
      res: target && res(target),
    });
    const { width, height, alpha, seconds } = saved;
    const size = width === null ? saved.mime : `${width}x${height}`;
    const clear = alpha ? `, ${Math.round(alpha.clear * 100)}% clear` : '';
    if (!flags.json) io.stdout(`${shown(saved.file)}  ${size}${clear}, ${seconds} s\n`);
    if (!flags.json && target) io.stdout(`  -> ${res(target) ?? shown(target)}\n`);
  }

  const frames: unknown[] = [];
  for (const image of slice ? images : []) {
    let printed = '';
    const args = [image.file, '--blobs', ...(flags.force ? ['--force'] : [])];
    if (names !== undefined) args.push('--names', names);
    if (out !== undefined) args.push('--out', out);
    if (flags.json) args.push('--json');
    const code = runSliceCli(args, { ...io, stdout: part => void (printed += part) });
    if (code !== 0) {
      log(`the sheet is kept: cut it with pix3 slice ${image.file}`);
      failed = true;
    } else if (flags.json) frames.push(JSON.parse(printed));
    else io.stdout(printed);
  }
  if (flags.json)
    print(io, {
      model: model.id,
      price,
      images,
      ...(slice ? { slices: frames } : {}),
      warnings,
    });
  return failed ? 1 : 0;
};

const status = (io: CliIo, flags: Flags, words: readonly string[]): number => {
  if (words.length > 0) throw new UsageError('status takes no arguments');
  const project = findProjectRoot(io.cwd);
  const keys = PROVIDERS.map(provider => ({
    provider,
    key: findKey(provider, io.env ?? process.env, project)?.source ?? null,
  }));
  const models = MODELS.map(
    ({ id, alias, provider, alpha, maxRefs, sizes, exactSize, qualities }) => ({
      id,
      alias,
      provider,
      transparent: alpha,
      maxReferences: maxRefs,
      prices: sizes,
      exactSize,
      qualities: Object.keys(qualities ?? {}),
    })
  );
  if (flags.json) {
    print(io, { keys, models });
    return 0;
  }
  for (const { provider, key } of keys)
    io.stdout(`${provider.padEnd(7)} ${key ? `key from ${key}` : 'no key'}\n`);
  io.stdout('\nPrices are about, per image (2026-12-25; OpenAI at medium quality):\n');
  for (const { id, alias, transparent, prices } of models) {
    const list = Object.entries(prices).map(([size, price]) => `${size} ${dollars(price)}`);
    io.stdout(
      `${alias.padEnd(9)} ${id.padEnd(28)} ${transparent ? 'alpha' : '     '}  ${list.join('  ')}\n`
    );
  }
  return 0;
};

const run = async (argv: readonly string[], io: CliIo): Promise<number> => {
  const { values: flags, positionals } = parse(argv);
  const [action, ...words] = positionals;
  if (action === 'gen') return gen(io, flags, words);
  if (action !== 'status') throw new UsageError('say what to do: gen or status');
  const extra = Object.keys(flags).find(flag => flag !== 'json');
  if (extra) throw new UsageError(`status takes no --${extra}`);
  return status(io, flags, words);
};

export const runImageCli = async (argv: readonly string[], io: CliIo): Promise<number> => {
  if (argv.includes('--help') || argv.includes('-h')) {
    io.stdout(COMMAND_USAGE.image);
    return 0;
  }
  try {
    return await run(argv, io);
  } catch (error) {
    io.stderr(`pix3 image: ${error instanceof Error ? error.message : String(error)}\n`);
    if (error instanceof UsageError) {
      io.stderr(`\n${COMMAND_USAGE.image}`);
      return 2;
    }
    return error instanceof NoKeyError ? NO_KEY_EXIT : 1;
  }
};
