import {
  OrthographicCamera,
  Scene,
  WebGLRenderTarget,
  type Camera,
  type Material,
  type Object3D,
  type WebGLRenderer,
} from 'three';

/** An object three draws with a material. */
export type Drawable = Object3D & { material: Material | Material[] };

/** The part of three's internal `WebGLProgram` the warm-up touches. */
export interface WarmProgram {
  cacheKey?: string;
  /** `undefined` once three deleted it. */
  program?: unknown;
  isReady?(): boolean;
  getUniforms?(): unknown;
  getAttributes?(): unknown;
}

/** One program is finished per turn, so what the finishing costs never adds up in one frame. */
const TURN_MS = 16;
/** A program the driver has not linked by then is left to its first draw. */
const GIVE_UP_MS = 15_000;

/** Every object under `root` that is drawn with a material, hidden ones included. */
export function drawablesOf(root: Object3D): Drawable[] {
  const found: Drawable[] = [];
  root.traverse(object => {
    const o = object as Drawable &
      Partial<Record<'isMesh' | 'isPoints' | 'isLine' | 'isSprite', boolean>>;
    if ((o.isMesh || o.isPoints || o.isLine || o.isSprite) && o.material) found.push(o);
  });
  return found;
}

const emptyScene = new Scene();
const emptyCamera = new OrthographicCamera();

/**
 * Start linking what `drawables` are drawn with, the way a draw of `scene` by `camera` would — and
 * do not wait: `compile` only hands the sources to the driver, which links them side by side
 * (`KHR_parallel_shader_compile`). `offscreen` compiles for a pass that draws into a render target
 * (the post-processing composer): the output colour space is a part of the program.
 */
export function startCompile(
  renderer: WebGLRenderer,
  drawables: readonly Drawable[],
  camera: Camera,
  scene: Scene,
  offscreen = false
): void {
  // `compile` walks its first argument and nothing more; a list needs no parent of its own.
  const list = {
    traverse: (visit: (o: Object3D) => void): void => drawables.forEach(visit),
    traverseVisible: (): void => {}, // the lights are the scene's
  } as unknown as Object3D;
  const target = new WebGLRenderTarget(1, 1);
  const before = renderer.getRenderTarget();
  const { autoClear } = renderer;
  try {
    // three keys a program by the clipping planes of whatever was drawn last, and only a render
    // resets them: draw nothing, into nowhere.
    renderer.setRenderTarget(target);
    renderer.autoClear = false;
    renderer.render(emptyScene, emptyCamera);
    if (!offscreen) renderer.setRenderTarget(null);
    renderer.compile(list, camera, scene);
  } finally {
    renderer.autoClear = autoClear;
    renderer.setRenderTarget(before);
    target.dispose();
  }
}

/**
 * Finishes linked programs before anything is drawn with them. The first draw of a program waits
 * for its link and then reads its log, uniforms and attributes back from the driver, 10-60 ms in
 * one frame; here each program is asked whether it is ready, without waiting, and read then.
 */
export class ProgramFinisher {
  private readonly pending = new Set<WarmProgram>();
  private readonly done = new WeakSet<WarmProgram>();
  private waiters: Array<{ programs: WarmProgram[]; resolve: () => void }> = [];
  private timer: ReturnType<typeof setTimeout> | null = null;
  private startedAt = 0;

  /** Resolves when each of `programs` is ready to draw with (or was given up on, or deleted). */
  finish(programs: Iterable<WarmProgram>): Promise<void> {
    const fresh = [...programs].filter(p => p.isReady && !this.done.has(p));
    if (fresh.length === 0) return Promise.resolve();
    for (const program of fresh) this.pending.add(program);
    this.startedAt = performance.now();
    this.timer ??= setTimeout(this.turn, TURN_MS);
    return new Promise(resolve => this.waiters.push({ programs: fresh, resolve }));
  }

  /** Stop asking (the renderer is going away); whoever waits goes on. */
  stop(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    this.pending.clear();
    this.settle();
  }

  private readonly turn = (): void => {
    this.timer = null;
    const late = performance.now() - this.startedAt > GIVE_UP_MS;
    for (const program of this.pending) {
      const deleted = 'program' in program && program.program === undefined;
      if (deleted || late) {
        this.pending.delete(program);
        continue;
      }
      if (!program.isReady?.()) continue;
      program.getUniforms?.();
      program.getAttributes?.();
      this.done.add(program);
      this.pending.delete(program);
      break;
    }
    this.settle();
    if (this.pending.size > 0) this.timer = setTimeout(this.turn, TURN_MS);
  };

  private settle(): void {
    const waiting = this.waiters;
    this.waiters = [];
    for (const waiter of waiting) {
      if (waiter.programs.some(p => this.pending.has(p))) this.waiters.push(waiter);
      else waiter.resolve();
    }
  }
}
