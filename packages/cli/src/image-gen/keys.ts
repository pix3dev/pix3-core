import { join } from 'node:path';

import { pix3Home } from '../editor/paths.ts';
import { readTextOrNull } from '../fs-util.ts';
import type { Provider } from './models.ts';

/**
 * Where `pix3 image` finds an API key: the environment, then the files the editor's Asset
 * Generator writes — `~/.pix3/keys.json`, then `.pix3/local/keys.json` of the project. The CLI does
 * not depend on the plugin, so this is a second reader of `vite-plugin/src/server/image-keys.ts`'s
 * format; `image-gen.spec.ts` reads what that one wrote. A key is never printed.
 */

export const KEY_ENV: Readonly<Record<Provider, string>> = {
  gemini: 'GEMINI_API_KEY',
  openai: 'OPENAI_API_KEY',
};

export interface FoundKey {
  readonly key: string;
  readonly source: string;
}

const fromFile = (path: string, provider: Provider): string => {
  try {
    const value = (JSON.parse(readTextOrNull(path) ?? '{}') as Record<string, unknown> | null)?.[
      provider
    ];
    return typeof value === 'string' ? value.trim() : '';
  } catch {
    return ''; // a broken file is no key; the message never quotes it
  }
};

export const findKey = (
  provider: Provider,
  env: NodeJS.ProcessEnv,
  projectRoot: string | null
): FoundKey | null => {
  const places: (() => FoundKey)[] = [
    () => ({ key: env[KEY_ENV[provider]]?.trim() ?? '', source: KEY_ENV[provider] }),
    () => ({
      key: fromFile(join(pix3Home(env), 'keys.json'), provider),
      source: '~/.pix3/keys.json',
    }),
  ];
  if (projectRoot) {
    const file = join(projectRoot, '.pix3', 'local', 'keys.json');
    places.push(() => ({ key: fromFile(file, provider), source: '.pix3/local/keys.json' }));
  }
  for (const place of places) {
    const found = place();
    if (!found.key) continue;
    // Checked here because `fetch` quotes a header value it refuses.
    if (!/^[\x21-\x7e]+$/.test(found.key))
      throw new Error(`the ${provider} key in ${found.source} has spaces or control characters`);
    return found;
  }
  return null;
};
