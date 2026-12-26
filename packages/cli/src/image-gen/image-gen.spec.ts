// @vitest-environment node
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { GeminiImageProvider } from '../../../editor-core/src/services/image-gen/GeminiImageProvider';
import { OpenAIImageProvider } from '../../../editor-core/src/services/image-gen/OpenAIImageProvider';
import { ImageKeyStore } from '../../../vite-plugin/src/server/image-keys.ts';
import { decodePng, encodePng } from '../image/png.ts';
import { runImageCli } from './command.ts';
import { findKey } from './keys.ts';
import { estimatePrice, findModel, MODELS, pixelsFor } from './models.ts';

const scratch = mkdtempSync(join(tmpdir(), 'pix3-image-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
let dirs = 0;
const freshDir = (): string => {
  const dir = join(scratch, `d${++dirs}`);
  mkdirSync(dir);
  return dir;
};

const KEY = 'test-key-0123456789';

/** Two soft-edged squares side by side on nothing. */
const sheet = (() => {
  const [width, height] = [120, 60];
  const data = new Uint8Array(width * height * 4);
  for (const left of [10, 70])
    for (let y = 10; y < 50; y++)
      for (let x = left; x < left + 40; x++)
        data.set([200, 80, 40, x === left ? 100 : 255], (y * width + x) * 4);
  return encodePng({ width, height, data });
})();
/** 756x1344: a start, one segment to step over, a frame header, an end. */
const jpeg = Buffer.from('ffd8ffe000040000ffc0000b08054002f401011100ffd9', 'hex');

const geminiAnswer = (bytes: Buffer, mimeType = 'image/png'): string =>
  JSON.stringify({
    candidates: [
      {
        content: {
          parts: [
            { thought: true, inlineData: { mimeType: 'image/png', data: 'ZHJhZnQ=' } },
            { text: 'Here it is' },
            { inlineData: { mimeType, data: bytes.toString('base64') } },
          ],
        },
      },
    ],
    usageMetadata: { totalTokenCount: 1130 },
  });

interface Seen {
  readonly url: string;
  readonly headers: IncomingHttpHeaders;
  readonly body: Buffer;
}
let server: Server;
let origin = '';
let seen: Seen[] = [];
let answers: { status?: number; body: string }[] = [];
beforeAll(async () => {
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      seen.push({ url: req.url ?? '', headers: req.headers, body: Buffer.concat(chunks) });
      const answer = answers.length > 1 ? answers.shift() : answers[0];
      res.writeHead(answer?.status ?? 200).end(answer?.body);
    });
  });
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => void server.close());
beforeEach(() => {
  seen = [];
  answers = [{ body: geminiAnswer(sheet) }];
});

const run = async (
  argv: string[],
  keys: Record<string, string> = { GEMINI_API_KEY: KEY },
  dir?: string
) => {
  const cwd = dir ?? freshDir();
  writeFileSync(join(cwd, 'pix3project.yaml'), 'version: 1\n');
  let out = '';
  let err = '';
  const code = await runImageCli(argv, {
    cwd,
    env: {
      PIX3_HOME: join(cwd, 'home'),
      PIX3_PROXY_GEMINI_URL: origin,
      PIX3_PROXY_OPENAI_URL: origin,
      ...keys,
    },
    stdout: text => void (out += text),
    stderr: text => void (err += text),
  });
  return { code, out, err, cwd };
};
interface Report {
  price: number;
  images: {
    file: string;
    width: number | null;
    alpha: { clear: number; partial: number } | null;
    out: string | null;
    res: string | null;
  }[];
  slices?: { frames: { file: string }[] }[];
  warnings: string[];
}
const report = (out: string): Report => JSON.parse(out) as Report;
const sentJson = (i = 0) => JSON.parse(seen[i].body.toString('utf8')) as Record<string, unknown>;

