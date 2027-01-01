import {
  Color,
  Object3D,
  ShaderLib,
  type BufferAttribute,
  type Camera,
  type InterleavedBufferAttribute,
  type Material,
  type Mesh,
  type Scene,
  type Texture,
  type WebGLRenderer,
} from 'three';

/** {@link SceneRunner.setPaintPolicy}: when a tick is worth a paint. Logic ticks regardless. */
export interface PaintPolicy {
  /** Skip a paint whose picture would equal the one on screen. Default false. */
  onChange?: boolean;
  /** Paints per second at most, 0 = every animation frame (default). Realtime mode only. */
  maxFps?: number;
  /**
   * How a screen rate that is no multiple of `maxFps` is capped. `even` (default): paint every n-th
   * vsync, the fastest even cadence that is not below `maxFps` (120 → 60, 144 → 72, 90 stays 90).
   * `strict`: never above `maxFps`, at the price of uneven steps (90 → 60 as 1, 2, 1, 2 vsyncs).
   */
  cadence?: 'even' | 'strict';
  /** Repaint an unchanged picture this often, a net for a change the gate cannot see. 0 = never. Default 1. */
  heartbeatSec?: number;
}

const BUILT_IN_UNIFORMS = new Set(Object.values(ShaderLib).flatMap(s => Object.keys(s.uniforms)));
const SKIPPED_MATERIAL_KEYS = new Set(['uuid', 'name', 'type', 'userData', 'uniforms', 'id']);
const VALUE_CLASSES = ['isTexture', 'isColor', 'isPlane', 'elements'] as const;
const INTERVALS = 15;
/** After this many changed frames in a row, paint this many without looking: an animation is running. */
const BUSY_STREAK = 8;
const BLIND_PAINTS = 6;

type Probe = Record<string, unknown>;

/**
 * Answers "would this frame differ from the one on screen?" by writing everything the draw reads
 * into a flat number list and comparing it with the list of the last paint: transforms, materials
 * and their uniforms, geometry / texture versions, lights, cameras, the canvas. Compared exactly, no
 * hash. What it cannot follow (a custom `onBeforeRender`) counts as a change, so an error costs a
 * paint, not a stale picture.
 */
export class PaintGate {
  private last = new Float64Array(8192);
  private n = 0;
  private lastLength = -1;
  private changed = false;
  private forced = true;
  private readonly materialKeys = new WeakMap<Material, string[]>();
  private readonly customUniforms = new WeakMap<object, { value: unknown }[]>();
  private readonly attributeIds = new WeakMap<object, number>();
  private nextAttributeId = 0;
  private readonly seen = new Set<Material>();
  private readonly clear = new Color();
  private expectedGlFrame = -1;
  private streak = 0;
  private blind = 0;

  private readonly intervals: number[] = [];
  private readonly sorted: number[] = [];
  private prevStamp = Number.NaN;
  private paintStamp = Number.NaN;
  private strictNext = Number.NaN;

  constructor(private readonly gl: WebGLRenderer) {}

  /** The next {@link pictureChanged} answers yes. */
  force(): void {
    this.forced = true;
  }

  /** After a paint: a GL frame drawn by anyone else (into a texture, say) then reads as a change. */
  painted(): void {
    this.expectedGlFrame = this.gl.info.render.frame;
  }

  // ---- the cap ------------------------------------------------------------------------------------

  /** One call per animation frame, with its rAF timestamp. */
  frame(stampMs: number): void {
    const step = stampMs - this.prevStamp;
    this.prevStamp = stampMs;
    if (!(step > 2 && step < 100)) return; // the first frame, a stall, two callbacks of one vsync
    this.intervals.push(step);
    if (this.intervals.length > INTERVALS) this.intervals.shift();
  }

