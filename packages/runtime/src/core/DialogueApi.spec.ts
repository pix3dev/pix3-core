import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DialogueApi, type DialogueRun } from './DialogueApi';
import { readConversation } from './conversation';
import { LocalizationService } from './localization/LocalizationService';
import type { SceneService } from './SceneService';

const GATE = {
  start: 'hello',
  nodes: {
    hello: {
      lines: [
        { speaker: 'bob', line: 'gate.hello' },
        { speaker: 'bob', line: 'gate.again', if: 'met' },
        { speaker: 'ann', line: 'gate.what' },
      ],
      choices: [
        { line: 'gate.who', next: 'who' },
        { line: 'gate.open', next: 'open', if: 'hasKey', event: 'giveKey' },
        { line: 'gate.bye' },
      ],
    },
    who: { lines: [{ line: 'gate.me', speaker: 'bob' }], next: 'hello' },
    open: {
      cutscene: 'Stage/gate',
      lines: [{ line: 'gate.after', speaker: 'ann' }],
      event: 'opened',
    },
  },
};

let api: DialogueApi;
let endCutscene: () => void;
const stopCutscene = vi.fn();
const playCinematic = vi.fn(() => ({
  stop: stopCutscene,
  done: new Promise<string>(resolve => {
    endCutscene = () => resolve('finished');
  }),
}));
const stopVoice = vi.fn();
const play = vi.fn(() => Promise.resolve({ stop: stopVoice }));
const readText = vi.fn(() => Promise.resolve(JSON.stringify(GATE)));
let localization: LocalizationService;
const settled = () => new Promise(resolve => setTimeout(resolve, 0));
const answersOf = (run: DialogueRun) => run.choices.map(choice => choice.line);

beforeEach(() => {
  vi.clearAllMocks();
  localization = new LocalizationService();
  localization.configure({ defaultLocale: 'en', fallbackLocale: 'en', locales: ['en'] });
  localization.setTable({
    locale: 'en',
    strings: { 'cast.bob': 'Bob', 'gate.hello': 'Stop there.' },
    sprites: { 'cast.bob': 'res://bob.png' },
    voices: { 'gate.hello': { file: 'res://hello.wav', seconds: 1 } },
  });
  api = new DialogueApi({
    localization,
    audio: { play },
    cutscene: { playCinematic },
    getResourceManager: () => ({ readText }),
  } as unknown as SceneService);
  api.onChange(() => undefined);
});
afterEach(() => vi.restoreAllMocks());

