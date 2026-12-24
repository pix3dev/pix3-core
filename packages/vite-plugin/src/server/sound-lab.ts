import { existsSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { findPackageDir } from '../dev-info.ts';
import { HttpError } from './http.ts';

/**
 * `/__pix3/api/sound/*`: the sound lab of the project's `@pix3/cli` (`dist/sound-lab/server.js`,
 * source `packages/cli/src/sound/lab/server.ts`), loaded on the first request. The CLI owns the
 * list of sounds and the generator, so the lab does exactly what `pix3 sound` does, and this
 * package does not depend on it: a project without the CLI has no lab.
 */

/** Keep in step with `SoundLab` in the CLI's `server.ts`. */
interface SoundLab {
  handle(req: IncomingMessage, res: ServerResponse, path: string, query: URLSearchParams): void;
  close(): void;
}
interface SoundLabModule {
  createSoundLab(options: { readonly root: string }): SoundLab;
}

export class SoundLabHost {
  private readonly root: string;
  private lab: Promise<SoundLab> | null = null;

  constructor(root: string) {
    this.root = root;
  }

  async handle(req: IncomingMessage, res: ServerResponse, path: string, url: URL): Promise<void> {
    this.lab ??= this.open();
    let lab: SoundLab;
    try {
      lab = await this.lab;
    } catch (error) {
      this.lab = null; // installed since? the next request looks again
      throw error;
    }
    lab.handle(req, res, path, url.searchParams);
  }

  async close(): Promise<void> {
    const lab = await this.lab?.catch(() => null);
    this.lab = null;
    lab?.close();
  }

  private async open(): Promise<SoundLab> {
    const dir = findPackageDir(this.root, '@pix3/cli');
    const file = dir ? join(dir, 'dist', 'sound-lab', 'server.js') : null;
    if (!file || !existsSync(file))
      throw new HttpError(
        404,
        'no_sound_lab',
        dir
          ? 'This @pix3/cli has no sound lab: update it.'
          : 'The sound lab needs @pix3/cli in the project: npm i -D @pix3/cli'
      );
    const module = (await import(pathToFileURL(file).href)) as SoundLabModule;
    return module.createSoundLab({ root: this.root });
  }
}