  /** Whether `maxFps` lets this animation frame paint. `urgent` (a press) always does. */
  capAllows(maxFps: number, cadence: 'even' | 'strict', urgent: boolean): boolean {
    const now = this.prevStamp;
    if (!(maxFps > 0) || this.intervals.length < INTERVALS || !(now >= this.paintStamp)) {
      this.paintStamp = now;
      return true;
    }
    // The screen's own step. The lower quartile, not the median: a game that is slow to paint sees
    // long steps after each paint, and those must not read as a slower screen.
    this.sorted.length = 0;
    this.sorted.push(...this.intervals);
    this.sorted.sort((a, b) => a - b);
    const vsync = this.sorted[INTERVALS >> 2];
    let due: boolean;
    if (cadence === 'strict') {
      const period = Math.max(1000 / maxFps, vsync);
      due = !(now < this.strictNext - vsync * 0.25);
      if (due || urgent) {
        const next = (Number.isNaN(this.strictNext) ? now : this.strictNext) + period;
        this.strictNext =
          next > now + vsync * 0.25 && next < now + 2 * period ? next : now + period;
      }
    } else {
      const every = Math.max(1, Math.floor(1000 / vsync / maxFps + 0.1));
      due = every === 1 || now - this.paintStamp >= (every - 0.5) * vsync;
    }
    if (!due && !urgent) return false;
    this.paintStamp = now;
    return true;
  }

  // ---- the picture ---------------------------------------------------------------------------------

  /** Compares the picture's inputs with the last call's and keeps the new ones. */
  pictureChanged(scene: Scene, cameras: readonly (Camera | null)[], extra: number): boolean {
    if (this.blind > 0) {
      // The list goes stale here, so the look after the last blind paint must paint too (`forced`).
      this.blind -= 1;
      this.forced = true;
      return true;
    }
    this.n = 0;
    const forced = this.forced || this.gl.info.render.frame !== this.expectedGlFrame;
    this.changed = forced;
    this.forced = false;
    this.seen.clear();

    const gl = this.gl;
    this.num(extra);
    this.num(gl.domElement.width);
    this.num(gl.domElement.height);
    this.num(gl.toneMapping);
    this.num(gl.toneMappingExposure);
    this.num(gl.shadowMap.type);
    this.num(gl.getClearAlpha());
    this.value(gl.getClearColor(this.clear), 0);
    for (const camera of cameras) {
      if (!camera) continue;
      camera.updateWorldMatrix(true, false); // its parents too: a hidden rig is not walked below
      this.num(camera.layers.mask);
      this.list(camera.matrixWorld.elements);
      this.list(camera.projectionMatrix.elements);
    }
    this.value(scene.background, 0);
    this.value(scene.environment, 0);
    this.num(scene.backgroundBlurriness);
    this.num(scene.backgroundIntensity);
    this.num(scene.environmentIntensity);
    for (const turn of [scene.backgroundRotation, scene.environmentRotation]) {
      this.num(turn.x);
      this.num(turn.y);
      this.num(turn.z);
    }
    const fog = scene.fog as Probe | null;
    if (fog) for (const key in fog) this.value(fog[key], 0);
    if (scene.overrideMaterial) this.material(scene.overrideMaterial);
    this.object(scene);

    if (this.n !== this.lastLength) this.changed = true;
    this.lastLength = this.n;
    if (!forced) {
      this.streak = this.changed ? this.streak + 1 : 0;
      if (this.streak >= BUSY_STREAK) {
        this.blind = BLIND_PAINTS;
        // Two looks in a row must see a change to go blind again: one alone can keep landing on the
        // changed frames of a picture that steps at half the screen's rate.
        this.streak = BUSY_STREAK - 2;
      }
    }
    return this.changed;
  }

  private num(v: number): void {
    const i = this.n++;
    if (i >= this.last.length) {
      const grown = new Float64Array(this.last.length * 2);
      grown.set(this.last);
      this.last = grown;
    }
    if (this.last[i] !== v) {
      this.last[i] = v;
      this.changed = true;
    }
  }

