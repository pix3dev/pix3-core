import { realpathSync } from 'node:fs';

/**
 * Who answers `GET <url>__pix3/api/hello`. `.pix3/dev.json` outlives a crashed dev server and the
 * port is then free for anyone: a 200 proves nothing (an SPA server answers `index.html` to every
 * path), and another Pix3 project on the same port is a different editor. So the body has to be
 * the plugin's (`versions.plugin`, `revision`, `root`, which every 2.x sends) and, when the
 * caller has a project, its `root` has to be that project.
 *
 * The plugin carries its own copy (`packages/vite-plugin/src/build/hello.ts`); keep the two in step.
 */

export type HelloAnswer =
  | { readonly status: 'pix3' }
  /** No Pix3 editor of this project there; `reason` completes "<url> …". */
  | { readonly status: 'absent'; readonly reason: string }
  /** The connection was accepted and nothing came back in time: alive and busy. */
  | { readonly status: 'timeout' };

const realPathOrNull = (path: string): string | null => {
  try {
    return realpathSync.native(path);
  } catch {
    return null;
  }
};

/** A server root this machine does not have (a container, WSL) cannot be compared: accepted. */
const isOtherProject = (serverRoot: string, root: string): boolean => {
  const theirs = realPathOrNull(serverRoot);
  return theirs !== null && theirs !== realPathOrNull(root);
};

const causeOf = (error: unknown): string => {
  const cause = (error as { cause?: { code?: unknown; message?: unknown } } | null)?.cause;
  if (typeof cause?.code === 'string') return cause.code;
  if (typeof cause?.message === 'string') return cause.message;
  return error instanceof Error ? error.message : String(error);
};

/** Ask the server at `url` (the game's URL, Vite's `base` included). Never throws. */
export const askHello = async (
  url: string,
  options: {
    /** The project the server must be serving; left out when there is none here (Remote SSH). */
    readonly root?: string;
    readonly timeoutMs: number;
    readonly fetch?: typeof fetch;
  }
): Promise<HelloAnswer> => {
  let text: string;
  try {
    const response = await (options.fetch ?? fetch)(
      `${url.endsWith('/') ? url : `${url}/`}__pix3/api/hello`,
      { signal: AbortSignal.timeout(options.timeoutMs) }
    );
    if (!response.ok) {
      return { status: 'absent', reason: `is not a Pix3 dev server (HTTP ${response.status})` };
    }
    text = await response.text();
  } catch (error) {
    if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) {
      return { status: 'timeout' };
    }
    return { status: 'absent', reason: `does not answer (${causeOf(error)})` };
  }
  let body: { root?: unknown; revision?: unknown; versions?: { plugin?: unknown } | null } | null;
  try {
    body = JSON.parse(text) as typeof body;
  } catch {
    body = null;
  }
  if (
    typeof body?.root !== 'string' ||
    typeof body.revision !== 'string' ||
    typeof body.versions?.plugin !== 'string'
  ) {
    return { status: 'absent', reason: 'is not a Pix3 dev server (another program has the port)' };
  }
  if (options.root !== undefined && isOtherProject(body.root, options.root)) {
    return { status: 'absent', reason: `serves another Pix3 project (${body.root})` };
  }
  return { status: 'pix3' };
};