describe('scene.dialogue', () => {
  it('says the lines in turn, with the voice, the name and the face', async () => {
    const run = api.start(GATE, { conditions: { met: () => false, hasKey: () => false } });
    expect(run.line).toEqual({
      line: 'gate.hello',
      text: 'Stop there.',
      speaker: 'bob',
      speakerName: 'Bob',
      portrait: 'res://bob.png',
    });
    expect(play).toHaveBeenCalledWith('res://hello.wav', { bus: 'voice' });
    await settled();
    run.advance();
    expect(stopVoice).toHaveBeenCalledTimes(1);
    expect(run.line).toMatchObject({ line: 'gate.what', speakerName: 'ann', portrait: null });
  });

  it('a voice that is still loading when its line is over is not heard', async () => {
    const run = api.start(GATE, { conditions: { met: () => false, hasKey: () => false } });
    run.advance();
    await settled();
    expect(stopVoice).toHaveBeenCalledTimes(1);
  });

  it('offers the answers with the last line, those whose condition holds, and waits', () => {
    let hasKey = false;
    const run = api.start(GATE, { conditions: { met: () => true, hasKey: () => hasKey } });
    expect(answersOf(run)).toEqual([]);
    run.advance();
    expect(run.line?.line).toBe('gate.again');
    run.advance();
    expect(answersOf(run)).toEqual(['gate.who', 'gate.bye']);
    run.advance();
    expect(run.line?.line).toBe('gate.what');
    run.choose(0);
    expect(run.line?.line).toBe('gate.me');
    hasKey = true;
    run.advance();
    run.advance();
    run.advance();
    expect(answersOf(run)).toEqual(['gate.who', 'gate.open', 'gate.bye']);
  });

  it('tells the game of its events, and goes on after a cutscene', async () => {
    const onEvent = vi.fn();
    const run = api.start(GATE, { conditions: { met: () => false, hasKey: () => true }, onEvent });
    run.advance();
    run.choose(1);
    expect(onEvent.mock.calls).toEqual([['giveKey'], ['opened']]);
    expect(playCinematic).toHaveBeenCalledWith('Stage', expect.objectContaining({ clip: 'gate' }));
    expect(run.line).toBeNull();
    run.advance();
    endCutscene();
    await settled();
    expect(run.line?.line).toBe('gate.after');
    run.advance();
    expect(run.isActive).toBe(false);
    expect(api.active).toBeNull();
    await expect(run.done).resolves.toBe('finished');
  });

  it('an answer that leads nowhere ends it', async () => {
    const run = api.start(GATE, { conditions: { met: () => false, hasKey: () => false } });
    run.advance();
    run.choose(1);
    await expect(run.done).resolves.toBe('finished');
  });

  it('reads a file; one that does not load ends at once', async () => {
    const run = api.start('res://dialogues/gate.json', { conditions: { met: () => true } });
    expect(run.line).toBeNull();
    await settled();
    expect(run.line?.line).toBe('gate.hello');

    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    readText.mockRejectedValueOnce(new Error('404'));
    const next = api.start('res://dialogues/none.json');
    await expect(run.done).resolves.toBe('stopped');
    await expect(next.done).resolves.toBe('stopped');
    expect(error).toHaveBeenCalled();
  });

  it('views follow it, its end and another language', () => {
    const seen: (string | null)[] = [];
    const leave = api.onChange(run => seen.push(run?.line?.line ?? null));
    const run = api.start(GATE, { conditions: { met: () => false, hasKey: () => false } });
    run.stop();
    leave();
    api.start(GATE, { conditions: { met: () => false } }).stop();
    expect(seen).toEqual([null, 'gate.hello', null]);
  });

  it('a line is asked for when it comes; answers alone show no line of before', () => {
    let met = false;
    const conditions = { met: () => met };
    const last = { line: 'b', if: 'met' };
    const run = api.start(
      {
        nodes: { a: { lines: [{ line: 'a' }, last], next: 'c' }, c: { choices: [{ line: 'x' }] } },
      },
      { conditions }
    );
    met = true;
    run.advance();
    expect(run.line?.line).toBe('b');
    run.advance();
    expect(run.line).toBeNull();
    expect(answersOf(run)).toEqual(['x']);
  });

  it('the end of it is the end of its cutscene; one that is not a clip is passed by', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const nodes = {
      a: { cutscene: 'Stage/gate' },
      b: { cutscene: 'gate', lines: [{ line: 'x' }] },
    };
    api.start({ start: 'a', nodes });
    const next = api.start({ start: 'b', nodes });
    expect(stopCutscene).toHaveBeenCalledTimes(1);
    expect(next.line?.line).toBe('x');
  });

  it('cutscenes that lead to each other are a circle too', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const run = api.start({ nodes: { a: { cutscene: 'Stage/gate', next: 'a' } } });
    for (let i = 0; i < 101; i += 1) {
      endCutscene();
      await settled();
    }
    expect(run.isActive).toBe(false);
  });

  it('a condition nobody answers is no, said once; a circle without words is broken', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const lines = [{ line: 'x', if: 'nobody' }];
    const run = api.start({ nodes: { a: { lines, next: 'b' }, b: { lines, next: 'a' } } });
    await expect(run.done).resolves.toBe('stopped');
    expect(warn.mock.calls.map(([text]) => String(text))).toEqual([
      expect.stringContaining('"nobody"'),
      expect.stringContaining('goes round'),
    ]);
  });
});

describe('readConversation', () => {
  it('names what is wrong and where', () => {
    const { conversation, problems } = readConversation({
      nodes: {
        a: { lines: [{ speaker: 'x' }, { line: 'ok' }], next: 'nowhere' },
        lost: { lines: 'text', cutscene: 'intro' },
      },
    });
    expect(conversation.start).toBe('a');
    expect(conversation.nodes.a.lines).toEqual([{ line: 'ok', speaker: '' }]);
    expect(problems.map(({ kind, path }) => [kind, path.join('.')])).toEqual([
      ['shape', 'nodes.a.lines.0'],
      ['shape', 'nodes.lost.lines'],
      ['shape', 'nodes.lost.cutscene'],
      ['link', 'nodes.a.next'],
      ['unreachable', 'nodes.lost'],
    ]);
    expect(readConversation([]).problems).toHaveLength(1);
    const bad = { start: 'none', nodes: { a: { choices: [{}, { line: 'x', next: 'none' }] } } };
    expect(readConversation(bad).problems.map(({ path }) => path.join('.'))).toEqual([
      'nodes.a.choices.0',
      'nodes.a.choices.1.next',
      'start',
    ]);
    expect(readConversation({ start: 4, nodes: {} }).problems).toMatchObject([{ path: ['start'] }]);
  });
});
