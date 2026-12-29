// @vitest-environment node
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { encodeWav16 } from '../sfx/synth.ts';
import { SAMPLE_RATE } from '../sound/finish.ts';
import { wavSeconds } from '../sound/wav.ts';
import { runVoiceCli } from './command.ts';
import { readVoices, updateVoice, type ProjectVoice } from './project-voices.ts';
import { speak } from './speak.ts';
import { readScript } from './spoken-lines.ts';

/** A voice service that says everything with one tone. */
const SPEAK = `
let input = '';
process.stdin.on('data', chunk => (input += chunk)).on('end', () => {
  const request = JSON.parse(input);
  require('node:fs').appendFileSync('asked.jsonl', JSON.stringify(request) + '\\n');
  if (request.text === 'fail') { console.error('no such voice'); process.exit(4); }
  require('node:fs').copyFileSync('tone.wav', request.out);
});
`;
const tone = (seconds: number): Uint8Array =>
  encodeWav16(
    Float32Array.from({ length: SAMPLE_RATE * seconds }, (_, i) => Math.sin(i / 10) / 2),
    SAMPLE_RATE
  );

let root: string;
const write = (file: string, contents: unknown): void => {
  mkdirSync(dirname(join(root, file)), { recursive: true });
  const isText = typeof contents === 'string' || contents instanceof Uint8Array;
  writeFileSync(join(root, file), isText ? contents : JSON.stringify(contents, null, 2));
};
const json = (file: string): Record<string, Record<string, unknown>> =>
  JSON.parse(readFileSync(join(root, file), 'utf8')) as Record<string, Record<string, unknown>>;
const asked = (): Record<string, unknown>[] =>
  readFileSync(join(root, 'asked.jsonl'), 'utf8')
    .trim()
    .split('\n')
    .map(line => JSON.parse(line) as Record<string, unknown>);

const run = async (...argv: string[]): Promise<{ code: number; out: string; err: string }> => {
  let out = '';
  let err = '';
  const code = await runVoiceCli(argv, {
    cwd: root,
    stdout: text => void (out += text),
    stderr: text => void (err += text),
  });
  return { code, out, err };
};
const listed = async (): Promise<Record<string, { state: string; takes: string[] }>> => {
  const { out } = await run('list', '--json');
  const all = JSON.parse(out) as { line: string; locale: string; state: string; takes: string[] }[];
  return Object.fromEntries(
    // Without the digest of the sound in their names.
    all.map(({ line, locale, state, takes }) => [
      `${locale} ${line}`,
      { state, takes: takes.map(name => name.split('-')[0]) },
    ])
  );
};

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'pix3-voice-spec-'));
  write('pix3project.yaml', 'version: 1.0.0\n');
  write(
    'scenes/main.pix3scene',
    `root:
  - id: stage
    components:
      - type: core:AnimationPlayer
        config:
          animations:
            clips:
              - tracks:
                  - { kind: dialogue, keys: [{ time: 0, line: hi, speaker: ann }] }
`
  );
  write('dialogues/gate.json', {
    nodes: {
      a: { lines: [{ line: 'gate.who', speaker: 'bob' }], choices: [{ line: 'gate.me' }] },
      b: { lines: [{ line: 'hi', speaker: 'ann' }] },
    },
  });
  write('locales/en.json', { strings: { hi: 'Hi.', 'gate.who': 'Who is there?' } });
  write('locales/ru.json', { strings: { hi: 'Привет.' } });
  write('design/voices.json', {
    version: 1,
    command: 'node speak.cjs',
    speakers: { ann: { voice: 'A1' } },
  });
  write('speak.cjs', SPEAK);
  write('tone.wav', tone(1));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('the lines of a project', () => {
  it('are those of dialogue tracks and conversations; answers are not spoken', () => {
    expect(readScript(root)).toEqual({
      lines: [
        { key: 'gate.who', speaker: 'bob', files: ['dialogues/gate.json'] },
        { key: 'hi', speaker: 'ann', files: ['dialogues/gate.json', 'scenes/main.pix3scene'] },
      ],
      locales: { all: ['en', 'ru'], default: 'en' },
    });
  });

  it('are recorded in the languages that have recordings, or those named', () => {
    const localesOf = (): readonly string[] => readVoices(root).locales;
    expect(localesOf()).toEqual(['en']);
    write('locales/ru.json', { strings: {}, voices: { hi: { file: 'res://hi.wav', seconds: 1 } } });
    expect(localesOf()).toEqual(['ru']);
    write('design/voices.json', { version: 1, locales: ['en', 'ru'] });
    expect(localesOf()).toEqual(['en', 'ru']);
    write('design/voices.json', { version: 1, locales: ['de'] });
    expect(localesOf).toThrow('no locale "de"');
  });

  it('keep the file the table names, unless it is another line’s too', () => {
    const voices = { hi: { file: 'res://audio/hi.wav', seconds: 1 } };
    write('locales/en.json', { strings: {}, voices });
    const fileOfHi = (): string | undefined =>
      readVoices(root).voices.find(({ key, locale }) => key === 'hi' && locale === 'en')?.file;
    expect(fileOfHi()).toBe('audio/hi.wav');
    write('locales/ru.json', { strings: {}, voices });
    expect(fileOfHi()).toBe('audio/voice/en/hi.wav');
    // Another line has that very file: `hi` gets one of its own.
    const bye = { file: 'res://audio/voice/en/hi.wav', seconds: 1 };
    write('locales/en.json', { strings: {}, voices: { bye } });
    expect(fileOfHi()).toMatch(/^audio\/voice\/en\/hi-[0-9a-f]{8}\.wav$/);
    const out = { file: 'res://../other/hi.wav', seconds: 1 };
    write('locales/en.json', { strings: {}, voices: { hi: out } });
    expect(fileOfHi()).toBe('audio/voice/en/hi.wav');
  });
});

