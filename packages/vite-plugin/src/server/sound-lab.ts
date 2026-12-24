import { statSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { findPackageDir } from '../dev-info.ts';
import { HttpError } from './http.ts';

/**
 * `/__pix3/api/sound/*`: the sound lab of the project's `@pix3/cli` (`dist/sound-lab/server.js`,
 * source `packages/cli/src/sound/lab/server.ts`), loaded on the first request and again when the
 * file changed (the CLI updated or rebuilt under a running dev server). The CLI owns the
 * list of sounds and the generator, so the lab does exactly what `pix3 sound` does, and this
 * package does not depend on it: a project without the CLI has no lab.
 */

/** Keep in step with `SoundLab` in the CLI's `server.ts`. */
interface SoundLab {
  handle(req: IncomingMessage, res: ServerResponse, path: string, query: URLSearchParams): void;
  /** Not in the first labs. */
  busy?(): boolean;
  close(): void;
}
interface SoundLabModule {
  createSoundLab(options: { readonly root: string }): SoundLab;
}

export class SoundLabHost {
  private readonly root: string;
  private lab: Promise<SoundLab> | null = null;
  /** `lab` once it is there. */
  private opened: SoundLab | null = null;
  private loadedAt = 0;

  constructor(root: string) {
    this.root = root;
  }

  async handle(req: IncomingMessage, res: ServerResponse, path: string, url: URL): Promise<void> {
    const { file, changedAt } = this.find();
    // A new lab takes over when the old one has made what it was asked for.
    if (changedAt !== this.loadedAt && !this.opened?.busy?.()) {
      void this.close();
      this.loadedAt = changedAt;
    }
    this.lab ??= this.open(`${pathToFileURL(file).href}?t=${changedAt}`);
    let lab: SoundLab;
    try {
      lab = await this.lab;
    } catch (error) {
      this.lab = null; // the next request tries again
      throw error;
    }
    this.opened = lab;
    lab.handle(req, res, path, url.searchParams);
  }

  async close(): Promise<void> {
    const old = this.lab;
    this.lab = this.opened = null;
    (await old?.catch(() => null))?.close();
  }

  private find(): { file: string; changedAt: number } {
    const dir = findPackageDir(this.root, '@pix3/cli');
    const file = join(dir ?? '', 'dist', 'sound-lab', 'server.js');
    const stat = dir ? statSync(file, { throwIfNoEntry: false }) : undefined;
    if (!stat)
      throw new HttpError(
        404,
        'no_sound_lab',
        dir
          ? 'This @pix3/cli has no sound lab: update it.'
          : 'The sound lab needs @pix3/cli in the project: npm i -D @pix3/cli'
      );
    return { file, changedAt: stat.mtimeMs };
  }

  private async open(url: string): Promise<SoundLab> {
    const module = (await import(url)) as SoundLabModule;
    return module.createSoundLab({ root: this.root });
  }
}
