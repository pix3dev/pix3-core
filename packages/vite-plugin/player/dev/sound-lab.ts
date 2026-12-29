import {
  getActiveLocalization,
  type AssetLoader,
  type AudioService,
  type LocaleTable,
} from '@pix3/runtime';

/**
 * Opens the sound lab over the running game. The lab itself (page, server, generator) is the
 * project's `@pix3/cli` (`packages/cli/src/sound/lab/`), served at `/__pix3/api/sound/`; here is
 * what ties it to the game: which sounds play now, and a changed file read again.
 */

/** What the lab needs of the game (of `installDevTools`' context). */
export interface GameSounds {
  readonly audio: AudioService;
  readonly assets: AssetLoader;
}

/** Keep in step with `SoundLabHost` in `packages/cli/src/sound/lab/client.ts`. */
interface SoundLabHost {
  readonly api: string;
  readonly played: () => readonly string[];
  readonly changed: (file: string) => void;
  readonly onClose: () => void;
}
interface SoundLabModule {
  readonly mountSoundLab: (host: SoundLabHost) => () => void;
}

const OPEN_KEY = 'pix3:sound-lab:open';

const remember = (open: boolean): void => {
  try {
    if (open) sessionStorage.setItem(OPEN_KEY, '1');
    else sessionStorage.removeItem(OPEN_KEY);
  } catch {
    // Closed after a reload, then.
  }
};

export const wasSoundLabOpen = (): boolean => {
  try {
    return sessionStorage.getItem(OPEN_KEY) === '1';
  } catch {
    return false;
  }
};

/**
 * What the game starts while the lab is open, taken at the call: many effects are over in less than
 * a tenth of a second, so asking now and then what plays would miss them.
 */
export const listen = (
  audio: Pick<AudioService, 'play'> | null
): { readonly take: () => readonly string[]; readonly stop: () => void } => {
  if (!audio) return { take: () => [], stop: () => undefined };
  let started: string[] = [];
  const play = audio.play;
  audio.play = (buffer, options) => {
    if (options?.resourcePath) started.push(options.resourcePath);
    return play.call(audio, buffer, options);
  };
  return {
    take: () => {
      const taken = started;
      started = [];
      return taken;
    },
    stop: () => {
      audio.play = play;
    },
  };
};

/** The game reads a file again that the lab changed: a sound, or the locale table of a new recording. */
export const readAgain = async (
  assets: Pick<AssetLoader, 'reloadAudio' | 'getResourceManager'>,
  file: string
): Promise<void> => {
  const locale = /^locales\/(.+)\.json$/.exec(file)?.[1];
  if (locale === undefined) return assets.reloadAudio(`res://${file}`);
  const text = await assets.getResourceManager().readText(`res://${file}`);
  const { $meta: meta, ...table } = JSON.parse(text) as { $meta?: LocaleTable['meta'] } & Pick<
    LocaleTable,
    'strings' | 'sprites' | 'voices'
  >;
  getActiveLocalization()?.setTable({ locale, meta, ...table });
};

let opened: Promise<void> | null = null;

export const openSoundLab = (link: {
  readonly editorUrl: string;
  readonly game: GameSounds | null;
  readonly say: (text: string) => void;
}): Promise<void> =>
  (opened ??= (async () => {
    const { editorUrl, game } = link;
    const api = `${editorUrl}api/sound/`;
    const forget = (): void => {
      opened = null;
      remember(false);
    };
    try {
      const response = await fetch(`${api}client.js`);
      if (!response.ok) {
        const answer = (await response.json().catch(() => null)) as {
          error?: string;
          message?: string;
        } | null;
        // The router's own 404: the page is newer than the server, which runs since before an update.
        if (answer?.error === 'not_found')
          throw new Error('Restart the dev server (npm run dev): it is older than the sound lab');
        throw new Error(answer?.message ?? `HTTP ${response.status}`);
      }
      const lab = (await import(/* @vite-ignore */ `${api}client.js`)) as SoundLabModule;
      const heard = listen(game?.audio ?? null);
      lab.mountSoundLab({
        api,
        played: heard.take,
        changed: file => {
          if (!game) return;
          readAgain(game.assets, file).catch((error: unknown) => {
            console.warn(`[pix3] The game keeps the old ${file}:`, error);
          });
        },
        onClose: () => {
          heard.stop();
          forget();
        },
      });
      remember(true);
    } catch (error) {
      forget();
      link.say(error instanceof Error ? error.message : String(error));
    }
  })());
