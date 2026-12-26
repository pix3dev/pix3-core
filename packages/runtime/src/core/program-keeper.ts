import {
  Material,
  type BufferGeometry,
  type Camera,
  type Scene,
  type ShaderMaterial,
  type WebGLRenderer,
} from 'three';
import { startCompile, type Drawable, type WarmProgram } from './shader-warmup';

/** What three keeps per material (`renderer.properties`): the program it draws with now. */
interface MaterialRenderProperties {
  currentProgram?: WarmProgram;
  /** Every program the material was compiled to, by cache key: two for a two-pass material. */
  programs?: Map<string, WarmProgram>;
  uniforms?: Record<string, { value?: unknown } | undefined>;
}

/** What of the object itself decides the program: three keys it by these besides the material. */
function shapeOf(object: Drawable): string {
  const o = object as Drawable & {
    geometry?: BufferGeometry;
    isInstancedMesh?: boolean;
    instanceColor?: unknown;
    isSkinnedMesh?: boolean;
    isBatchedMesh?: boolean;
  };
  const color = o.geometry?.attributes?.color;
  return [
    o.receiveShadow,
    !!o.isInstancedMesh && (o.instanceColor ? 'tinted' : 'instanced'),
    !!o.isSkinnedMesh,
    !!o.isBatchedMesh,
    color?.itemSize,
    !!o.geometry?.attributes?.tangent,
    Object.entries(o.geometry?.morphAttributes ?? {}).map(
      ([name, list]) => `${name}${list.length}`
    ),
  ].join();
}

/** What of a material that was never drawn decides its program and does not bump its `version`. */
function variantOf(material: Material): string {
  const m = material as Material & { vertexColors: boolean; fog?: boolean };
  return [
    material.customProgramCacheKey(),
    Object.keys(material.defines ?? {}).sort(),
    m.version,
    m.transparent,
    m.side,
    m.blending,
    m.vertexColors,
    m.alphaTest > 0,
    m.fog,
    Object.entries(material)
      .filter(([, value]) => (value as { isTexture?: boolean } | null)?.isTexture)
      .map(([name]) => name),
  ].join('|');
}

/**
 * A copy of `material` that three compiles to the same program. The material itself is never
 * compiled ahead: three would bind it to the uniforms it has now, for good.
 */
function standInFor(material: Material): Material {
  const source = material as ShaderMaterial;
  const { uniforms, userData } = source;
  let standIn: ShaderMaterial;
  try {
    // `clone` would copy every uniform's value, textures too, and send `userData` through JSON.
    if (uniforms) source.uniforms = {};
    source.userData = {};
    standIn = source.clone();
  } finally {
    if (uniforms) source.uniforms = uniforms;
    source.userData = userData;
  }
  if (uniforms) standIn.uniforms = { ...uniforms };
  // `Material.copy` copies none of these.
  if (material.defines) standIn.defines = { ...material.defines };
  const cacheKey = material.customProgramCacheKey();
  standIn.customProgramCacheKey = () => cacheKey;
  standIn.visible = true;
  return standIn;
}

/**
 * Keeps one WebGL program per shader variant alive for the renderer's lifetime.
 *
 * three.js counts the materials that use a program and deletes it the moment the last one is
 * disposed. A variant only short-lived nodes use — a sprite `juice.hitFlash` turned into the
 * `core:flash` variant, freed a moment later — was therefore compiled again on every hit: in
 * PipeBlast 15 links of one variant in one round, ~200 ms of render each on SwiftShader. The
 * keeper compiles a stand-in material (a clone with the same defines, shader composer and program
 * cache key) once per variant and never disposes it, so the program outlives every node that uses
 * it; later nodes of the same variant find it in three's program cache and link nothing.
 *
 * Variants are told apart by three's own program cache key (read back after the compile), so a
 * second material of a held variant costs a cache lookup and its stand-in is dropped. A stand-in
 * keeps no texture and no closure of its node.
 */
export class ProgramKeeper {
  private readonly held = new Set<Material>();
  /** The held programs by three's cache key. */
  private readonly programs = new Map<string, WarmProgram>();
  /** Per source material, the variants already looked at in this scene. */
  private seen = new WeakMap<Material, Map<string, WarmProgram[]>>();

  constructor(private readonly renderer: WebGLRenderer) {
    renderer.domElement?.addEventListener('webglcontextrestored', this.forget);
  }

  /** Programs held. */
  get size(): number {
    return this.programs.size;
  }

  /** Another scene runs, with its own lights and fog: every variant is looked at again. */
  sceneChanged(): void {
    this.seen = new WeakMap();
  }