describe('pix3 image gen', () => {
  it('draws with alpha and keeps the picture with its record', async () => {
    const { code, out, err, cwd } = await run(['gen', 'gold coin icon', '--json']);
    expect(err).toContain('about $0.034');
    expect(code).toBe(0);
    expect(seen[0].url).toBe('/v1beta/models/gemini-nano-banana-3:generateContent');
    expect(seen[0].headers['x-goog-api-key']).toBe(KEY);
    expect(sentJson()).toEqual({
      contents: [{ parts: [{ text: 'gold coin icon' }] }],
      generationConfig: {
        responseModalities: ['TEXT', 'IMAGE'],
        imageConfig: { imageSize: '1K', background: 'TRANSPARENT' },
      },
    });
    const [image] = report(out).images;
    expect(image.file).toMatch(/^\.pix3\/images\/gold-coin-icon-\d{14}\.png$/);
    // The model's draft (`thought`) is not the picture.
    expect(readFileSync(join(cwd, image.file)).equals(sheet)).toBe(true);
    expect(image).toMatchObject({ width: 120, height: 60, out: null, res: null });
    expect(image.alpha?.clear).toBeCloseTo(1 - 3200 / 7200, 3);
    expect(image.alpha?.partial).toBeCloseTo(80 / 7200, 3);
    const record = readFileSync(join(cwd, image.file.replace('.png', '.json')), 'utf8');
    expect(JSON.parse(record)).toMatchObject({
      prompt: 'gold coin icon',
      model: 'gemini-nano-banana-3',
      usage: { totalTokenCount: 1130 },
    });
    expect(record + out + err).not.toContain(KEY);
  });

  it('names each reference before its bytes', async () => {
    const cwd = freshDir();
    writeFileSync(join(cwd, 'hero.png'), sheet);
    writeFileSync(join(cwd, 'b.jpg'), jpeg);
    writeFileSync(join(cwd, 'coin.prompt'), 'as hero.png\n');
    const args = ['gen', 'coin.prompt', '--ref', 'hero.png', '--ref', 'mood=b.jpg'];
    const { code, out } = await run([...args, '--size', '780x1688'], undefined, cwd);
    expect(code).toBe(0);
    expect(out).toContain('.pix3/images/coin-');
    expect(sentJson()).toMatchObject({
      contents: [
        {
          parts: [
            { text: 'as hero.png' },
            { text: 'Image hero.png:' },
            { inlineData: { mimeType: 'image/png', data: sheet.toString('base64') } },
            { text: 'Image mood:' },
            { inlineData: { mimeType: 'image/jpeg' } },
          ],
        },
      ],
      generationConfig: { imageConfig: { imageSize: '780x1688' } },
    });
    const twice = await run(['gen', 'x', '--ref', 'hero.png', '--ref', 'hero.png'], undefined, cwd);
    expect(twice.code).toBe(2);
  });

  it('puts the picture into the project, and over a file only with --force', async () => {
    const args = ['gen', 'coin', '--out', 'sprites/coin.png'];
    const { cwd, out } = await run(args);
    expect(out).toContain('-> res://sprites/coin.png');
    expect(readFileSync(join(cwd, 'sprites/coin.png')).equals(sheet)).toBe(true);
    const again = await run(args, undefined, cwd);
    expect(again.code).toBe(1);
    expect(again.err).toContain('--force');
    expect(seen).toHaveLength(1); // refused before paying
    expect((await run([...args, '--force'], undefined, cwd)).code).toBe(0);
  });

  it('gives an opaque JPEG its own extension', async () => {
    answers = [{ body: geminiAnswer(jpeg, 'image/jpeg') }];
    const args = ['gen', 'sky', '--bg', 'opaque', '--out', 'sky.png'];
    const { code, out, cwd } = await run([...args, '--json']);
    expect(code).toBe(0);
    expect(report(out).images[0]).toMatchObject({ out: 'sky.jpg', alpha: null });
    expect(report(out).warnings[0]).toContain('image/jpeg');
    expect(report(out).images[0]).toMatchObject({ width: 756, height: 1344 });
    expect(existsSync(join(cwd, 'sky.png'))).toBe(false);
    const taken = await run(args, undefined, cwd);
    expect(taken.code).toBe(1);
    expect(taken.err).toContain('sky.jpg exists');
  });

  it('warns when the picture came opaque', async () => {
    const data = new Uint8Array(16).fill(255);
    answers = [{ body: geminiAnswer(encodePng({ width: 2, height: 2, data })) }];
    expect((await run(['gen', 'x'])).err).toContain('got an opaque picture');
  });

  it('cuts a sheet, and makes hard edges', async () => {
    const args = ['gen', 'two gems', '--slice', '--names', 'ruby,opal', '--out', 'sprites/gems'];
    const { code, out, cwd } = await run([...args, '--hard-alpha', '128', '--json']);
    expect(code).toBe(0);
    const files = report(out).slices?.[0].frames.map(frame => frame.file);
    expect(files).toEqual(['sprites/gems/ruby.png', 'sprites/gems/opal.png']);
    expect(report(out).images[0].alpha?.partial).toBe(0);
    const { data } = decodePng(readFileSync(join(cwd, 'sprites/gems/ruby.png')));
    expect(data.some((value, i) => i % 4 === 3 && value > 0 && value < 255)).toBe(false);
    const short = await run(['gen', 'gems', '--slice', '--names', 'a,b,c']);
    expect(short.code).toBe(1);
    expect(short.err).toMatch(/kept: cut it with pix3 slice \.pix3\/images\/gems-/);
  });

  it('keeps what was drawn before a refusal, and hides a key the service quotes', async () => {
    const refusal = JSON.stringify({ error: { message: `bad key ${KEY}` } });
    answers = [{ body: geminiAnswer(sheet) }, { status: 429, body: refusal }];
    const { code, out, err } = await run(['gen', 'x', '-n', '3', '--json']);
    expect(code).toBe(1);
    expect(report(out).images).toHaveLength(1);
    expect(err).toContain('HTTP 429: bad key [key]');
    expect(seen).toHaveLength(2);
  });

  it('says why there is no picture', async () => {
    answers = [{ body: JSON.stringify({ promptFeedback: { blockReason: 'SAFETY' } }) }];
    expect((await run(['gen', 'x'])).err).toContain('safety filter (SAFETY)');
    answers = [
      { body: JSON.stringify({ candidates: [{ content: { parts: [{ text: 'I cannot' }] } }] }) },
    ];
    expect((await run(['gen', 'x'])).err).toContain('text: I cannot');
    answers = [{ status: 502, body: '<html>' }];
    expect((await run(['gen', 'x'])).err).toContain('HTTP 502');
  });

  it('sends nothing with --dry, and without a key', async () => {
    const dry = await run(['gen', 'x', '--size', '4K', '-n', '2', '--dry'], {});
    expect(dry.code).toBe(0);
    expect(dry.err).toContain('about $0.23');
    const refused = await run(['gen', 'x'], {});
    expect(refused.code).toBe(3);
    expect(refused.err).toContain('GEMINI_API_KEY');
    expect(seen).toHaveLength(0);
  });

  it('refuses a wrong command line before the call', async () => {
    for (const args of [
      [],
      ['draw'],
      ['gen'],
      ['gen', 'missing.prompt'],
      ['gen', 'x', '--model', 'nope'],
      ['gen', 'x', '--bg', 'pink'],
      ['gen', 'x', '--model', 'pro', '--bg', 'transparent'],
      ['gen', 'x', '--size', '3K'],
      ['gen', 'x', '--size', '64x64', '--aspect', '1:1'],
      ['gen', 'x', '--aspect', 'wide'],
      ['gen', 'x', '--quality', 'high'],
      ['gen', 'x', '-n', '5'],
      ['gen', 'x', '-n', '2', '--out', 'x.png'],
      ['gen', 'x', '--out', 'x'],
      ['gen', 'x', '--names', 'a'],
      ['gen', 'x', '--hard-alpha', '0'],
      ['gen', 'x', '--ref', 'pix3project.yaml'],
      ['status', '--dry'],
    ])
      expect([args, (await run(args)).code]).toEqual([args, 2]);
    expect(seen).toHaveLength(0);
  });
});

