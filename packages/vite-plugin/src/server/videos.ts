import { createReadStream, createWriteStream, existsSync } from 'node:fs';
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { join } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

import { HttpError, isRecord } from './http.ts';

/**
 * `/__pix3/api/videos*`: the takes Record mode makes on the game's page
 * (`player/debug/record/`), kept in `.pix3/videos/` — `<take>.mp4`, a contact sheet `<take>.png`,
 * and `<file>.json` beside each with what the recorder knows. A take is never overwritten: a second
 * `level-1` is `level-1-2`.
 */

const TYPES: Readonly<Record<string, string>> = { mp4: 'video/mp4', png: 'image/png' };
const NAME = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
/** A saved file's name: a take's, perhaps numbered, and its type. */
const FILE = /^[a-z0-9][a-z0-9._-]*$/i;
const MAX_BYTES = 1024 * 1024 * 1024;

export class VideoStore {
  private readonly dir: string;
  /** Names being written, so two uploads of one name do not both see it free. */
  private readonly taken = new Set<string>();

  constructor(root: string) {
    this.dir = join(root, '.pix3', 'videos');
  }

  /** `{videos}`, newest first. */
  async list(): Promise<Record<string, unknown>> {
    const videos: Record<string, unknown>[] = [];
    for (const file of await readdir(this.dir).catch(() => [])) {
      if (!file.endsWith('.json')) continue;
      try {
        const meta = JSON.parse(await readFile(join(this.dir, file), 'utf8')) as unknown;
        // The person deletes takes in the file manager; the description may outlive its file.
        const media = file.slice(0, -'.json'.length);
        if (isRecord(meta) && existsSync(join(this.dir, media))) {
          videos.push({ ...meta, ...this.place(media) });
        }
      } catch {
        // Half-written or edited by hand.
      }
    }
    videos.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    return { videos };
  }

  /** `PUT videos?name=&type=mp4|png&meta=<json>`: the body as a new file. */
  async save(req: IncomingMessage, url: URL): Promise<Record<string, unknown>> {
    const wanted = url.searchParams.get('name') ?? '';
    const type = url.searchParams.get('type') ?? 'mp4';
    if (!NAME.test(wanted)) {
      throw new HttpError(400, 'bad_name', 'A take is named with letters, digits, ".", "_", "-".');
    }
    if (!Object.hasOwn(TYPES, type)) throw new HttpError(400, 'bad_type', 'mp4 or png.');
    let meta: unknown;
    try {
      meta = JSON.parse(url.searchParams.get('meta') ?? '{}');
    } catch {
      meta = null;
    }
    if (!isRecord(meta)) throw new HttpError(400, 'bad_meta', '`meta` must be a JSON object.');

    await mkdir(this.dir, { recursive: true });
    const name = this.reserve(wanted, type);
    const file = `${name}.${type}`;
    const part = join(this.dir, `${file}.part`);
    try {
      let bytes = 0;
      const limit = new Transform({
        transform(chunk: Buffer, _encoding, done) {
          bytes += chunk.length;
          if (bytes > MAX_BYTES) done(new HttpError(413, 'too_large', 'A take is at most 1 GB.'));
          else done(null, chunk);
        },
      });
      await pipeline(req, limit, createWriteStream(part));
      if (bytes === 0) throw new HttpError(400, 'empty', 'The body is empty.');
      const saved = { ...meta, name, bytes, createdAt: new Date().toISOString() };
      await rename(part, join(this.dir, file));
      await writeFile(join(this.dir, `${file}.json`), `${JSON.stringify(saved, null, 2)}\n`);
      return { ...saved, ...this.place(file) };
    } finally {
      this.taken.delete(file);
      await rm(part, { force: true });
    }
  }

  /** `GET videos/file?file=`: a take's bytes (the panel's link, a cut of an earlier take). */
  async send(res: ServerResponse, url: URL, head: boolean): Promise<void> {
    const file = url.searchParams.get('file') ?? '';
    const type = file.slice(file.lastIndexOf('.') + 1);
    const path = join(this.dir, file);
    const info =
      FILE.test(file) && Object.hasOwn(TYPES, type) ? await stat(path).catch(() => null) : null;
    if (!info?.isFile()) throw new HttpError(404, 'not_found', 'No such take.');
    res.writeHead(200, {
      'Content-Type': TYPES[type],
      'Content-Length': info.size,
      'Cache-Control': 'no-store',
    });
    if (head) res.end();
    // A viewer that closes the tab mid-way is not an error.
    else await pipeline(createReadStream(path), res).catch(() => undefined);
  }

  /** Where the agent finds it: the absolute path on this machine, and the route's URL key. */
  private place(file: string): { file: string; path: string } {
    return { file, path: join(this.dir, file) };
  }

  private reserve(wanted: string, type: string): string {
    for (let n = 1; ; n += 1) {
      const name = n === 1 ? wanted : `${wanted}-${n}`;
      const file = `${name}.${type}`;
      if (this.taken.has(file) || existsSync(join(this.dir, file))) continue;
      this.taken.add(file);
      return name;
    }
  }
}
