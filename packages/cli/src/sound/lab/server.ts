import { fork, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { basename, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { SOUND_MODEL } from '../catalog.ts';
import {
  buildSound,
  forgetGiven,
  givenComments,
  importTake,
  isAgentWaiting,
  keepOriginal,
  pickTake,
  readSounds,
  soundFile,
  soundState,
  updateSound,
  type ProjectSound,
} from '../project-sounds.ts';
import { acceptLicense, downloadBytes, isLicenseAccepted, isModelInstalled } from '../store.ts';
import {
  deleteTake,
  listTakes,
  nextSeed,
  requestTakes,
  takesDir,
  type TakeRequest,
} from '../takes.ts';
import type { LabJob, LabSound, LabState } from './api.ts';
import type { WorkerMessage } from './worker.ts';

/**
 * The sound lab's server half: `@pix3/vite-plugin` loads it from the project's `@pix3/cli` and
 * mounts it at `/__pix3/api/sound/` behind its own guard (host, origin, `X-Pix3`). Everything it
 * does to the project goes through the functions `pix3 sound` uses, so the page and an agent on
 * the command line work on the same list, at the same time.
 *
 * | Route | |
 * |---|---|
 * | `GET client.js` | the page's half (`client.ts`) |
 * | `GET state?tag=` | `LabStateAnswer`; 204 while nothing changed |
 * | `GET take?id=&take=`, `GET file?id=` | a take, the finished sound: WAV |
 * | `POST update` | `{id, prompt?, seconds?, level?, loop?, comment?}` |
 * | `POST generate` | `{id, acceptLicense?}`: one more take of the prompt as it is now, queued |
 * | `POST cancel` | `{job}` |
 * | `POST pick` | `{id, take, cut}` → the finished file is written |
 * | `POST delete` | `{id, takes}`: take names, not the one in the game |
 * | `POST unpick` | `{id}`: the choice is open again, the file stays |
 * | `POST import?id=&name=` | a sound file's bytes as one more take |
 */

const MAX_JSON = 1 << 20;
const MAX_IMPORT = 1 << 26;
/** The model is let go after this long without work. */
const IDLE_MS = 5 * 60_000;
/** Waiting for one sound: more is a stuck key. */
const MAX_QUEUED = 16;

/** The generator process; `worker.ts` behind `fork` outside the tests. */
export interface LabWorker {
  send(takes: TakeRequest[]): void;
  kill(): void;
}
export type OpenLabWorker = (on: (message: WorkerMessage) => void, onExit: () => void) => LabWorker;

const FROM_SOURCE = import.meta.url.endsWith('.ts');
const beside = (name: string): string =>
  fileURLToPath(new URL(`./${name}.${FROM_SOURCE ? 'ts' : 'js'}`, import.meta.url));

const forkWorker =
  (env: NodeJS.ProcessEnv): OpenLabWorker =>
  (on, onExit) => {
    // Vite's own flags (`--inspect`) are not the worker's.
    const child: ChildProcess = fork(beside('worker'), [], { env, execArgv: [] });
    child.on('message', message => on(message as WorkerMessage));
    child.on('error', onExit);
    child.on('exit', onExit);
    return { send: takes => void child.send(takes), kill: () => void child.kill() };
  };

export interface SoundLab {
  /** `path` is what follows `/api/sound/`. */
  handle(req: IncomingMessage, res: ServerResponse, path: string, query: URLSearchParams): void;
  /** Generating: closing it now would lose the takes asked for. */
  busy(): boolean;
  close(): void;
}

class RequestError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

interface Job {
  readonly job: number;
  readonly id: string;
  /** As they were when the button was pressed: the next press may be for other words. */
  readonly prompt: string;
  readonly seconds: number;
  note: string;
}

const readBody = async (req: IncomingMessage, limit: number): Promise<Buffer> => {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > limit) throw new RequestError(413, 'The file is too large.');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
};

export const createSoundLab = (options: {
  readonly root: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly openWorker?: OpenLabWorker;
}): SoundLab => {
  const { root, env = process.env } = options;
  const openWorker = options.openWorker ?? forkWorker(env);
  const model = SOUND_MODEL;

  // --- generation: one take at a time, in the order asked ---
  let lastJob = 0;
  const queue: Job[] = [];
  const failures = new Map<string, string>();
  let running: Job | null = null;
  let worker: LabWorker | null = null;
  let idle: ReturnType<typeof setTimeout> | undefined;

  const stopWorker = (): void => {
    clearTimeout(idle);
    const old = worker;
    worker = null; // first: its exit is then no news
    old?.kill();
  };

  const finish = (error?: string): void => {
    if (running && error) failures.set(running.id, error);
    running = null;
    next();
  };

  const startWorker = (): LabWorker => {
    const mine: LabWorker = openWorker(
      message => {
        if (worker !== mine || !running) return;
        if (message.type === 'note') running.note = message.line;
        else finish(message.type === 'error' ? message.message : undefined);
      },
      () => {
        if (worker !== mine) return;
        worker = null;
        if (running) finish('The generator stopped: is there 3 GB of free memory?');
      }
    );
    return mine;
  };

  const next = (): void => {
    clearTimeout(idle);
    if (running) return;
    const job = queue.shift();
    if (!job) {
      idle = setTimeout(stopWorker, IDLE_MS);
      idle.unref();
      return;
    }
    running = job;
    try {
      soundOf(job.id); // still in the list
      const takes = requestTakes(model, takesDir(root, job.id), job, {
        first: nextSeed(model, root, job),
        count: 1,
      });
      worker ??= startWorker();
      worker.send(takes);
    } catch (error) {
      finish(error instanceof Error ? error.message : String(error));
    }
  };

  const soundOf = (id: unknown): ProjectSound => {
    const sound = readSounds(root).sounds.find(entry => entry.id === id);
    if (!sound) throw new RequestError(404, `No sound "${String(id)}" in the list.`);
    return sound;
  };

  const takeOf = (id: string, name: unknown) => {
    const take = listTakes(root, id).find(entry => entry.name === name);
    if (!take) throw new RequestError(404, `No take "${String(name)}" of ${id} on this machine.`);
    return take;
  };

  const version = (file: string): string | null => {
    const stat = statSync(join(root, file), { throwIfNoEntry: false });
    return stat ? `${stat.mtimeMs}-${stat.size}` : null;
  };

  const state = (): LabState => {
    const jobs = [...(running ? [running] : []), ...queue].map(
      ({ job, id, note }): LabJob => ({ job, id, note, running: job === running?.job })
    );
    const about = {
      title: model.title,
      installed: isModelInstalled(model, env),
      licenseAccepted: isLicenseAccepted(model, env),
      license: model.license,
      downloadBytes: downloadBytes(model),
    };
    try {
      const given = givenComments(root);
      const sounds = readSounds(root).sounds.map((sound): LabSound => {
        const error = failures.get(sound.id);
        keepOriginal(root, sound);
        const takes = listTakes(root, sound.id);
        return {
          ...sound,
          state: soundState(root, sound),
          target: soundFile(sound),
          version: version(soundFile(sound)),
          takes: takes.map(take => take.name),
          prompts: Object.fromEntries(
            takes.flatMap(({ name, origin }) => ('prompt' in origin ? [[name, origin.prompt]] : []))
          ),
          given: given(sound),
          ...(error ? { error } : {}),
        };
      });
      return { sounds, jobs, model: about, agentWaiting: isAgentWaiting(root) };
    } catch (error) {
      const problem = error instanceof Error ? error.message : String(error);
      return { sounds: [], jobs, model: about, problem };
    }
  };

  type Body = Readonly<Record<string, unknown>>;
  const actions: Record<string, (body: Body) => void> = {
    update: body => {
      const { id } = soundOf(body.id);
      if (typeof body.comment === 'string') forgetGiven(root, id);
      const sound = updateSound(root, id, entry => {
        const target: Record<string, unknown> = entry as unknown as Record<string, unknown>;
        for (const key of ['prompt', 'seconds', 'level', 'loop'])
          if (body[key] !== undefined) target[key] = body[key];
        if (entry.loop === false) delete entry.loop;
        if (typeof body.comment === 'string') {
          if (body.comment.trim()) entry.comment = body.comment.trim();
          else delete entry.comment;
        }
      });
      if (body.level !== undefined || body.loop !== undefined) buildSound(root, sound);
    },
    generate: body => {
      const { id, prompt, seconds } = soundOf(body.id);
      if (!isLicenseAccepted(model, env)) {
        if (body.acceptLicense !== true)
          throw new RequestError(409, 'The license of the model is not accepted yet.');
        acceptLicense(model, env);
      }
      if (queue.filter(job => job.id === id).length >= MAX_QUEUED)
        throw new RequestError(409, `${MAX_QUEUED} takes of ${id} are waiting already.`);
      failures.delete(id);
      queue.push({ job: (lastJob += 1), id, prompt, seconds, note: 'Waiting…' });
      next();
    },
    cancel: body => {
      const waiting = queue.findIndex(({ job }) => job === body.job);
      if (waiting >= 0) queue.splice(waiting, 1);
      if (running && running.job === body.job) {
        // The model cannot be interrupted, its process can.
        stopWorker();
        finish();
      }
    },
    pick: body => {
      const { id } = soundOf(body.id);
      pickTake(root, id, takeOf(id, body.take), body.cut as Parameters<typeof pickTake>[3]);
    },
    delete: body => {
      const { id, pick } = soundOf(body.id);
      if (!Array.isArray(body.takes)) throw new RequestError(400, '"takes" is a list of names.');
      if (pick && body.takes.includes(pick.take))
        throw new RequestError(409, 'This take is in the game: use another one first.');
      for (const take of body.takes.map(name => takeOf(id, name))) deleteTake(take);
    },
    unpick: body => {
      updateSound(root, soundOf(body.id).id, entry => {
        delete entry.pick;
      });
    },
  };

  const json = (res: ServerResponse, status: number, body: unknown): void => {
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    });
    res.end(JSON.stringify(body));
  };
  const file = (res: ServerResponse, path: string, type: string): void => {
    if (!existsSync(path)) throw new RequestError(404, 'No such file.');
    res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store' });
    res.end(readFileSync(path));
  };

  const route = async (
    req: IncomingMessage,
    res: ServerResponse,
    path: string,
    query: URLSearchParams
  ): Promise<void> => {
    if (req.method === 'GET') {
      switch (path) {
        case 'client.js':
          return file(res, beside('client'), 'text/javascript; charset=utf-8');
        case 'state': {
          const now = state();
          const tag = createHash('sha1').update(JSON.stringify(now)).digest('hex');
          if (query.get('tag') !== tag) return json(res, 200, { tag, state: now });
          res.writeHead(204, { 'Cache-Control': 'no-store' });
          res.end();
          return;
        }
        case 'take':
          return file(
            res,
            takeOf(soundOf(query.get('id')).id, query.get('take')).path,
            'audio/wav'
          );
        case 'file':
          return file(res, join(root, soundFile(soundOf(query.get('id')))), 'audio/wav');
      }
    }
    if (req.method === 'POST' && path === 'import') {
      const { id } = soundOf(query.get('id'));
      const name = basename(query.get('name') || 'sound.wav');
      const temp = mkdtempSync(join(tmpdir(), 'pix3-sound-'));
      try {
        const copy = join(temp, `in${extname(name)}`);
        writeFileSync(copy, await readBody(req, MAX_IMPORT));
        return json(res, 200, { take: importTake(root, id, copy, { name }) });
      } finally {
        rmSync(temp, { recursive: true, force: true });
      }
    }
    if (req.method === 'POST' && Object.hasOwn(actions, path)) {
      let body: unknown;
      try {
        body = JSON.parse((await readBody(req, MAX_JSON)).toString('utf8'));
      } catch (error) {
        throw error instanceof RequestError ? error : new RequestError(400, 'Not JSON.');
      }
      if (typeof body !== 'object' || body === null) throw new RequestError(400, 'Not an object.');
      actions[path](body as Body);
      return json(res, 200, {});
    }
    throw new RequestError(404, 'Not found.');
  };

  return {
    handle: (req, res, path, query) => {
      route(req, res, path, query).catch((error: unknown) => {
        if (res.headersSent) return void res.destroy();
        req.resume();
        const message = error instanceof Error ? error.message : String(error);
        // The rest are the messages `pix3 sound` prints: a list that is wrong, a silent file.
        json(res, error instanceof RequestError ? error.status : 422, { error: 'sound', message });
      });
    },
    busy: () => running !== null,
    close: () => {
      queue.length = 0;
      running = null;
      stopWorker();
    },
  };
};