describe('OpenAI', () => {
  const keys = { OPENAI_API_KEY: KEY };
  beforeEach(() => {
    answers = [{ body: JSON.stringify({ data: [{ b64_json: sheet.toString('base64') }] }) }];
  });

  it('is the default when only its key is there', async () => {
    const { code } = await run(['gen', 'coin', '--aspect', '16:9'], keys);
    expect(code).toBe(0);
    expect(seen[0].url).toBe('/v1/images/generations');
    expect(seen[0].headers.authorization).toBe(`Bearer ${KEY}`);
    expect(sentJson()).toEqual({
      model: 'gpt-image-2.6-flare',
      prompt: 'coin',
      size: '1360x768',
      quality: 'medium',
      background: 'transparent',
      output_format: 'png',
    });
  });

  it('edits with references as files', async () => {
    const cwd = freshDir();
    writeFileSync(join(cwd, 'hero.png'), sheet);
    expect((await run(['gen', 'as hero.png', '--ref', 'hero.png'], keys, cwd)).code).toBe(0);
    expect(seen[0].url).toBe('/v1/images/edits');
    const body = seen[0].body.toString('latin1');
    expect(body).toContain('name="image[]"; filename="hero.png"');
    expect(body).toContain('Image 1 is hero.png.');
  });
});