  private list(values: ArrayLike<number>, count = values.length): void {
    for (let i = 0; i < count; i++) this.num(values[i]);
  }

  private object(o: Object3D): void {
    // Hidden subtrees draw nothing; the batcher's group is made from the nodes walked here.
    if (!o.visible || o.name === 'Pix3Batch2D') return;
    this.num(o.id);
    this.num(o.layers.mask);
    this.num(o.renderOrder);
    this.num(o.children.length); // with the order of the walk: who is whose child
    if (o.matrixAutoUpdate) {
      this.num(o.position.x);
      this.num(o.position.y);
      this.num(o.position.z);
      this.num(o.quaternion.x);
      this.num(o.quaternion.y);
      this.num(o.quaternion.z);
      this.num(o.quaternion.w);
      this.num(o.scale.x);
      this.num(o.scale.y);
      this.num(o.scale.z);
    } else {
      this.list(o.matrix.elements);
    }
    // a billboard is turned to the camera while drawing, from these
    const { billboard, billboardRoll } = o as Object3D & {
      billboard?: unknown;
      billboardRoll?: unknown;
    };
    if (billboard !== undefined) this.value(billboard, 0);
    if (billboardRoll !== undefined) this.value(billboardRoll, 0);
    const mesh = o as Mesh;
    if (mesh.geometry && mesh.material) this.drawable(mesh);
    else if ((o as Object3D & { isLight?: boolean }).isLight) this.light(o as unknown as Probe);
    const children = o.children;
    for (let i = 0; i < children.length; i++) this.object(children[i]);
  }

  private drawable(mesh: Mesh): void {
    if (mesh.onBeforeRender !== Object3D.prototype.onBeforeRender) this.changed = true;
    const probe = mesh as unknown as Probe;
    const g = mesh.geometry;
    this.num(g.id);
    this.num(g.drawRange.start);
    this.num(g.drawRange.count);
    this.num(g.groups.length);
    for (const group of g.groups) {
      this.num(group.start);
      this.num(group.count);
      this.num(group.materialIndex ?? 0);
    }
    const instanceCount = (g as unknown as Probe).instanceCount;
    if (typeof instanceCount === 'number')
      this.value(instanceCount === Infinity ? -1 : instanceCount, 0);
    this.num(mesh.castShadow ? 1 : 0);
    this.num(mesh.receiveShadow ? 1 : 0);
    if (g.index) this.attribute(g.index);
    for (const key in g.attributes) this.attribute(g.attributes[key]);
    for (const list of Object.values(g.morphAttributes)) for (const a of list) this.attribute(a);
    if (probe.isInstancedMesh) {
      this.num(probe.count as number);
      this.attribute(probe.instanceMatrix as BufferAttribute);
      if (probe.instanceColor) this.attribute(probe.instanceColor as BufferAttribute);
    }
    if (mesh.morphTargetInfluences) this.list(mesh.morphTargetInfluences);
    const skeleton = probe.skeleton as { bones: Object3D[] } | undefined;
    if (skeleton) for (const bone of skeleton.bones) this.list(bone.matrixWorld.elements);
    if (probe.isBatchedMesh || probe.isSprite) this.changed = true; // not followed
    if (Array.isArray(mesh.material)) for (const m of mesh.material) this.material(m);
    else this.material(mesh.material);
  }

  private attribute(a: BufferAttribute | InterleavedBufferAttribute): void {
    const data = 'data' in a ? a.data : a;
    let id = this.attributeIds.get(data);
    if (id === undefined) this.attributeIds.set(data, (id = ++this.nextAttributeId));
    this.num(id); // a replaced attribute may carry the version of the old one
    this.num(data.version);
  }

