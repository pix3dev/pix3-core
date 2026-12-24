// @vitest-environment node
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { encodeWav16 } from '../../sfx/synth.ts';
import { SAMPLE_RATE } from '../finish.ts';
import { readSounds, waitForComment } from '../project-sounds.ts';
import { SOUND_MODEL } from '../catalog.ts';
import { writeTake, type TakeRequest } from '../takes.ts';
import type { LabSound, LabStateAnswer } from './api.ts';
import { createSoundLab, type SoundLab } from './server.ts';
import type { WorkerMessage } from './worker.ts';

const door = { id: 'door', use: 'a room opens', prompt: 'wooden door', seconds: 1 };
const tap = { id: 'tap', use: 'every button', prompt: 'soft click', seconds: 1 };
const tone = Float32Array.from({ length: SAMPLE_RATE }, (_, i) => Math.sin(i / 10) / 2);

let root: string;
let lab: SoundLab;
let server: Server;
let base: string;
/** Every worker started: what it was sent, and its side of the conversation. */
let workers: {
  jobs: TakeRequest[][];
  killed: boolean;
  say: (message: WorkerMessage) => void;
  die: () => void;
}[];

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'pix3-lab-'));
  mkdirSync(join(root, 'design'));
  writeFileSync(
    join(root, 'design/sounds.json'),
    JSON.stringify({ version: 1, sounds: [door, tap] })
  );
  workers = [];
  lab = createSoundLab({
    root,
    env: { PIX3_HOME: join(root, 'home') },
    openWorker: (say, die) => {
      const worker = { jobs: [] as TakeRequest[][], killed: false, say, die };
      workers.push(worker);
      return {
        send: takes => void worker.jobs.push(takes),
        kill: () => {
          worker.killed = true;
          die();
        },
      };
    },
  });
  server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    lab.handle(req, res, url.pathname.slice(1), url.searchParams);
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
});
afterEach(async () => {
  lab.close();
  await new Promise(resolve => server.close(resolve));
  rmSync(root, { recursive: true, force: true });
});

const post = async (path: string, body: unknown): Promise<{ status: number; message?: string }> => {
  const response = await fetch(base + path, { method: 'POST', body: JSON.stringify(body) });
  return { status: response.status, ...((await response.json()) as object) };
};
const state = async (): Promise<LabStateAnswer> =>
  (await (await fetch(`${base}state`)).json()) as LabStateAnswer;
const sound = async (id: string): Promise<LabSound> =>
  (await state()).state.sounds.find(entry => entry.id === id)!;
/** The worker does the job it was sent last. */
const work = (index = 0): void => {
  const { jobs, say } = workers[index];
  for (const { path, prompt, seconds, seed } of jobs.at(-1)!) {
    writeTake(path, tone, { model: SOUND_MODEL.id, prompt, seconds, seed });
  }
  say({ type: 'done' });
};