  /**
   * Start linking the programs `drawables` are drawn with against `scene` (lights, fog) and hold
   * them; a variant of a material looked at before costs a key lookup. `offscreen`: see
   * {@link startCompile}. Returns the programs (none in a headless run).
   *
   * Passed over, to be linked by their first draw as ever: a material with clipping planes (three
   * keys it by the planes of the pass), one that cannot be cloned or whose `onBeforeCompile` throws,
   * and — unless `drawnToo` — one that was drawn already and has its own `onBeforeCompile`: a second
   * call would hand its closure the stand-in's shader (`this.shader = shader`).
   */
  hold(
    drawables: readonly Drawable[],
    camera: Camera,
    scene: Scene,
    { offscreen = false, drawnToo = false } = {}
  ): WarmProgram[] {
    // A headless run (`pix3 smoke` in Node) draws nothing: its renderer compiles no program to hold.
    if (typeof (this.renderer as { compile?: unknown }).compile !== 'function') return [];
    const found: WarmProgram[][] = [];
    const fresh: Array<{
      probe: Drawable;
      standIn: Material;
      failed: boolean;
      into: WarmProgram[];
    }> = [];
    for (const drawable of drawables) {
      const shape = `${shapeOf(drawable)}|${offscreen}`;
      const materials = Array.isArray(drawable.material) ? drawable.material : [drawable.material];
      for (const material of materials) {
        if (!material || material.clippingPlanes?.length) continue;
        const patched = material.onBeforeCompile !== Material.prototype.onBeforeCompile;
        if (patched && !drawnToo && this.propertiesOf(material).currentProgram) continue;
        try {
          const variant = `${variantOf(material)}|${shape}`;
          let variants = this.seen.get(material);
          if (!variants) this.seen.set(material, (variants = new Map()));
          const known = variants.get(variant);
          if (known) {
            found.push(known);
            continue;
          }
          const into: WarmProgram[] = [];
          variants.set(variant, into);
          found.push(into);
          const standIn = standInFor(material);
          // The object itself with the stand-in for its material: an instanced mesh stays one.
          const probe = Object.create(drawable, { material: { value: standIn } }) as Drawable;
          const item = { probe, standIn, failed: false, into };
          standIn.onBeforeCompile = (shader, renderer): void => {
            try {
              material.onBeforeCompile(shader, renderer);
            } catch {
              item.failed = true; // its own draw will report it
            }
          };
          fresh.push(item);
        } catch {
          // Not a material that can be copied: its first draw links it.
        }
      }
    }
    if (fresh.length > 0) {
      startCompile(
        this.renderer,
        fresh.map(item => item.probe),
        camera,
        scene,
        offscreen
      );
      for (const { standIn, failed, into } of fresh) {
        if (failed) standIn.dispose();
        else into.push(...this.keep(standIn));
      }
    }
    return found.flat();
  }

  /** Release every held program (the renderer is going away). */
  dispose(): void {
    this.renderer.domElement?.removeEventListener('webglcontextrestored', this.forget);
    for (const material of this.held) material.dispose();
    this.forget();
  }

  /** After a lost context every program is gone, and three keeps new books. */
  private readonly forget = (): void => {
    this.held.clear();
    this.programs.clear();
    this.seen = new WeakMap();
  };

  private propertiesOf(material: Material): MaterialRenderProperties {
    return this.renderer.properties.get(material) as MaterialRenderProperties;
  }

  /** Hold what the compiled stand-in was linked to; drop it when all of that is held already. */
  private keep(standIn: Material): WarmProgram[] {
    const properties = this.propertiesOf(standIn);
    const last = properties.currentProgram;
    const own = properties.programs ?? new Map(last?.cacheKey ? [[last.cacheKey, last]] : []);
    if ([...own.keys()].every(key => this.programs.has(key))) {
      standIn.dispose();
      return [...own.keys()].flatMap(key => this.programs.get(key) ?? []);
    }
    // Never drawn again: drop what would pin the node (its composer closure, its textures).
    standIn.onBeforeCompile = () => {};
    const values = standIn as unknown as Record<string, unknown>;
    for (const [name, value] of Object.entries(values)) {
      if ((value as { isTexture?: boolean } | null)?.isTexture) values[name] = null;
    }
    if (values.uniforms) values.uniforms = {};
    properties.uniforms = undefined;
    this.held.add(standIn);
    for (const [key, program] of own) if (!this.programs.has(key)) this.programs.set(key, program);
    return [...own.values()];
  }
}
