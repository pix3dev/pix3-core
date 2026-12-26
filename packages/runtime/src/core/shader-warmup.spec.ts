import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BufferGeometry,
  DoubleSide,
  Group,
  InstancedMesh,
  Mesh,
  MeshBasicMaterial,
  OrthographicCamera,
  Plane,
  Scene,
  ShaderMaterial,
  Texture,
  type Material,
  type Object3D,
  type WebGLRenderer,
} from 'three';
import { ProgramKeeper } from './program-keeper';
import { ProgramFinisher, drawablesOf, startCompile, type WarmProgram } from './shader-warmup';

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

const program = (ready = true): WarmProgram & { ready: boolean; read: number } => ({
  ready,
  read: 0,
  program: {},
  isReady() {
    return this.ready;
  },
  getUniforms() {
    this.read += 1;
  },
});

describe('drawablesOf', () => {
  it('finds what is drawn, hidden nodes included, and skips groups', () => {
    const root = new Group();
    const hidden = new Group();
    hidden.visible = false;
    const mesh = new Mesh();
    hidden.add(mesh);
    root.add(hidden);
    expect(drawablesOf(root)).toEqual([mesh]);
  });
});

describe('startCompile', () => {
  it('compiles for the composer with a render target set, and puts everything back', () => {
    let target: unknown = 'before';
    const during: unknown[] = [];
    const calls: string[] = [];
    const gl = {
      autoClear: true,
      render: () => void calls.push('render'),
      getRenderTarget: () => target,
      setRenderTarget: (next: unknown) => void (target = next),
      compile: () => {
        calls.push('compile');
        during.push(target);
        throw new Error('bad shader');
      },
    } as unknown as WebGLRenderer;
    const compile = (offscreen: boolean) => (): void =>
      startCompile(gl, [], new OrthographicCamera(), new Scene(), offscreen);
    expect(compile(false)).toThrow();
    expect(compile(true)).toThrow();
    expect(calls).toEqual(['render', 'compile', 'render', 'compile']); // clears the clipping state
    expect(gl.autoClear).toBe(true);
    expect(during[0]).toBeNull();
    expect(during[1]).toMatchObject({ isRenderTarget: true });
    expect(target).toBe('before');
  });
});