describe('the sound lab', () => {
  it('asks for the license once, then makes takes one job after another', async () => {
    expect((await post('generate', { id: 'door' })).status).toBe(409);
    expect(workers).toHaveLength(0);
    expect((await post('generate', { id: 'door', acceptLicense: true })).status).toBe(200);
    await post('generate', { id: 'tap' });
    await post('generate', { id: 'door' });
    expect(workers).toHaveLength(1);
    expect((await state()).state.jobs).toMatchObject([
      { id: 'door', running: true },
      { id: 'tap', running: false },
      { id: 'door', running: false },
    ]);
    work();
    work();
    work();
    expect((await state()).state.jobs).toEqual([]);
    expect(await sound('door')).toMatchObject({ state: 'choose', version: null });
    const made = workers[0].jobs.map(job => job.map(({ prompt, seed }) => [prompt, seed]));
    expect(made).toEqual([[[door.prompt, 1]], [[tap.prompt, 1]], [[door.prompt, 2]]]);
    for (let i = 0; i < 17; i++) await post('generate', { id: 'door' });
    expect((await post('generate', { id: 'door' })).status).toBe(409);
  });

  it('queues a take with the words it was asked for with', async () => {
    await post('generate', { id: 'tap', acceptLicense: true });
    await post('generate', { id: 'tap' });
    await post('update', { id: 'tap', prompt: 'glass click', seconds: 2 });
    await post('generate', { id: 'tap' });
    work();
    expect(workers[0].jobs.at(-1)).toMatchObject([{ prompt: tap.prompt, seconds: 1, seed: 2 }]);
    work();
    expect(workers[0].jobs.at(-1)).toMatchObject([{ prompt: 'glass click', seconds: 2, seed: 1 }]);
  });

  it('stops a job by its process and goes on with the next; a crash is told', async () => {
    await post('generate', { id: 'door', acceptLicense: true });
    await post('generate', { id: 'door' });
    await post('generate', { id: 'tap' });
    const { jobs } = (await state()).state;
    await post('cancel', { job: jobs[1].job });
    expect(workers[0].killed).toBe(false);
    await post('cancel', { job: jobs[0].job });
    expect(workers[0].killed).toBe(true);
    expect((await state()).state.jobs).toMatchObject([{ id: 'tap', running: true }]);
    expect((await sound('door')).error).toBeUndefined();
    workers[1].die();
    expect((await sound('tap')).error).toContain('stopped');
    expect((await state()).state.jobs).toEqual([]);
  });

  it('writes the chosen take, again on another level, and keeps the file when reopened', async () => {
    await post('generate', { id: 'door', acceptLicense: true });
    work();
    const [take] = (await sound('door')).takes;
    const cut = { from: 0.1, to: 0.6, fadeIn: 0, fadeOut: 0.05, gain: 0 };
    expect((await post('pick', { id: 'door', take, cut })).status).toBe(200);
    expect(await sound('door')).toMatchObject({ state: 'accepted', pick: { take, ...cut } });
    const file = join(root, 'audio/door.wav');
    const normal = readFileSync(file);
    expect(normal).toHaveLength(44 + SAMPLE_RATE);
    const served = await fetch(`${base}file?id=door`);
    expect(Buffer.from(await served.arrayBuffer()).equals(normal)).toBe(true);
    await post('update', { id: 'door', level: 'quiet' });
    expect(readFileSync(file).equals(normal)).toBe(false);
    await post('unpick', { id: 'door' });
    expect((await sound('door')).state).toBe('choose');
    expect(readFileSync(file)).toHaveLength(normal.length);
  });

  it('deletes takes but the one in the game, and does not make a deleted one again', async () => {
    await post('generate', { id: 'door', acceptLicense: true });
    work();
    await post('generate', { id: 'door' });
    work();
    const [first, second] = (await sound('door')).takes;
    expect((await sound('door')).prompts).toEqual({ [first]: door.prompt, [second]: door.prompt });
    const cut = { from: 0, to: 0.5, fadeIn: 0, fadeOut: 0, gain: 0 };
    await post('pick', { id: 'door', take: first, cut });
    expect((await post('delete', { id: 'door', takes: [first] })).status).toBe(409);
    expect((await post('delete', { id: 'door', takes: [second] })).status).toBe(200);
    expect((await sound('door')).takes).toEqual([first]);
    await post('generate', { id: 'door' });
    expect(workers[0].jobs.at(-1)!.map(take => take.seed)).toEqual([3]);
  });

  it("keeps the game's own sound as the first take, once", async () => {
    mkdirSync(join(root, 'audio'));
    const file = join(root, 'audio/door.wav');
    writeFileSync(file, encodeWav16(tone, SAMPLE_RATE));
    expect(await sound('door')).toMatchObject({ state: 'choose', takes: ['original'] });
    await post('generate', { id: 'door', acceptLicense: true });
    work();
    await post('generate', { id: 'door' });
    work();
    const { takes } = await sound('door');
    expect(takes).toHaveLength(3);
    expect(takes[0]).toBe('original');
    const cut = { from: 0, to: 0.5, fadeIn: 0, fadeOut: 0, gain: 0 };
    await post('pick', { id: 'door', take: takes[1], cut });
    await post('delete', { id: 'door', takes: ['original'] });
    await post('unpick', { id: 'door' });
    expect((await sound('door')).takes).toEqual(takes.slice(1));
    // There was none before the first pick: what is reopened is no original.
    writeTake(join(root, '.pix3/sounds/takes/tap/a.wav'), tone, { source: 'a.wav' });
    await post('pick', { id: 'tap', take: 'a', cut });
    await post('unpick', { id: 'tap' });
    expect((await sound('tap')).takes).toEqual(['a']);
  });

  it('says whether an agent is waiting for comments', async () => {
    expect((await state()).state.agentWaiting).toBe(false);
    const waiting = waitForComment(root, 5000);
    expect((await state()).state.agentWaiting).toBe(true);
    await post('update', { id: 'door', comment: 'too high' });
    expect((await sound('door')).given).toBe(false);
    expect(await waiting).toBe(true);
    expect((await sound('door')).given).toBe(true);
    await post('update', { id: 'door', comment: '' });
    await post('update', { id: 'door', comment: 'too high' });
    expect((await sound('door')).given).toBe(false);
    expect((await state()).state.agentWaiting).toBe(false);
  });

  it('refuses a broken cut or change and leaves the files alone', async () => {
    await post('generate', { id: 'door', acceptLicense: true });
    work();
    const [take] = (await sound('door')).takes;
    const list = readFileSync(join(root, 'design/sounds.json'), 'utf8');
    for (const [path, body] of [
      ['pick', { id: 'door', take, cut: { from: 1, to: 0, fadeIn: 0, fadeOut: 0, gain: 0 } }],
      ['pick', { id: 'door', take, cut: {} }],
      ['pick', { id: 'door', take: '../../x', cut: {} }],
      ['update', { id: 'door', seconds: 1.5 }],
      ['update', { id: 'door', prompt: ' ' }],
      ['update', { id: 'nope', prompt: 'x' }],
      ['nope', {}],
    ] as const)
      expect((await post(path, body)).status, path).toBeGreaterThanOrEqual(400);
    expect(readFileSync(join(root, 'design/sounds.json'), 'utf8')).toBe(list);
    expect((await sound('door')).version).toBeNull();
  });

  it('keeps a comment for the agent and takes a file as a take', async () => {
    await post('update', { id: 'door', comment: ' too long ' });
    expect(readSounds(root).sounds[0].comment).toBe('too long');
    expect((await sound('door')).state).toBe('rework');
    await post('update', { id: 'door', comment: '' });
    const response = await fetch(`${base}import?id=door&name=My%20door.wav`, {
      method: 'POST',
      body: encodeWav16(tone, SAMPLE_RATE) as BodyInit,
    });
    const { take } = (await response.json()) as { take: string };
    expect(take).toMatch(/^My-door-[0-9a-f]{8}$/);
    expect(await sound('door')).toMatchObject({ state: 'choose', takes: [take] });
    expect((await fetch(`${base}take?id=door&take=${take}`)).headers.get('content-type')).toBe(
      'audio/wav'
    );
  });

  it('answers 204 until something changes, and names what is wrong in the list', async () => {
    const { tag } = await state();
    expect((await fetch(`${base}state?tag=${tag}`)).status).toBe(204);
    writeFileSync(join(root, 'design/sounds.json'), '{');
    const changed = (await (await fetch(`${base}state?tag=${tag}`)).json()) as LabStateAnswer;
    expect(changed.state.problem).toContain('design/sounds.json');
  });
});