describe('models and prices', () => {
  it('estimates by tier, by pixels and by quality', () => {
    const [nb3] = MODELS;
    expect(estimatePrice(nb3, '2K')).toBe(0.0504);
    expect(estimatePrice(nb3, { width: 780, height: 1688 })).toBe(0.0504);
    expect(estimatePrice(nb3, { width: 512, height: 512 })).toBe(0.0336);
    expect(estimatePrice(findModel('flare')!, '1K', 'max')).toBeCloseTo(0.211, 3);
  });

  it('keeps an aspect in steps of 16 pixels', () => {
    expect(pixelsFor('1:1', '1K')).toEqual({ width: 1024, height: 1024 });
    expect(pixelsFor('9:16', '1K')).toEqual({ width: 768, height: 1360 });
  });

  it("are the editor's models", () => {
    const editor = [new GeminiImageProvider(), new OpenAIImageProvider()].flatMap(p => p.models);
    for (const { id, title, alpha, maxRefs, sizes, provider } of MODELS) {
      const model = editor.find(entry => entry.id === id);
      expect(model?.label ?? '', id).toContain(title);
      expect(model?.capabilities.supportsTransparency, id).toBe(alpha);
      expect(model?.capabilities.maxReferenceImages, id).toBe(maxRefs);
      if (provider === 'gemini')
        expect(model?.capabilities.imageSizes, id).toEqual(Object.keys(sizes));
    }
    expect(editor.map(model => model.id).sort()).toEqual(MODELS.map(model => model.id).sort());
  });
});

describe('keys', () => {
  it("reads what the editor's key store wrote; the environment wins", async () => {
    const [home, project] = [freshDir(), freshDir()];
    await new ImageKeyStore({ home, projectRoot: project }).set('gemini', 'from-the-editor');
    const env = { PIX3_HOME: home };
    expect(findKey('gemini', env, project)).toEqual({
      key: 'from-the-editor',
      source: '~/.pix3/keys.json',
    });
    expect(findKey('gemini', { ...env, GEMINI_API_KEY: 'env' }, project)?.key).toBe('env');
    expect(findKey('openai', env, project)).toBeNull();
    // A home that cannot be written: the store falls back to the project, and so does the reader.
    const file = join(freshDir(), 'file');
    writeFileSync(file, '');
    const blocked = join(file, 'home');
    await new ImageKeyStore({ home: blocked, projectRoot: project }).set('openai', 'local-key');
    expect(findKey('openai', { PIX3_HOME: blocked }, project)?.source).toBe(
      '.pix3/local/keys.json'
    );
  });

  it('never quotes a broken key', async () => {
    const { code, err } = await run(['gen', 'x'], { GEMINI_API_KEY: 'two words' });
    expect(code).toBe(1);
    expect(err).toContain('GEMINI_API_KEY');
    expect(err).not.toContain('two words');
  });

  it('status names the source and the prices, not the key', async () => {
    const { code, out } = await run(['status']);
    expect(code).toBe(0);
    expect(out).toContain('key from GEMINI_API_KEY');
    expect(out).toMatch(/openai +no key/);
    expect(out).toMatch(/nb3 .*alpha .*1K \$0\.034/);
    expect(out).not.toContain(KEY);
  });
});
