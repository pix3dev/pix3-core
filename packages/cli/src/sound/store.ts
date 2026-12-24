import { createHash } from 'node:crypto';
import {
  closeSync,
  createReadStream,
  createWriteStream,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  statfsSync,
  statSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import { join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGunzip } from 'node:zlib';

import { pix3Home } from '../editor/paths.ts';
import { readTextOrNull, writeAtomic } from '../fs-util.ts';
import { ONNX_RUNTIME, SOUND_PLATFORMS, type NpmTarball, type SoundModel } from './catalog.ts';
import { useIntegerMatMul } from './onnx-patch.ts';
import { untarSelected } from './untar.ts';

/**
 * `~/.pix3/sound/`, shared by every project: the model's files, ONNX Runtime for this platform and
 * the accepted license. A folder counts as installed once its `installed.json` is there — written
 * last, after every checksum — so an interrupted install is continued, never used.
 */

export type Log = (line: string) => void;

const soundHome = (env: NodeJS.ProcessEnv): string => join(pix3Home(env), 'sound');
export const modelDir = (model: SoundModel, env: NodeJS.ProcessEnv): string =>
  join(soundHome(env), 'models', model.id);
const runtimeDir = (env: NodeJS.ProcessEnv): string =>
  join(
    soundHome(env),
    `onnxruntime-${ONNX_RUNTIME[0].version}-${process.platform}-${process.arch}`
  );
/** The folder `createRequire` resolves `onnxruntime-node` from. */
export const runtimeRequireBase = (env: NodeJS.ProcessEnv): string =>
  join(runtimeDir(env), 'package.json');

const MARKER = 'installed.json';
const licensePath = (model: SoundModel, env: NodeJS.ProcessEnv): string =>
  join(soundHome(env), 'licenses', `${model.id}.json`);

export const isModelInstalled = (model: SoundModel, env: NodeJS.ProcessEnv): boolean =>
  existsSync(join(modelDir(model, env), MARKER)) && existsSync(join(runtimeDir(env), MARKER));

export const isLicenseAccepted = (model: SoundModel, env: NodeJS.ProcessEnv): boolean =>
  readTextOrNull(licensePath(model, env)) !== null;

export const acceptLicense = (model: SoundModel, env: NodeJS.ProcessEnv): void =>
  writeAtomic(
    licensePath(model, env),
    `${JSON.stringify({ license: model.license.name, url: model.license.url, acceptedAt: new Date().toISOString() }, null, 2)}\n`
  );

export const downloadBytes = (model: SoundModel): number =>
  model.files.reduce((sum, file) => sum + file.bytes, 0);

const megabytes = (bytes: number): string => `${Math.round(bytes / 1e6)} MB`;

const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
};

/** One install at a time on a machine; a lock whose process died is taken over. */
const withInstallLock = async (home: string, body: () => Promise<void>): Promise<void> => {
  mkdirSync(home, { recursive: true });
  const lock = join(home, 'install.lock');
  const take = (): void => {
    const fd = openSync(lock, 'wx');
    writeSync(fd, String(process.pid));
    closeSync(fd);
  };
  try {
    take();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    const holder = Number(readTextOrNull(lock));
    if (holder > 0 && isAlive(holder))
      throw new Error(`another pix3 (pid ${holder}) is downloading the sound model; wait for it`);
    rmSync(lock, { force: true });
    take();
  }
  try {
    await body();
  } finally {
    rmSync(lock, { force: true });
  }
};

const fetchOk = async (url: string, headers: Record<string, string> = {}): Promise<Response> => {
  let response: Response;
  try {
    response = await fetch(url, { headers });
  } catch (error) {
    const cause = error instanceof Error && error.cause instanceof Error ? error.cause : error;
    throw new Error(
      `cannot download ${url}: ${cause instanceof Error ? cause.message : String(cause)}`
    );
  }
  if (!response.ok || !response.body)
    throw new Error(`cannot download ${url}: HTTP ${response.status}`);
  return response;
};

const sha256OfFile = async (path: string): Promise<string> => {
  const hash = createHash('sha256');
  await pipeline(createReadStream(path), hash);
  return hash.digest('hex');
};

/** Download to `<path>.part` (continued when it is there), check the hash, then rename. */
const downloadFile = async (
  url: string,
  path: string,
  expected: { readonly bytes: number; readonly sha256: string },
  log: Log
): Promise<void> => {
  const part = `${path}.part`;
  let have = existsSync(part) ? statSync(part).size : 0;
  if (have > expected.bytes) have = 0;
  if (have < expected.bytes) {
    const response = await fetchOk(url, have > 0 ? { range: `bytes=${have}-` } : {});
    if (response.status !== 206) have = 0; // the server sent the whole file
    let next = Math.floor((have / expected.bytes) * 4) + 1;
    const progress = new Transform({
      transform(chunk: Buffer, _encoding, done) {
        have += chunk.length;
        for (; next < 4 && have >= (expected.bytes * next) / 4; next++) log(`    ${next * 25}%`);
        done(null, chunk);
      },
    });
    await pipeline(
      Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0]),
      progress,
      createWriteStream(part, { flags: have > 0 ? 'a' : 'w' })
    );
  }
  const actual = await sha256OfFile(part);
  if (actual !== expected.sha256) {
    rmSync(part, { force: true });
    throw new Error(`${url} has the wrong checksum (${actual}); run the command again`);
  }
  renameSync(part, path);
};

