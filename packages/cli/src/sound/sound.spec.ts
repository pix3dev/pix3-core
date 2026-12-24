// @vitest-environment node
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { SOUND_MODEL, type SoundModel } from './catalog.ts';
import { runSoundCli, type SoundDeps } from './command.ts';
import { decodeWindows, frameCount, noiseSchedule, seededNoise } from './generator.ts';
import { lengthDelimited, useIntegerMatMul, varint } from './onnx-patch.ts';
import { polish } from './polish.ts';
import { acceptLicense, ensureInstalled, isModelInstalled, modelDir } from './store.ts';
import { untarSelected } from './untar.ts';

const scratch = mkdtempSync(join(tmpdir(), 'pix3-sound-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
let count = 0;
const freshDir = (): string => {
  const dir = join(scratch, String(count++));
  mkdirSync(dir, { recursive: true });
  return dir;
};

const node = (opType: string): Buffer =>
  Buffer.concat(
    lengthDelimited(1, [
      ...lengthDelimited(1, [Buffer.from('input')]),
      ...lengthDelimited(4, [Buffer.from(opType)]),
    ])
  );
const onnx = (...nodes: Buffer[]): Buffer =>
  Buffer.concat([
    Buffer.from([8, 10]), // ir_version
    ...lengthDelimited(7, [...nodes, ...lengthDelimited(5, [Buffer.alloc(300, 7)])]),
    ...lengthDelimited(8, [Buffer.from([16, 21])]),
  ]);

describe('useIntegerMatMul', () => {
  it('adds accuracy_level = 4 to the MatMulNBits nodes and nothing else', () => {
    const add = node('Add');
    const { parts, nodes } = useIntegerMatMul(onnx(add, node('MatMulNBits')));
    expect(nodes).toBe(1);
    // AttributeProto by hand: name (1), i = 4 (3), type = INT (20), as NodeProto.attribute (5).
    const attribute = Buffer.from(
      `2a15${'0a0e'}${Buffer.from('accuracy_level').toString('hex')}1804a00102`,
      'hex'
    );
    const matMul = Buffer.concat(
      lengthDelimited(1, [
        ...lengthDelimited(1, [Buffer.from('input')]),
        ...lengthDelimited(4, [Buffer.from('MatMulNBits')]),
        attribute,
      ])
    );
    expect(Buffer.concat(parts).equals(onnx(add, matMul))).toBe(true);
  });

  it('refuses a truncated file', () => {
    expect(() => useIntegerMatMul(onnx(node('Add')).subarray(0, 60))).toThrow('truncated');
  });

  it('writes varints past 32 bits', () => {
    expect(varint(300)).toEqual(Buffer.from([0xac, 0x02]));
    expect(varint(2 ** 35)).toEqual(Buffer.from([0x80, 0x80, 0x80, 0x80, 0x80, 0x01]));
  });
});

const tarEntry = (name: string, body: Buffer): Buffer => {
  const header = Buffer.alloc(512);
  header.write(name, 0);
  header.write(body.length.toString(8).padStart(11, '0'), 124);
  header.write('0', 156);
  return Buffer.concat([header, body, Buffer.alloc((512 - (body.length % 512)) % 512)]);
};

describe('untarSelected', () => {
  it('writes only the wanted files, whatever the chunk size', async () => {
    const big = Buffer.from(Array.from({ length: 1500 }, (_, i) => i % 251));
    const tar = Buffer.concat([
      tarEntry('package/skip.bin', big),
      tarEntry('package/keep.bin', big),
      tarEntry('package/empty', Buffer.alloc(0)),
      Buffer.alloc(1024),
    ]);
    for (const size of [1, 700, tar.length]) {
      const dir = freshDir();
      const chunks = async function* (): AsyncGenerator<Buffer> {
        for (let at = 0; at < tar.length; at += size) yield tar.subarray(at, at + size);
      };
      await untarSelected(chunks(), name =>
        name.includes('skip') ? null : join(dir, name.replace('package/', ''))
      );
      expect(readFileSync(join(dir, 'keep.bin')).equals(big)).toBe(true);
      expect(readFileSync(join(dir, 'empty')).length).toBe(0);
      expect(existsSync(join(dir, 'skip.bin'))).toBe(false);
    }
  });
});

describe('the sampler around the model', () => {
  it('pads the length with headroom to an even number of frames', () => {
    expect(frameCount(2)).toBe(88);
    expect(frameCount(1)).toBe(76);
  });

  it('goes from pure noise to none', () => {
    const levels = noiseSchedule(8);
    expect(levels).toHaveLength(9);
    expect([levels[0], levels[8]]).toEqual([1, 0]);
    expect(levels[4]).toBeCloseTo(1 / (1 + Math.exp(-2.1)), 6);
    expect(levels.every((level, i) => i === 0 || level < levels[i - 1])).toBe(true);
  });

  it('draws standard normal noise, the same for the same seed', () => {
    const noise = seededNoise(7)(20000);
    const mean = noise.reduce((sum, value) => sum + value, 0) / noise.length;
    const variance = noise.reduce((sum, value) => sum + value * value, 0) / noise.length;
    expect(Math.abs(mean)).toBeLessThan(0.03);
    expect(Math.abs(variance - 1)).toBeLessThan(0.05);
    expect(seededNoise(7)(4)).toEqual(noise.slice(0, 4));
    expect(seededNoise(8)(4)).not.toEqual(noise.slice(0, 4));
  });

  it('covers every frame once with windows of 128', () => {
    for (const frames of [76, 128, 130, 224, 388]) {
      const windows = decodeWindows(frames);
      let next = 0;
      for (const window of windows) {
        expect(window.keepFrom).toBe(next);
        expect(window.keepFrom).toBeGreaterThanOrEqual(window.start);
        expect(window.keepTo).toBeLessThanOrEqual(window.start + window.length);
        next = window.keepTo;
      }
      expect(next).toBe(frames);
    }
  });
});

describe('polish', () => {
  it('cuts the silence, levels the peak and ends at zero', () => {
    const rate = 1000;
    const take = new Float32Array(2000);
    for (let i = 500; i < 900; i++) take[i] = i % 2 ? 0.2 : -0.2;
    const out = polish(take, rate);
    expect(out).not.toBeNull();
    expect(out?.length).toBe(5 + 400 + 20);
    expect(Math.max(...(out ?? []))).toBeCloseTo(0.891, 3);
    expect(Math.abs(out?.at(-1) ?? 1)).toBe(0);
  });

  it('says a silent take is silent', () => {
    expect(polish(new Float32Array(100), 1000)).toBeNull();
  });
});

describe('installing', () => {
  const files = new Map<string, Buffer>([
    ['tokenizer.json', Buffer.from('{}')],
    ['dit.onnx', onnx(node('MatMulNBits'))],
  ]);
  const model: SoundModel = {
    ...SOUND_MODEL,
    id: 'tiny',
    repoPath: 'repo',
    files: [...files].map(([name, body]) => ({
      name,
      bytes: body.length,
      sha256: createHash('sha256').update(body).digest('hex'),
    })),
  };
  let server: Server;
  let requests: { url: string; range?: string }[] = [];
  let corrupt = false;
  let base = '';
  beforeAll(async () => {
    server = createServer((req, res) => {
      const range = req.headers.range;
      requests.push({ url: req.url ?? '', range });
      const body = files.get(req.url?.split('/').pop() ?? '');
      if (!body) return void res.writeHead(404).end();
      const from = Number(/bytes=(\d+)-/.exec(range ?? '')?.[1] ?? 0);
      res.writeHead(range ? 206 : 200);
      res.end(corrupt ? Buffer.alloc(body.length - from) : body.subarray(from));
    });
    await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => void server.close());
  beforeEach(() => {
    requests = [];
    corrupt = false;
  });
  /** A home whose ONNX Runtime is already there: only the model is fetched. */
  const home = (): NodeJS.ProcessEnv => {
    const dir = freshDir();
    const runtime = join(dir, 'sound', `onnxruntime-1.31.1-${process.platform}-${process.arch}`);
    mkdirSync(runtime, { recursive: true });
    writeFileSync(join(runtime, 'installed.json'), '{}');
    return { PIX3_HOME: dir, HF_ENDPOINT: base };
  };

  it('downloads, continues a part, checks and accelerates; then stays off the network', async () => {
    const env = home();
    const dir = modelDir(model, env);
    mkdirSync(dir, { recursive: true });
    const dit = files.get('dit.onnx') ?? Buffer.alloc(0);
    writeFileSync(join(dir, 'dit.onnx.part'), dit.subarray(0, 100));
    await ensureInstalled(model, env, () => {});
    expect(requests).toEqual([
      { url: '/repo/tokenizer.json', range: undefined },
      { url: '/repo/dit.onnx', range: 'bytes=100-' },
    ]);
    expect(readFileSync(join(dir, 'dit.onnx')).includes('accuracy_level')).toBe(true);
    expect(isModelInstalled(model, env)).toBe(true);
    await ensureInstalled(model, env, () => {});
    expect(requests).toHaveLength(2);
  });

  it('keeps nothing of a download with the wrong checksum', async () => {
    const env = home();
    corrupt = true;
    await expect(ensureInstalled(model, env, () => {})).rejects.toThrow('wrong checksum');
    expect(isModelInstalled(model, env)).toBe(false);
    expect(existsSync(join(modelDir(model, env), 'tokenizer.json.part'))).toBe(false);
    corrupt = false;
    await ensureInstalled(model, env, () => {});
    expect(isModelInstalled(model, env)).toBe(true);
  });
});

describe('pix3 sound', () => {
  const run = async (
    argv: string[],
    setup: { cwd?: string; accepted?: boolean; silent?: boolean } = {}
  ): Promise<{ code: number; out: string; err: string; made: number[]; cwd: string }> => {
    const cwd = setup.cwd ?? freshDir();
    writeFileSync(join(cwd, 'pix3project.yaml'), 'version: 1\n');
    const env = { PIX3_HOME: join(cwd, 'home') };
    if (setup.accepted !== false) acceptLicense(SOUND_MODEL, env);
    const made: number[] = [];
    const deps: SoundDeps = {
      model: SOUND_MODEL,
      install: async () => {},
      open: async () => ({
        generate: async (_prompt, seconds, seed) => {
          made.push(seed);
          return new Float32Array(seconds * 44100).fill(setup.silent ? 0 : 0.25);
        },
        close: async () => {},
      }),
    };
    let out = '';
    let err = '';
    const io = {
      cwd,
      env,
      stdout: (text: string) => void (out += text),
      stderr: (text: string) => void (err += text),
    };
    return { code: await runSoundCli(argv, io, deps), out, err, made, cwd };
  };

  it('shows the license and does nothing until it is accepted', async () => {
    const refused = await run(['gen', 'coin'], { accepted: false });
    expect(refused.code).toBe(3);
    expect(refused.err).toContain('USD 1M');
    expect(refused.made).toEqual([]);
    const { cwd } = refused;
    expect((await run(['gen', 'coin', '--accept-license'], { cwd, accepted: false })).code).toBe(0);
    expect((await run(['gen', 'door'], { cwd, accepted: false })).code).toBe(0);
  });

  it('makes takes, then finishes one of them without generating it again', async () => {
    const first = await run(['gen', 'gold coin', '--takes', '2', '--json']);
    expect(first.made).toEqual([1, 2]);
    const report = JSON.parse(first.out) as { takes: { path: string; reused: boolean }[] };
    expect(report.takes[1].path).toMatch(/^\.pix3\/sounds\/takes\/gold-coin-[0-9a-f]{8}-2\.wav$/);
    const { cwd } = first;
    const pick = await run(['gen', 'gold coin', '--seed=2', '--out', 'audio/coin.wav'], { cwd });
    expect(pick.made).toEqual([]);
    expect(pick.out).toContain('res://audio/coin.wav');
    expect(readFileSync(join(cwd, 'audio', 'coin.wav')).toString('latin1', 0, 4)).toBe('RIFF');
    const longer = await run(['gen', 'gold coin', '--seconds', '3', '--takes', '1'], { cwd });
    expect(longer.made).toEqual([1]);
  });

  it('writes no file from a silent take', async () => {
    const { code, err, cwd } = await run(['gen', 'x', '--out', 'x.wav'], { silent: true });
    expect(code).toBe(1);
    expect(err).toContain('silent');
    expect(existsSync(join(cwd, 'x.wav'))).toBe(false);
  });

  it.each([
    [[], 'gen, install or status'],
    [['gen'], 'needs a prompt'],
    [['gen', 'x', '--seconds', '1.5'], 'whole number'],
    [['gen', 'x', '--out', 'x.mp3'], '.wav'],
    [['gen', 'x', '--out', 'x.wav', '--takes', '2'], 'one take'],
    [['gen', 'x', '--loud'], 'unknown option --loud'],
  ])('refuses %j', async (argv, message) => {
    const { code, err } = await run(argv);
    expect(code).toBe(2);
    expect(err).toContain(message);
  });
});
