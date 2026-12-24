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
import { defaultCut, finishSound } from './finish.ts';
import { decodeWindows, frameCount, noiseSchedule, seededNoise } from './generator.ts';
import { lengthDelimited, useIntegerMatMul, varint } from './onnx-patch.ts';
import { readSounds } from './project-sounds.ts';
import { acceptLicense, ensureInstalled, isModelInstalled, modelDir } from './store.ts';
import { untarSelected } from './untar.ts';
import { decodeWav, resample } from './wav.ts';
import { encodeWav16 } from '../sfx/synth.ts';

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

describe('untarSelected on a failure', () => {
  it('rejects when a file cannot be written', async () => {
    const dir = freshDir();
    const tar = (async function* () {
      yield tarEntry('package/a', Buffer.from('a'));
    })();
    await expect(untarSelected(tar, () => dir)).rejects.toThrow('EISDIR');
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

describe('finishing a take', () => {
  const rate = 1000;
  const take = new Float32Array(2000);
  for (let i = 500; i < 900; i++) take[i] = i % 2 ? 0.2 : -0.2;
  const peak = (samples: Float32Array): number => Math.max(...samples.map(Math.abs));

  it('cuts the silence and ends at zero', () => {
    const cut = defaultCut(take, rate);
    expect(cut).toEqual({ from: 0.495, to: 0.92, fadeIn: 0, fadeOut: 0.05, gain: 0 });
    const out = finishSound(take, rate, cut!, { level: 'loud' });
    expect(out).toHaveLength(425);
    expect(Math.abs(out.at(-1) ?? 1)).toBe(0);
    expect(defaultCut(new Float32Array(100), rate)).toBeNull();
  });

  it('levels a dense sound by its loudness, a click by its peak', () => {
    const cut = defaultCut(take, rate)!;
    // A full-scale square is as loud as its peak: the loudness limit (-16 dB) is met first.
    expect(peak(finishSound(take, rate, cut, { level: 'normal' }))).toBeCloseTo(
      10 ** (-16 / 20),
      3
    );
    const click = new Float32Array(1000);
    click[100] = 0.1;
    const quiet = finishSound(click, rate, { ...cut, from: 0, to: 0.5 }, { level: 'quiet' });
    expect(peak(quiet)).toBeCloseTo(10 ** (-14 / 20), 3);
    const pushed = finishSound(
      click,
      rate,
      { ...cut, from: 0, to: 0.5, gain: 20 },
      { level: 'loud' }
    );
    expect(peak(pushed)).toBeCloseTo(1, 6);
  });

  it('closes a loop: its last sample runs into its first', () => {
    const ramp = Float32Array.from({ length: 2000 }, (_, i) => i / 2000);
    const cut = defaultCut(ramp, rate, true)!;
    const out = finishSound(ramp, rate, cut, { level: 'normal', loop: true });
    expect(out).toHaveLength(2000 - 150);
    expect(Math.abs(out[0] - out[out.length - 1])).toBeLessThan(0.01 * peak(out));
  });
});

describe('reading other sounds', () => {
  const wav = (tag: number, bits: number, channels: number, body: Buffer): Buffer => {
    const head = Buffer.alloc(44);
    head.write('RIFF', 0);
    head.write('WAVEfmt ', 8);
    head.writeUInt32LE(16, 16);
    head.writeUInt16LE(tag, 20);
    head.writeUInt16LE(channels, 22);
    head.writeUInt32LE(24000, 24);
    head.writeUInt16LE(bits, 34);
    head.write('data', 36);
    head.writeUInt32LE(body.length, 40);
    return Buffer.concat([head, body]);
  };

  it('decodes PCM and float, mixing the channels', () => {
    const stereo = Buffer.alloc(4);
    stereo.writeInt16LE(16384, 0);
    expect(decodeWav(wav(1, 16, 2, stereo))).toEqual({
      samples: new Float32Array([0.25]),
      rate: 24000,
    });
    expect(decodeWav(wav(1, 24, 1, Buffer.from([0, 0, 0xc0]))).samples[0]).toBe(-0.5);
    const float = Buffer.alloc(4);
    float.writeFloatLE(0.75);
    expect(decodeWav(wav(3, 32, 1, float)).samples[0]).toBe(0.75);
    expect(() => decodeWav(wav(85, 16, 1, float))).toThrow('not supported');
    expect(() => decodeWav(Buffer.from('ID3 something else'))).toThrow('not a WAV');
  });

  it('resamples a tone to the same tone', () => {
    const tone = (rate: number, hz: number): Float32Array =>
      Float32Array.from({ length: rate / 10 }, (_, i) => Math.sin((2 * Math.PI * hz * i) / rate));
    const up = resample(tone(24000, 1000), 24000, 44100);
    const wanted = tone(44100, 1000);
    expect(up).toHaveLength(wanted.length);
    for (let i = 200; i < 4000; i++) expect(Math.abs(up[i] - wanted[i])).toBeLessThan(0.01);
    // 15 kHz does not fit 22.05 kHz: it must go, not fold down.
    const gone = resample(tone(44100, 15000), 44100, 22050).slice(200, 2000);
    expect(Math.max(...gone.map(Math.abs))).toBeLessThan(0.01);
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

  const project = (sounds: unknown): string => {
    const cwd = freshDir();
    mkdirSync(join(cwd, 'design'));
    writeFileSync(join(cwd, 'design', 'sounds.json'), JSON.stringify({ version: 1, sounds }));
    return cwd;
  };
  const door = { id: 'door', use: 'a room opens', prompt: 'wooden door', seconds: 2 };
  const states = async (cwd: string): Promise<string[]> =>
    (JSON.parse((await run(['list', '--json'], { cwd })).out) as { state: string }[]).map(
      sound => sound.state
    );

  it('takes a listed sound from new to accepted, and back on a comment', async () => {
    const cwd = project([door, { ...door, id: 'tap', level: 'quiet', file: 'audio/ui/tap.wav' }]);
    expect(await states(cwd)).toEqual(['new', 'new']);
    expect((await run(['gen', '--sound', 'door', '--takes', '2'], { cwd })).made).toEqual([1, 2]);
    expect(await states(cwd)).toEqual(['choose', 'new']);
    expect((await run(['pick', 'door', '2', '--to', '1.5', '--gain=-3'], { cwd })).out).toContain(
      'res://audio/door.wav'
    );
    expect(readSounds(cwd).sounds[0].pick).toMatchObject({
      take: expect.stringMatching(/^wooden-door-[0-9a-f]{8}-2$/) as string,
      from: 0,
      to: 1.5,
      gain: -3,
      origin: { model: SOUND_MODEL.id, prompt: 'wooden door', seconds: 2, seed: 2 },
    });
    expect(decodeWav(readFileSync(join(cwd, 'audio', 'door.wav'))).samples).toHaveLength(66150);
    // --all leaves the accepted sound alone.
    expect((await run(['gen', '--all', '--takes', '1'], { cwd })).made).toEqual([1]);
    expect(await states(cwd)).toEqual(['picked', 'choose']); // nobody said they heard it
    await run(['pick', 'door', '2', '--heard'], { cwd });
    expect(await states(cwd)).toEqual(['accepted', 'choose']);
    const list = readSounds(cwd);
    list.sounds[0].comment = 'too long';
    writeFileSync(join(cwd, 'design', 'sounds.json'), JSON.stringify(list));
    expect(await states(cwd)).toEqual(['rework', 'choose']);
    expect((await run(['list'], { cwd })).out).toContain('"too long"');
  });

  it('waits for a comment, and gives up in time', async () => {
    const cwd = project([door]);
    const late = await run(['list', '--wait', '--timeout', '1'], { cwd });
    expect([late.code, late.err]).toEqual([1, 'pix3 sound: no comment in 1 s\n']);
    writeFileSync(
      join(cwd, 'design', 'sounds.json'),
      JSON.stringify({ version: 1, sounds: [{ ...door, comment: 'too high' }] })
    );
    expect((await run(['list', '--wait'], { cwd })).out).toContain('"too high"');
  });

  it('counts on from the takes there are with --more', async () => {
    const cwd = project([door]);
    expect((await run(['gen', '--all', '--more', '--takes', '2'], { cwd })).made).toEqual([1, 2]);
    expect((await run(['gen', '--sound', 'door', '--more', '--takes', '2'], { cwd })).made).toEqual(
      [3, 4]
    );
  });

  it('imports a file as a take and builds it again without the model', async () => {
    const cwd = project([door]);
    const tone = Float32Array.from({ length: 24000 }, (_, i) => Math.sin(i / 10) / 2);
    writeFileSync(join(cwd, 'My voice.wav'), encodeWav16(tone, 24000));
    const imported = await run(
      ['import', 'door', 'My voice.wav', '--source', 'ElevenLabs', '--json'],
      { cwd }
    );
    const { take } = JSON.parse(imported.out) as { take: string };
    expect(take).toMatch(/^My-voice-[0-9a-f]{8}$/);
    expect((await run(['pick', 'door', take], { cwd })).code).toBe(0);
    expect(readSounds(cwd).sounds[0].pick?.origin).toEqual({ source: 'ElevenLabs' });
    const file = join(cwd, 'audio', 'door.wav');
    const before = readFileSync(file);
    rmSync(file);
    expect((await run(['build'], { cwd })).out).toBe('door -> audio/door.wav\n');
    expect(readFileSync(file).equals(before)).toBe(true);
    // Another machine has the list and the file, not the takes.
    rmSync(join(cwd, '.pix3'), { recursive: true });
    expect((await run(['build'], { cwd })).out).toContain('not on this machine');
    expect(existsSync(file)).toBe(true);
  });

  it('picks the whole of a loop whose length is no round number of milliseconds', async () => {
    const cwd = project([{ ...door, loop: true }]);
    const tone = Float32Array.from({ length: 44133 }, (_, i) => Math.sin(i / 10) / 2);
    writeFileSync(join(cwd, 'hum.wav'), encodeWav16(tone, 44100));
    const imported = await run(['import', 'door', 'hum.wav', '--json'], { cwd });
    const { take } = JSON.parse(imported.out) as { take: string };
    expect((await run(['pick', 'door', take], { cwd })).err).toBe('');
  });

  it('keeps the list as it was when the picked file cannot be written', async () => {
    const cwd = project([{ ...door, comment: 'too long' }]);
    await run(['gen', '--sound', 'door', '--takes', '1'], { cwd });
    writeFileSync(join(cwd, 'audio'), 'a file where the folder should be');
    expect((await run(['pick', 'door', '1'], { cwd })).code).toBe(1);
    expect(readSounds(cwd).sounds[0]).toEqual({ ...door, comment: 'too long' });
  });

  it('makes a take again when its sound was deleted', async () => {
    const { cwd, out } = await run(['gen', 'coin', '--takes', '1', '--json']);
    const [take] = (JSON.parse(out) as { takes: { path: string }[] }).takes;
    rmSync(join(cwd, take.path));
    expect((await run(['gen', 'coin', '--out', 'coin.wav'], { cwd })).made).toEqual([1]);
  });

  it.each([
    [[door, door], 'two sounds are called "door"'],
    [[door, { ...door, id: 'b', file: 'audio/door.wav' }], 'file of another'],
    [[door, { ...door, id: 'b', file: 'audio/Door.wav' }], 'file of another'],
    [[{ ...door, file: 'audio/./door.wav' }], 'inside the project'],
    [[{ ...door, id: '../x' }], 'needs an "id"'],
    [[{ ...door, file: '../x.wav' }], 'inside the project'],
    [[{ ...door, file: 'C:/x.wav' }], 'inside the project'],
    [[{ ...door, seconds: 1.5 }], 'whole "seconds"'],
    [[{ ...door, level: 'huge' }], 'quiet, normal, loud'],
    [[{ ...door, pick: { take: '../../x' } }], 'without a take name'],
  ])('names what is wrong in the list (%#)', async (sounds, message) => {
    const { code, err } = await run(['list'], { cwd: project(sounds) });
    expect(code).toBe(1);
    expect(err).toContain(message);
  });

  it.each([
    [[], 'say one of gen, list'],
    [['play'], 'unknown action "play"'],
    [['gen', 'x', '--gain', '3'], 'gen takes no --gain'],
    [['gen', 'x', '--all'], 'take the prompt'],
    [['gen', 'x', '--more'], '--more goes with'],
    [['list', '--timeout', '5'], 'goes with --wait'],
    [['gen', '--all', '--more', '--seed', '3'], 'drop --seed'],
    [['pick', 'door'], 'needs a sound id and a take'],
    [['gen'], 'needs a prompt'],
    [['gen', 'x', '--seconds', '1.5'], 'whole number'],
    [['gen', 'x', '--out', 'x.mp3'], '.wav'],
    [['gen', 'x', '--out', 'x.wav', '--takes', '2'], 'one take'],
    [['gen', 'x', '--loud'], "Unknown option '--loud'"],
  ])('refuses %j', async (argv, message) => {
    const { code, err } = await run(argv);
    expect(code).toBe(2);
    expect(err).toContain(message);
  });
});
