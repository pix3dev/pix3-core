import type { Object3D, Texture } from 'three';
import type { NodeBase } from '../nodes/NodeBase';
import type { AssetLoader, LoadTextureOptions } from './AssetLoader';

/** What a node needs of the {@link AssetLoader} to load the files it names. */
export type NodeFileLoader = Pick<
  AssetLoader,
  'loadTexture' | 'loadAnimationResource' | 'loadSpineAsset' | 'loadAsset'
>;

/** One place in a node that shows a file: a sprite's texture, a button's hover skin, a model. */
export interface NodeFile {
  /** What the file is, for the warning when it does not load. */
  readonly kind: 'texture' | 'frames' | 'animation' | 'skeleton' | 'model';
  /** The file the node names now, or null for none. */
  path(): string | null;
  /**
   * Load it and show it. `current()` turns false when the node has moved on to another file (or is
   * gone): ask after every wait, and show nothing then.
   */
  load(loader: NodeFileLoader, path: string, current: () => boolean): Promise<void>;
  /** The node names no file here any more: take the shown one off. */
  clear(): void;
  /**
   * What draws this place. Hidden while its first file loads: nothing beats a flat white quad for
   * the frames an image takes (64 of them when a script fills a board).
   */
  readonly mesh?: Object3D;
}

/** A {@link NodeFile} that is one picture. `show(null)` takes it off. */
export const picture = (spec: {
  path: () => string | null;
  show: (texture: Texture | null) => void;
  mesh?: Object3D;
  options?: LoadTextureOptions;
}): NodeFile => ({
  kind: 'texture',
  path: spec.path,
  load: async (loader, path, current) => {
    const texture = await (spec.options
      ? loader.loadTexture(path, spec.options)
      : loader.loadTexture(path));
    if (current()) spec.show(texture);
  },
  clear: () => spec.show(null),
  mesh: spec.mesh,
});

/** The warning for a file that did not load: what it was for, on which node, and the path. */
export function warnNotLoaded(node: NodeBase, what: string, path: string, error: unknown): void {
  const { type, nodeId } = node;
  console.warn(`[${type}] Error loading ${what} for ${type} "${nodeId}" from "${path}":`, error);
}

interface FileRequest {
  /** `undefined`: what is up is not the file the node names, which waits for a running scene. */
  readonly path: string | null | undefined;
  done: Promise<void>;
  loading: boolean;
  failed: boolean;
  /** The mesh waiting for the place's first file; null once it is up. */
  hidden: Object3D | null;
}

/** A place where nothing is on its way. */
const settled = (path: string | null | undefined): FileRequest => ({
  path,
  done: Promise.resolve(),
  loading: false,
  failed: false,
  hidden: null,
});

/**
 * The files a node names, and what of them it shows. One operation keeps the two in step:
 * {@link load}. The `SceneLoader` calls it for a scene's nodes, `NodeBase` when a node joins a
 * running scene, a node's own setters when a script assigns another path, the locale walk when a
 * localized key means another file. So a picture is shown the same way wherever its path came from.
 *
 * A node type with files declares them, `this.files = new NodeFiles(this, { … })`, calls
 * `refreshFiles()` in the setters of their paths, and adds its places to `node-files.spec.ts`.
 */
export class NodeFiles {
  private readonly requests = new Map<string, FileRequest>();

  constructor(
    private readonly node: NodeBase,
    private readonly files: Readonly<Record<string, NodeFile>>
  ) {}

  /**
   * Bring what the node shows in line with the files it names. Resolves when each of them is up, or
   * has failed: that one warns and leaves what was there. A file already asked for is not asked for
   * again (`retry`: except one that failed), and the newest path of a place wins whatever order the
   * loads land in.
   *
   * With no `loader` (a node outside a running scene) a changed path is only noted: whoever puts the
   * node on screen loads it then.
   */
  async load(loader: NodeFileLoader | null, { retry = false } = {}): Promise<void> {
    await Promise.all(Object.keys(this.files).map(name => this.sync(name, loader, retry)));
  }

  /** The file at `path` was written again: the places that show it ask for it anew. */
  async reload(path: string, loader: NodeFileLoader): Promise<void> {
    await Promise.all(
      Object.entries(this.files).map(([name, file]) => {
        const last = this.requests.get(name);
        const written = last?.path === path && file.path() === path;
        if (written) last.failed = true;
        return this.sync(name, loader, written);
      })
    );
  }

  /**
   * A script put a picture on by hand (`sprite.setTexture(...)`): it stands for the path the node
   * names now, so nothing loads over it until that path changes.
   */
  shown(name: string): void {
    const last = this.requests.get(name);
    this.requests.set(name, settled(this.files[name].path()));
    reveal(last);
  }

  /** What came was not all of the file (a flipbook without one of its pictures): a retry asks again. */
  incomplete(name: string): void {
    const last = this.requests.get(name);
    if (last) last.failed = true;
  }

  /** The file this place names is on its way: what shows now is the one before it, or nothing. */
  loading(name: string): boolean {
    return this.requests.get(name)?.loading === true;
  }

  private sync(name: string, loader: NodeFileLoader | null, retry: boolean): Promise<void> {
    const file = this.files[name];
    const path = file.path();
    const last = this.requests.get(name);
    if ((last ? last.path : null) === path && !(retry && loader && last?.failed)) {
      return last?.done ?? Promise.resolve();
    }
    if (path && loader) {
      const request: FileRequest = {
        ...settled(path),
        loading: true,
        hidden: last?.path === undefined ? (file.mesh ?? null) : last.hidden,
      };
      if (request.hidden) request.hidden.visible = false;
      this.requests.set(name, request);
      request.done = this.run(name, path, loader, request);
      return request.done;
    }
    if (!path) {
      this.requests.delete(name);
      file.clear();
    } else if (last) {
      this.requests.set(name, settled(undefined));
    }
    reveal(last);
    return Promise.resolve();
  }

  private async run(
    name: string,
    path: string,
    loader: NodeFileLoader,
    request: FileRequest
  ): Promise<void> {
    const file = this.files[name];
    const current = (): boolean => !this.node.isDisposed && this.requests.get(name) === request;
    // Paths a script assigns in one go (a skeleton, then its atlas) are one load.
    await Promise.resolve();
    if (!current()) return;
    try {
      await file.load(loader, path, current);
    } catch (error) {
      request.failed = true;
      if (current()) {
        warnNotLoaded(this.node, name === file.kind ? name : `${name} ${file.kind}`, path, error);
      }
    }
    request.loading = false;
    // Also after a failure: a visible flat placeholder beats a silent hole.
    if (current()) reveal(request);
  }
}

function reveal(request: FileRequest | undefined): void {
  if (request?.hidden) {
    request.hidden.visible = true;
    request.hidden = null;
  }
}