describe('ProgramFinisher', () => {
  it('reads one ready program per turn, never waits for one that is not', async () => {
    const finisher = new ProgramFinisher();
    const slow = program(false);
    const quick = [program(), program()];
    const done = vi.fn();
    void finisher.finish([slow, ...quick]).then(done);
    await vi.advanceTimersByTimeAsync(16);
    expect(quick.map(p => p.read)).toEqual([1, 0]);
    await vi.advanceTimersByTimeAsync(160);
    expect(quick.map(p => p.read)).toEqual([1, 1]);
    expect(slow.read).toBe(0);
    expect(done).not.toHaveBeenCalled();
    slow.ready = true;
    await vi.advanceTimersByTimeAsync(16);
    expect(slow.read).toBe(1);
    expect(done).toHaveBeenCalled();
    await finisher.finish([slow]); // finished before: nothing to wait for
    expect(vi.getTimerCount()).toBe(0);
  });

  it('lets the waiters go for a deleted program, a stuck one and a stop', async () => {
    const finisher = new ProgramFinisher();
    const deleted = { ...program(false), program: undefined };
    const first = vi.fn();
    void finisher.finish([deleted]).then(first);
    await vi.advanceTimersByTimeAsync(16);
    expect(first).toHaveBeenCalled();

    const stuck = vi.fn();
    void finisher.finish([program(false)]).then(stuck);
    await vi.advanceTimersByTimeAsync(16_000);
    expect(stuck).toHaveBeenCalled();

    const stopped = vi.fn();
    void finisher.finish([program(false)]).then(stopped);
    finisher.stop();
    await vi.advanceTimersByTimeAsync(0);
    expect(stopped).toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('ProgramKeeper with shapes', () => {
  /** Records the probes it is asked to compile; a program per (type, instanced). */
  const renderer = (): {
    gl: WebGLRenderer;
    probes: Object3D[];
    props: Map<Material, { currentProgram?: WarmProgram }>;
  } => {
    const probes: Object3D[] = [];
    const props = new Map<Material, { currentProgram?: WarmProgram; uniforms?: object }>();
    const gl = {
      getRenderTarget: () => null,
      setRenderTarget: () => {},
      render: () => {},
      properties: { get: (m: Material) => props.get(m) ?? {} },
      compile: (list: Object3D) =>
        list.traverse(o => {
          probes.push(o);
          const mesh = o as InstancedMesh;
          const material = mesh.material as Material;
          material.onBeforeCompile({ uniforms: {} } as never, gl);
          const cacheKey = `${material.type}|${!!mesh.isInstancedMesh}`;
          props.set(material, { currentProgram: { cacheKey }, uniforms: {} });
        }),
    } as unknown as WebGLRenderer;
    return { gl, probes, props };
  };
  const holdOne = (keeper: ProgramKeeper, material: Material): WarmProgram[] =>
    keeper.hold([new Mesh(new BufferGeometry(), material)], new OrthographicCamera(), new Scene());

  it('looks again when the texture arrives or the scene changes', () => {
    const { gl, probes } = renderer();
    const keeper = new ProgramKeeper(gl);
    const material = new MeshBasicMaterial();
    holdOne(keeper, material);
    holdOne(keeper, material);
    expect(probes).toHaveLength(1);
    material.map = new Texture();
    holdOne(keeper, material);
    expect(probes).toHaveLength(2);
    keeper.sceneChanged();
    holdOne(keeper, material);
    expect(probes).toHaveLength(3);
  });

  it('leaves the material alone and shares its uniforms', () => {
    const { gl, probes, props } = renderer();
    const keeper = new ProgramKeeper(gl);
    const uniforms = { uTime: { value: 1 } };
    const userData: Record<string, unknown> = {};
    userData.self = userData; // `Material.copy` would send it through JSON
    const material = new ShaderMaterial({ uniforms });
    material.userData = userData;
    const shared = material.uniforms;
    expect(holdOne(keeper, material)).toHaveLength(1);
    expect(material.uniforms).toBe(shared);
    expect(material.userData).toBe(userData);
    expect(props.has(material)).toBe(false);
    expect((probes[0] as Mesh).material).not.toBe(material);
  });

  it('passes over what it cannot prepare, and prepares the rest', () => {
    const { gl, probes, props } = renderer();
    const keeper = new ProgramKeeper(gl);
    class Glow extends ShaderMaterial {
      constructor(options: { size: number }) {
        super({ uniforms: { size: { value: options.size } } });
      }
    }
    const throwing = new MeshBasicMaterial();
    throwing.onBeforeCompile = () => {
      throw new Error('not shown yet');
    };
    const clipped = new MeshBasicMaterial({ clippingPlanes: [new Plane()] });
    const captured: unknown[] = [];
    const drawn = new MeshBasicMaterial();
    drawn.onBeforeCompile = shader => void captured.push(shader);
    props.set(drawn, { currentProgram: { cacheKey: 'own' } });
    const holes = [new MeshBasicMaterial(), undefined] as Material[];
    const meshes = [new Glow({ size: 1 }), throwing, clipped, drawn, holes].map(
      material => new Mesh(new BufferGeometry(), material as Material)
    );
    const programs = keeper.hold(meshes, new OrthographicCamera(), new Scene());
    expect(programs).toHaveLength(1);
    expect(probes).toHaveLength(2); // the throwing one and the plain one
    expect(captured).toEqual([]); // its closure keeps the shader it draws with
  });

  it('compiles an instanced mesh as one, apart from the same material on a plain mesh', () => {
    const { gl, probes } = renderer();
    const keeper = new ProgramKeeper(gl);
    const material = new MeshBasicMaterial();
    const geometry = new BufferGeometry();
    const hold = (mesh: Mesh): WarmProgram[] =>
      keeper.hold([mesh], new OrthographicCamera(), new Scene());
    const plain = hold(new Mesh(geometry, material));
    const instanced = hold(new InstancedMesh(geometry, material, 2));
    expect(probes.map(p => !!(p as InstancedMesh).isInstancedMesh)).toEqual([false, true]);
    expect(probes.every(p => (p as Mesh).material !== material)).toBe(true);
    expect(keeper.size).toBe(2);
    expect(instanced[0]).not.toBe(plain[0]);
    expect(hold(new Mesh(geometry, material))).toEqual(plain); // looked up, not compiled
    expect(probes).toHaveLength(2);
    expect(hold(new Mesh(geometry, new MeshBasicMaterial()))[0]).toBe(plain[0]);
  });

  it('holds both programs of a two-pass material, though one of them is held already', () => {
    const { gl } = renderer();
    const program = (cacheKey: string): WarmProgram => ({ cacheKey });
    const front = program('front');
    const back = program('back');
    let next = new Map([['front', front]]);
    gl.properties.get = () => ({ currentProgram: front, programs: next });
    const keeper = new ProgramKeeper(gl);
    const hold = (material: Material): WarmProgram[] =>
      keeper.hold(
        [new Mesh(new BufferGeometry(), material)],
        new OrthographicCamera(),
        new Scene()
      );
    hold(new MeshBasicMaterial());
    next = new Map([
      ['back', back],
      ['front', front],
    ]);
    expect(hold(new MeshBasicMaterial({ transparent: true, side: DoubleSide }))).toEqual([
      back,
      front,
    ]);
    expect(keeper.size).toBe(2);
  });

  it('keeps no texture of a shader material', () => {
    const { gl } = renderer();
    const keeper = new ProgramKeeper(gl);
    const material = new ShaderMaterial({ uniforms: { uMap: { value: new Texture() } } });
    keeper.hold([new Mesh(new BufferGeometry(), material)], new OrthographicCamera(), new Scene());
    const [standIn] = (keeper as unknown as { held: Set<ShaderMaterial> }).held.values();
    expect(standIn.uniforms).toEqual({});
    expect(material.uniforms.uMap.value).toBeInstanceOf(Texture);
  });
});