  private light(l: Probe): void {
    for (const key in l) {
      if (key === 'color' || key === 'groundColor') this.value(l[key], 0);
      else if (typeof l[key] === 'number') this.num(l[key] as number);
    }
    const shadow = l.castShadow ? (l.shadow as Probe | undefined) : undefined;
    this.num(shadow ? 1 : 0);
    if (shadow) {
      for (const key in shadow)
        if (typeof shadow[key] === 'number') this.num(shadow[key] as number);
      this.value(shadow.mapSize, 0);
      this.list((shadow.camera as Camera).projectionMatrix.elements); // its box, near and far
    }
    const sh = l.sh as { coefficients: unknown[] } | undefined;
    if (sh) this.value(sh.coefficients, 0);
    const target = l.target as Object3D | undefined;
    if (target) this.list(target.matrixWorld.elements);
  }

  private material(m: Material): void {
    this.num((m as Material & { id: number }).id);
    if (this.seen.has(m)) return;
    this.seen.add(m);
    const probe = m as unknown as Probe;
    let keys = this.materialKeys.get(m);
    if (!keys) {
      keys = Object.keys(m).filter(
        k => !SKIPPED_MATERIAL_KEYS.has(k) && typeof probe[k] !== 'function'
      );
      this.materialKeys.set(m, keys);
    }
    this.num(m.version);
    for (let i = 0; i < keys.length; i++) this.value(probe[keys[i]], 0);

    const own = probe.uniforms as Record<string, { value: unknown }> | undefined;
    if (own) for (const key in own) this.value(own[key].value, 0);
    // what `onBeforeCompile` added: known once the renderer has built the program
    const compiled = (
      this.gl.properties.get(m) as { uniforms?: Record<string, { value: unknown }> }
    ).uniforms;
    if (!compiled || compiled === own) return;
    let custom = this.customUniforms.get(compiled);
    if (!custom) {
      custom = Object.keys(compiled)
        .filter(key => !BUILT_IN_UNIFORMS.has(key))
        .map(key => compiled[key]);
      this.customUniforms.set(compiled, custom);
    }
    for (let i = 0; i < custom.length; i++) this.value(custom[i].value, 0);
  }

  private value(v: unknown, depth: number): void {
    if (typeof v === 'number') return this.num(v);
    if (typeof v === 'boolean') return this.num(v ? 1 : 0);
    if (v === null || typeof v !== 'object') return this.num(-1);
    const o = v as Probe;
    if (o[VALUE_CLASSES[0]]) return this.texture(v as Texture);
    if (o[VALUE_CLASSES[1]]) {
      this.num(o.r as number);
      this.num(o.g as number);
      this.num(o.b as number);
    } else if (o[VALUE_CLASSES[2]]) {
      this.value(o.normal, depth);
      this.num(o.constant as number);
    } else if (o[VALUE_CLASSES[3]]) {
      this.list(o.elements as ArrayLike<number>);
    } else if (ArrayBuffer.isView(v)) {
      this.list(v as unknown as ArrayLike<number>);
    } else if (Array.isArray(v)) {
      for (let i = 0; i < v.length; i++) this.value(v[i], depth + 1);
    } else if (typeof o.x === 'number') {
      this.num(o.x);
      this.num(o.y as number);
      if (typeof o.z === 'number') this.num(o.z);
      if (typeof o.w === 'number') this.num(o.w);
    } else if (depth < 3) {
      for (const key in o) this.value(o[key], depth + 1); // a uniform struct
    }
  }

  private texture(t: Texture): void {
    this.num(t.id);
    this.num(t.version);
    this.num(t.source.version);
    if (t.matrixAutoUpdate) {
      this.num(t.offset.x);
      this.num(t.offset.y);
      this.num(t.repeat.x);
      this.num(t.repeat.y);
      this.num(t.rotation);
      this.num(t.center.x);
      this.num(t.center.y);
    } else {
      this.list(t.matrix.elements);
    }
    if ((t as Texture & { isVideoTexture?: boolean }).isVideoTexture) this.changed = true;
  }
}