const accelerate = (path: string): void => {
  const { parts, nodes } = useIntegerMatMul(readFileSync(path));
  if (nodes === 0) throw new Error(`${path} has no MatMulNBits nodes`);
  const temp = `${path}.tmp`;
  const fd = openSync(temp, 'w');
  try {
    for (const part of parts)
      for (let at = 0; at < part.length; ) at += writeSync(fd, part, at, part.length - at);
  } finally {
    closeSync(fd);
  }
  renameSync(temp, path);
};

const installModel = async (model: SoundModel, env: NodeJS.ProcessEnv, log: Log): Promise<void> => {
  const dir = modelDir(model, env);
  if (existsSync(join(dir, MARKER))) return;
  mkdirSync(dir, { recursive: true });
  const missing = model.files.filter(file => !existsSync(join(dir, file.name)));
  const needed = missing.reduce((sum, file) => sum + file.bytes, 0) + 700e6; // + the runtime, a temp copy
  const disk = statfsSync(dir);
  if (disk.bavail * disk.bsize < needed)
    throw new Error(`${dir} needs ${megabytes(needed)} of free disk space`);
  const host = (env.HF_ENDPOINT || 'https://huggingface.co').replace(/\/+$/, '');
  for (const file of missing) {
    log(`  ${file.name} (${megabytes(file.bytes)})`);
    await downloadFile(`${host}/${model.repoPath}/${file.name}`, join(dir, file.name), file, log);
  }
  // Setting the attribute twice (a crash before the marker) would repeat it: redo from a checksum.
  const accelerated = join(dir, model.acceleratedFile);
  const original = model.files.find(file => file.name === model.acceleratedFile);
  if (original && (await sha256OfFile(accelerated)) === original.sha256) accelerate(accelerated);
  writeFileSync(join(dir, MARKER), `${JSON.stringify({ id: model.id }, null, 2)}\n`);
};

/** Of ONNX Runtime's tarballs: the JS, the license and this platform's binaries. */
const runtimeFile = (name: string): boolean =>
  /^package\/(package\.json|LICENSE[^/]*|dist\/(?!.*\.(map|d\.ts)$).+)$/.test(name) ||
  name.startsWith(`package/bin/napi-v6/${process.platform}/${process.arch}/`);

const installTarball = async (
  tarball: NpmTarball,
  into: string,
  env: NodeJS.ProcessEnv
): Promise<void> => {
  const registry = (env.npm_config_registry || 'https://registry.npmjs.org').replace(/\/+$/, '');
  const response = await fetchOk(`${registry}/${tarball.path}`);
  const hash = createHash('sha512');
  const tee = new Transform({
    transform(chunk: Buffer, _encoding, done) {
      hash.update(chunk);
      done(null, chunk);
    },
  });
  const dir = join(into, 'node_modules', tarball.name);
  await pipeline(
    Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0]),
    tee,
    createGunzip(),
    async tar => {
      await untarSelected(tar as AsyncIterable<Uint8Array>, name =>
        runtimeFile(name) && !name.split('/').includes('..')
          ? join(dir, ...name.split('/').slice(1))
          : null
      );
    }
  );
  if (hash.digest('base64') !== tarball.sha512)
    throw new Error(`${tarball.name} has the wrong checksum; run the command again`);
};

const installRuntime = async (env: NodeJS.ProcessEnv, log: Log): Promise<void> => {
  const dir = runtimeDir(env);
  if (existsSync(join(dir, MARKER))) return;
  log(`  ONNX Runtime ${ONNX_RUNTIME[0].version} for ${process.platform}/${process.arch}`);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'package.json'), '{ "private": true }\n');
  for (const tarball of ONNX_RUNTIME) await installTarball(tarball, dir, env);
  writeFileSync(join(dir, MARKER), '{}\n');
};

/** Whatever is missing of the model and its runtime; no network when both are there. */
export const ensureInstalled = async (
  model: SoundModel,
  env: NodeJS.ProcessEnv,
  log: Log
): Promise<void> => {
  if (isModelInstalled(model, env)) return;
  const platform = `${process.platform}/${process.arch}`;
  if (!SOUND_PLATFORMS.includes(platform))
    throw new Error(`no sound generation on ${platform} (only ${SOUND_PLATFORMS.join(', ')})`);
  await withInstallLock(soundHome(env), async () => {
    log(`Downloading ${model.title} once for all projects, into ${soundHome(env)}:`);
    await installRuntime(env, log);
    await installModel(model, env, log);
  });
};
