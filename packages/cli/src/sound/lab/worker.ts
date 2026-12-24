import { SOUND_MODEL } from '../catalog.ts';
import { openGenerator, type SoundGenerator } from '../generator.ts';
import { ensureInstalled } from '../store.ts';
import { generateTakes, type TakeRequest } from '../takes.ts';

/**
 * The lab's generator, a process of its own: the model takes ~10 s to load and up to 3 GB, so it
 * stays loaded between requests and goes away (killed by `server.ts`) without the dev server.
 */

export type WorkerMessage =
  | { readonly type: 'note'; readonly line: string }
  | { readonly type: 'take' }
  | { readonly type: 'done' }
  | { readonly type: 'error'; readonly message: string };

const send = (message: WorkerMessage): void => void process.send?.(message);

let generator: Promise<SoundGenerator> | null = null;
const load = async (): Promise<SoundGenerator> => {
  await ensureInstalled(SOUND_MODEL, process.env, line =>
    send({ type: 'note', line: line.trim() })
  );
  send({ type: 'note', line: 'Loading the model…' });
  return openGenerator(SOUND_MODEL, process.env);
};

process.on('message', (takes: readonly TakeRequest[]) => {
  void (async () => {
    try {
      const ready = await (generator ??= load());
      send({ type: 'note', line: 'Generating…' });
      for (const take of takes) {
        await generateTakes(SOUND_MODEL, ready, [take], () => {});
        send({ type: 'take' });
      }
      send({ type: 'done' });
    } catch (error) {
      generator = null;
      send({ type: 'error', message: error instanceof Error ? error.message : String(error) });
    }
  })();
});
process.on('disconnect', () => process.exit());
