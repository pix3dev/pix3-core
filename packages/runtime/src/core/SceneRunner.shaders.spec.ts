import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ACESFilmicToneMapping,
  BufferGeometry,
  Fog,
  Group,
  Mesh,
  MeshBasicMaterial,
  type Camera,
  type Material,
  type Object3D,
  type Scene,
} from 'three';
import { AudioService } from './AudioService';
import { AssetLoader } from './AssetLoader';
import type { RuntimeRenderer } from './RuntimeRenderer';
import type { SceneGraph, SceneManager } from './SceneManager';
import type { SceneService } from './SceneService';
import { ResourceManager } from './ResourceManager';
import { SceneRunner } from './SceneRunner';
import { Node2D } from '../nodes/Node2D';
import { NodeBase } from '../nodes/NodeBase';
import { Camera3D } from '../nodes/3D/Camera3D';

interface Compiled {
  name: string;
  camera: Camera;
}

interface Internals {
  runtimeGraph: SceneGraph | null;
  scene: Object3D;
  isRunning: boolean;
  sceneService: SceneService;
  orthographicCamera: Camera;
  shaderRequests: unknown[] | null;
  bindSceneServiceDelegate(): void;
  warmUpShaders(): void;
}

function harness(): { runner: SceneRunner; inner: Internals; compiled: Compiled[] } {
  const compiled: Compiled[] = [];
  const props = new Map<Material, object>();
  const gl = {
    getRenderTarget: () => null,
    setRenderTarget: () => {},
    render: () => {},
    properties: { get: (m: Material) => props.get(m) ?? {} },
    compile: (list: Object3D, camera: Camera) =>
      list.traverse(o => {
        const material = (o as Mesh).material as Material;
        compiled.push({ name: material.name, camera });
        props.set(material, { currentProgram: { cacheKey: material.name } });
      }),
  };
  const canvas = document.createElement('canvas');
  const renderer = {
    domElement: canvas,
    getWebGLRenderer: () => gl,
  } as unknown as RuntimeRenderer;
  const audio = { stopAll: vi.fn(), resetBuses: vi.fn(), setPaused: vi.fn() };
  const runner = new SceneRunner(
    {} as SceneManager,
    renderer,
    audio as unknown as AudioService,
    new AssetLoader(new ResourceManager('/'), new AudioService())
  );
  const inner = runner as unknown as Internals;
  inner.bindSceneServiceDelegate();
  return { runner, inner, compiled };
}

const mesh = (name: string): Mesh => {
  const material = new MeshBasicMaterial();
  material.name = name;
  return new Mesh(new BufferGeometry(), material);
};

describe('SceneRunner shader warm-up', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('hands over the whole scene, hidden nodes too, each with the camera that draws it', async () => {
    const { inner, compiled } = harness();
    const camera = new Camera3D({ id: 'camera' });
    const world = new NodeBase({ id: 'world', type: 'Group', name: 'world' });
    const hud = new Node2D({ id: 'hud' });
    const [in3D, in2D, late] = [mesh('3d'), mesh('2d'), mesh('late')];
    world.add(in3D);
    hud.add(in2D);
    hud.visible = false;
    inner.scene.add(camera, world, hud);
    inner.runtimeGraph = { rootNodes: [camera, world, hud] } as unknown as SceneGraph;
    inner.isRunning = true;
    inner.warmUpShaders();
    expect(compiled).toEqual([
      { name: '3d', camera: camera.camera },
      { name: '2d', camera: inner.orthographicCamera },
    ]);

    // Looked over again: only what is new or changed.
    compiled.length = 0;
    hud.add(late);
    (in3D.material as Material).needsUpdate = true;
    await vi.advanceTimersByTimeAsync(300);
    expect(compiled.map(c => c.name)).toEqual(['3d', 'late']);
    compiled.length = 0;
    await vi.advanceTimersByTimeAsync(3000);
    expect(compiled).toEqual([]);
  });

  it('compiles the 2D layer as it is drawn: without the fog and tone mapping of the scene', () => {
    const { inner } = harness();
    const renderer = (inner as unknown as { renderer: RuntimeRenderer }).renderer;
    renderer.toneMapping = ACESFilmicToneMapping;
    const seen: Record<string, unknown> = {};
    renderer.getWebGLRenderer().compile = ((list: Object3D, _: Camera, scene: Scene) =>
      list.traverse(o => {
        const { name } = (o as Mesh).material as Material;
        seen[name] = [scene.fog !== null, renderer.toneMapping !== 0];
      })) as never;
    const world = new NodeBase({ id: 'world', type: 'Group', name: 'world' });
    const hud = new Node2D({ id: 'hud' });
    world.add(mesh('3d'));
    hud.add(mesh('2d'));
    const camera = new Camera3D({ id: 'camera' });
    inner.scene.add(camera, world, hud);
    (inner.scene as Scene).fog = new Fog('#fff');
    inner.runtimeGraph = { rootNodes: [camera, world, hud] } as unknown as SceneGraph;
    inner.warmUpShaders();
    expect(seen).toEqual({ '3d': [true, true], '2d': [false, false] });
  });

  it('keeps an onStart request for the first frame, though its objects are freed by then', async () => {
    const { inner, compiled } = harness();
    const hud = new Node2D({ id: 'hud' });
    const wanted = mesh('wanted');
    hud.add(wanted);
    const camera = new Camera3D({ id: 'camera' });
    inner.runtimeGraph = { rootNodes: [camera] } as unknown as SceneGraph;
    inner.shaderRequests = [];
    const ready = vi.fn();
    void inner.sceneService.prepareShaders(wanted).then(ready);
    hud.remove(wanted);
    (wanted.material as Material).dispose();
    expect(compiled).toEqual([]);
    inner.warmUpShaders();
    expect(compiled.map(c => c.camera)).toEqual([inner.orthographicCamera]); // it was 2D
    await vi.advanceTimersByTimeAsync(0);
    expect(ready).toHaveBeenCalled();
  });

  it('starts the scene whatever a material of it does, and answers every request', async () => {
    const { inner } = harness();
    inner.runtimeGraph = { rootNodes: [new Camera3D({ id: 'camera' })] } as unknown as SceneGraph;
    const gl = (inner as unknown as { renderer: RuntimeRenderer }).renderer.getWebGLRenderer();
    gl.compile = () => {
      throw new Error('context lost');
    };
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    inner.scene.add(mesh('3d'));
    inner.shaderRequests = [];
    const waiting = inner.sceneService.prepareShaders(mesh('wanted'));
    expect(() => inner.warmUpShaders()).not.toThrow();
    await expect(waiting).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it('compiles a loose object at once in a running scene, and nothing without a renderer', async () => {
    const { runner, inner, compiled } = harness();
    const root = new Group();
    root.add(mesh('loose'));
    await inner.sceneService.prepareShaders(root);
    expect(compiled).toHaveLength(1);
    (runner as unknown as { renderer: unknown }).renderer = {};
    inner.shaderRequests = [];
    const waiting = inner.sceneService.prepareShaders(root);
    inner.warmUpShaders();
    await expect(waiting).resolves.toBeUndefined();
  });
});