describe('pix3 voice', () => {
  it('records what is left to do, by the project’s command', async () => {
    expect((await run('gen', '--all')).code).toBe(0);
    expect(asked()).toMatchObject([
      { line: 'gate.who', text: 'Who is there?', speaker: 'bob', voice: {}, locale: 'en' },
      { line: 'hi', text: 'Hi.', speaker: 'ann', voice: { voice: 'A1' }, manner: '' },
    ]);
    expect(await listed()).toEqual({
      'en gate.who': { state: 'choose', takes: ['1'] },
      'en hi': { state: 'choose', takes: ['1'] },
    });
    await run('gen', '--all');
    expect(asked()).toHaveLength(2);
    await run('gen', '--line', 'hi', '--takes', '2');
    expect((await listed())['en hi'].takes).toEqual(['1', '2', '3']);
  });

  it('a picked take becomes the recording and its entry; other words make it stale', async () => {
    await run('gen', '--line', 'hi');
    expect((await run('pick', 'hi', '1', '--from', '0.25', '--to', '0.75')).code).toBe(0);
    expect(json('locales/en.json')).toEqual({
      strings: { hi: 'Hi.', 'gate.who': 'Who is there?' },
      voices: { hi: { file: 'res://audio/voice/en/hi.wav', seconds: 0.5 } },
    });
    expect(wavSeconds(join(root, 'audio/voice/en/hi.wav'))).toBeCloseTo(0.5, 2);
    expect((await listed())['en hi'].state).toBe('picked');
    await run('pick', 'hi', '1', '--heard');
    expect((await listed())['en hi'].state).toBe('accepted');

    write('locales/en.json', { ...json('locales/en.json'), strings: { hi: 'Hello.' } });
    expect((await listed())['en hi'].state).toBe('stale');
    await run('gen', '--all');
    expect(asked().at(-1)).toMatchObject({ line: 'hi', text: 'Hello.' });
    // Still the old recording until somebody picks; the old one may be found good enough.
    expect((await listed())['en hi']).toEqual({ state: 'stale', takes: ['1', '2'] });
    await run('pick', 'hi', '1', '--heard');
    expect((await listed())['en hi'].state).toBe('accepted');
  });

  it('a recording from before the list is accepted as it is, and kept as a take', async () => {
    write('audio/hi.wav', tone(1));
    write('locales/en.json', {
      strings: { hi: 'Hi.' },
      voices: { hi: { file: 'res://audio/hi.wav', seconds: 1 } },
    });
    expect((await listed())['en hi']).toEqual({ state: 'accepted', takes: [] });
    expect((await run('import', 'hi', 'tone.wav', '--source', 'the actor')).out).toContain('1');
    await run('pick', 'hi', '1');
    expect((await listed())['en hi'].takes).toEqual(['original', '1']);
    expect(json('locales/en.json').voices.hi).toMatchObject({ file: 'res://audio/hi.wav' });
  });

  it('another machine’s take 1 is not the one that was picked', async () => {
    await run('gen', '--line', 'hi');
    await run('pick', 'hi', '1');
    rmSync(join(root, '.pix3'), { recursive: true });
    write('tone.wav', tone(2));
    await run('gen', '--line', 'hi');
    expect((await run('build')).out).toContain('kept');
    expect(wavSeconds(join(root, 'audio/voice/en/hi.wav'))).toBeLessThan(1.1);
  });

  it('a recording that is not there is still to be made', async () => {
    const hi = { file: 'res://audio/hi.wav', seconds: 1 };
    write('locales/en.json', { strings: { hi: 'Hi.' }, voices: { hi } });
    expect((await listed())['en hi'].state).toBe('new');
  });

  it('stopping a take stops all the command started', async () => {
    write(
      'slow.cjs',
      `const { writeFileSync } = require('node:fs');
      writeFileSync('began', '');
      setTimeout(() => writeFileSync('late', ''), 1500);`
    );
    write('design/voices.json', { version: 1, command: 'node slow.cjs && node slow.cjs' });
    const list = readVoices(root);
    const voice = list.voices.find(({ key }) => key === 'hi') as ProjectVoice;
    const speaking = speak(root, list, voice, true);
    const ended = expect(speaking.done).rejects.toThrow();
    await expect.poll(() => existsSync(join(root, 'began')), { timeout: 5000 }).toBe(true);
    speaking.stop();
    await ended;
    await new Promise(resolve => setTimeout(resolve, 1700));
    expect(existsSync(join(root, 'late'))).toBe(false);
  }, 15_000);

  it('build writes a lost recording again', async () => {
    await run('gen', '--line', 'hi');
    await run('pick', 'hi', '1');
    rmSync(join(root, 'audio'), { recursive: true });
    expect((await run('build')).out).toBe('en hi -> audio/voice/en/hi.wav\n');
    expect(wavSeconds(join(root, 'audio/voice/en/hi.wav'))).toBeGreaterThan(0.9);
  });

  it('says why it cannot', async () => {
    write('locales/en.json', { strings: { hi: 'fail' } });
    expect(await run('gen', '--line', 'hi')).toMatchObject({
      code: 1,
      err: expect.stringContaining('no such voice') as string,
    });
    expect((await run('gen', '--line', 'gate.who')).err).toContain('no text for "gate.who"');
    expect((await run('gen', '--line', 'nobody')).err).toContain('nobody says the line');
    write('design/voices.json', { version: 1 });
    expect((await run('gen', '--line', 'hi')).err).toContain('no "command"');
    expect((await run('gen')).code).toBe(2);
    expect((await run('list', '--heard')).code).toBe(2);
    write('design/voices.json', {
      version: 1,
      lines: { hi: { recordings: { en: { pick: {} } } } },
    });
    expect((await run('list')).err).toContain('design/voices.json: line "hi", en, has a "pick"');
  });

  it('notes that say nothing any more leave the file', () => {
    const voice = readVoices(root).voices.find(({ key }) => key === 'hi') as ProjectVoice;
    updateVoice(root, voice, { manner: ' tired ', comment: 'too fast' });
    expect(json('design/voices.json').lines).toEqual({
      hi: { manner: 'tired', recordings: { en: { comment: 'too fast' } } },
    });
    updateVoice(root, voice, { manner: '', comment: '' });
    expect(json('design/voices.json').lines).toEqual({});
  });
});
