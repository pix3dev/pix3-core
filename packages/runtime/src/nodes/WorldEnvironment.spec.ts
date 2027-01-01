import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BasicShadowMap,
  Color,
  EquirectangularReflectionMapping,
  Fog,
  FogExp2,
  NeutralToneMapping,
  NoToneMapping,
  PCFShadowMap,
  ReinhardToneMapping,
  Scene,
  Texture,
  VSMShadowMap,
  type Camera,
  type DataTexture,
  type Material,
  type Object3D,
  type ShadowMapType,
  type ToneMapping,
  type WebGLRenderer,
} from 'three';
import { AssetLoader } from '../core/AssetLoader';
import { AudioService } from '../core/AudioService';
import { ResourceManager } from '../core/ResourceManager';
import { RuntimeRenderer } from '../core/RuntimeRenderer';
import { SceneLoader } from '../core/SceneLoader';
import type { SceneManager } from '../core/SceneManager';
import { SceneRunner } from '../core/SceneRunner';
import { SceneSaver } from '../core/SceneSaver';
import { ScriptRegistry } from '../core/ScriptRegistry';
import { createHeadlessGame } from '../testing';
import { Camera3D } from './3D/Camera3D';
import { GeometryMesh } from './3D/GeometryMesh';
import { NodeBase } from './NodeBase';
import { WorldEnvironment, WorldLook, type WorldEnvironmentProps } from './WorldEnvironment';

let next = 0;
const environment = (props: Partial<WorldEnvironmentProps> = {}): WorldEnvironment =>
  new WorldEnvironment({ id: `env-${++next}`, name: 'World', ...props });

const group = (...children: NodeBase[]): NodeBase => {
  const node = new NodeBase({ id: `group-${++next}`, name: 'group', type: 'Group' });
  node.add(...children);
  return node;
};

interface FakeGl {
  toneMapping: ToneMapping;
  toneMappingExposure: number;
  shadowMap: { type: ShadowMapType };
}
const fakeGl = (): FakeGl => ({
  toneMapping: NoToneMapping,
  toneMappingExposure: 1,
  shadowMap: { type: PCFShadowMap },
});
const today = (): Scene => {
  const scene = new Scene();
  scene.background = new Color('#202020'); // as SceneRunner makes it
  return scene;
};
const state = (scene: Scene, gl: FakeGl): unknown => ({
  background: (scene.background as Color).getHexString(),
  fog: scene.fog,
  tone: gl.toneMapping,
  exposure: gl.toneMappingExposure,
  shadows: gl.shadowMap.type,
});

describe('WorldLook', () => {
  it('writes what the node says', () => {
    const [scene, gl] = [today(), fakeGl()];
    const look = new WorldLook(scene, gl);
    const node = environment({
      backgroundColor: '#93a0ad',
      fog: 'linear',
      fogColor: '#93a0ad',
      fogNear: 5,
      fogFar: 60,
      toneMapping: 'neutral',
      exposure: 1.5,
      shadowType: 'vsm',
    });
    look.apply([node]);
    expect(state(scene, gl)).toMatchObject({
      background: '93a0ad',
      tone: NeutralToneMapping,
      exposure: 1.5,
      shadows: VSMShadowMap,
    });
    const fog = scene.fog as Fog;
    expect(fog).toBeInstanceOf(Fog);
    expect([fog.color.getHexString(), fog.near, fog.far]).toEqual(['93a0ad', 5, 60]);

    node.fogFar = 80;
    look.apply([node]);
    expect(scene.fog).toBe(fog); // three.js relinks a material whose fog is another object
    expect(fog.far).toBe(80);

    node.fog = 'exponential';
    node.fogDensity = 0.04;
    node.shadowType = 'basic';
    look.apply([node]);
    expect(scene.fog).toBeInstanceOf(FogExp2);
    expect((scene.fog as FogExp2).density).toBe(0.04);
    expect(gl.shadowMap.type).toBe(BasicShadowMap);
  });

  it('takes back a colour a script changed in place', () => {
    const scene = today();
    const look = new WorldLook(scene, fakeGl());
    const node = environment({ backgroundColor: '#93a0ad', fog: 'linear', fogColor: '#93a0ad' });
    look.apply([node]);
    (scene.background as Color).set('#ff0000');
    scene.fog!.color.set('#ff0000');
    look.apply([node]);
    expect((scene.background as Color).getHexString()).toBe('93a0ad');
    expect(scene.fog!.color.getHexString()).toBe('93a0ad');
  });

  it('keeps the far end of a linear fog behind the near one', () => {
    const scene = today();
    const look = new WorldLook(scene, fakeGl());
    const node = environment({ fog: 'linear', fogNear: 50, fogFar: 50 });
    for (const far of [50, 20]) {
      node.fogFar = far;
      look.apply([node]);
      const fog = scene.fog as Fog;
      expect(fog.near).toBe(50);
      expect(fog.far).toBeGreaterThan(50);
    }
    // The shader has 32-bit floats: a hair's breadth is nothing at a great distance.
    for (const distance of [1e6, 1e9]) {
      Object.assign(node, { fogNear: distance, fogFar: distance });
      look.apply([node]);
      const { near, far } = scene.fog as Fog;
      expect(Math.fround(far)).toBeGreaterThan(Math.fround(near));
    }
  });

  it('a node with all defaults is what a scene without one looks like', () => {
    const [scene, gl] = [today(), fakeGl()];
    const before = state(scene, gl);
    new WorldLook(scene, gl).apply([environment()]);
    expect(state(scene, gl)).toEqual(before);
  });

  it('paints a sky from the bottom over the horizon to the top', () => {
    const scene = today();
    new WorldLook(scene, fakeGl()).apply([
      environment({
        background: 'sky',
        skyTopColor: '#0000ff',
        skyHorizonColor: '#ffffff',
        skyBottomColor: '#ff0000',
      }),
    ]);
    const sky = scene.background as DataTexture;
    expect(sky.mapping).toBe(EquirectangularReflectionMapping);
    const { data, width, height } = sky.image;
    const row = (y: number): number[] => [...data!.slice(y * width * 4, y * width * 4 + 3)];
    expect(row(0)).toEqual([255, 2, 2]);
    expect(row(height / 2)).toEqual([253, 253, 255]);
    expect(row(height - 1)).toEqual([2, 2, 255]);
    expect(scene.environment).toBeNull(); // the light is asked for apart
  });

  it('lights with the background: the sky, or a flat colour', () => {
    const scene = today();
    const look = new WorldLook(scene, fakeGl());
    const node = environment({ background: 'sky', environmentIntensity: 0.5 });
    look.apply([node]);
    expect(scene.environment).toBe(scene.background);
    expect(scene.environmentIntensity).toBe(0.5);
    node.background = 'color';
    node.backgroundColor = '#804020';
    look.apply([node]);
    expect((scene.background as Color).getHexString()).toBe('804020');
    const light = scene.environment as DataTexture;
    expect(new Set(light.image.data)).toEqual(new Set([0x80, 0x40, 0x20, 0xff]));
  });

  it('shows the image when it is there, the colour until then, and leaves the file alone', () => {
    const scene = today();
    const look = new WorldLook(scene, fakeGl());
    const node = environment({ background: 'image', backgroundColor: '#93a0ad' });
    look.apply([node]);
    expect((scene.background as Color).getHexString()).toBe('93a0ad');
    const file = (node.image = new Texture());
    const freed = vi.fn();
    file.addEventListener('dispose', freed);
    const { mapping } = file;
    look.apply([node]);
    const shown = scene.background as Texture;
    expect(shown.source).toBe(file.source);
    expect(shown.mapping).toBe(EquirectangularReflectionMapping);
    look.restore();
    expect(file.mapping).toBe(mapping);
    expect(freed).not.toHaveBeenCalled();
  });

  it('makes a panorama once, and frees it when another takes its place or none is wanted', () => {
    const scene = today();
    const look = new WorldLook(scene, fakeGl());
    const node = environment({ background: 'sky', environmentIntensity: 1 });
    const freed = (): (() => number) => {
      const spy = vi.fn();
      (scene.background as Texture).addEventListener('dispose', spy);
      return () => spy.mock.calls.length;
    };
    look.apply([node]);
    const first = scene.background;
    const firstFreed = freed();
    node.environmentIntensity = 2;
    look.apply([node]);
    expect(scene.background).toBe(first);
    expect(firstFreed()).toBe(0);

    node.skyTopColor = '#000000';
    look.apply([node]);
    expect(firstFreed()).toBe(1);
    const secondFreed = freed();
    node.image = new Texture();
    node.background = 'image';
    look.apply([node]);
    expect(secondFreed()).toBe(1);
    const thirdFreed = freed();
    node.visible = false; // as when the scene is over: `restore`
    look.apply([node]);
    expect(thirdFreed()).toBe(1);
    expect(scene.environment).toBeNull();
    expect(scene.environmentIntensity).toBe(1);
  });

  it('gives back what was there when the node is hidden, and when it is gone', () => {
    const [scene, gl] = [today(), fakeGl()];
    const own = (scene.fog = new Fog('#ff0000')); // a script's
    gl.toneMapping = ReinhardToneMapping;
    const before = state(scene, gl);
    const look = new WorldLook(scene, gl);
    const node = environment({ toneMapping: 'neutral', exposure: 2, backgroundColor: '#ffffff' });
    const parent = group(node);
    for (const leave of [
      () => (node.visible = false),
      () => (parent.visible = false),
      () => parent.remove(node),
    ]) {
      node.visible = parent.visible = true;
      look.apply([parent]);
      expect(gl.toneMapping).toBe(NeutralToneMapping);
      expect(scene.fog).toBeNull();
      leave();
      look.apply([parent]);
      expect(state(scene, gl)).toEqual(before);
      expect(scene.fog).toBe(own);
    }
  });

  it('the first visible node in document order wins', () => {
    const [scene, gl] = [today(), fakeGl()];
    const look = new WorldLook(scene, gl);
    const [nested, second, last] = ['#111111', '#222222', '#333333'].map(backgroundColor =>
      environment({ backgroundColor })
    );
    const roots = [group(group(nested), second), last];
    const shown = (): string => {
      look.apply(roots);
      return (scene.background as Color).getHexString();
    };
    expect(shown()).toBe('111111');
    nested.visible = false;
    expect(shown()).toBe('222222');
    roots[0].visible = false;
    expect(shown()).toBe('333333');
  });

  it('leaves the fog out on request: a free camera stands far outside the scene', () => {
    const [scene, gl] = [today(), fakeGl()];
    const look = new WorldLook(scene, gl);
    const nodes = [environment({ fog: 'linear' })];
    look.apply(nodes, { fog: false });
    expect(scene.fog).toBeNull();
    look.apply(nodes);
    expect(scene.fog).not.toBeNull();
  });

  it('a renderer without a WebGL context gets the scene part only', () => {
    const scene = today();
    const renderer = Object.freeze({});
    const look = new WorldLook(scene, renderer);
    look.apply([environment({ fog: 'linear', toneMapping: 'aces', shadowType: 'vsm' })]);
    expect(scene.fog).not.toBeNull();
    look.restore();
    expect(scene.fog).toBeNull();
  });

  it('reaches the WebGL renderer through RuntimeRenderer', () => {
    const gl = fakeGl();
    const renderer = Object.create(RuntimeRenderer.prototype, {
      renderer: { value: gl },
    }) as RuntimeRenderer;
    new WorldLook(today(), renderer).apply([
      environment({ toneMapping: 'neutral', exposure: 2, shadowType: 'vsm' }),
    ]);
    expect([gl.toneMapping, gl.toneMappingExposure, gl.shadowMap.type]).toEqual([
      NeutralToneMapping,
      2,
      VSMShadowMap,
    ]);
  });
});

describe('WorldEnvironment', () => {
  it('reads a wrong value as the default, and keeps exposure above zero', () => {
    const node = new WorldEnvironment({
      id: 'env',
      properties: { toneMapping: 'filmic', fogFar: 'far', exposure: 0, fogColor: 7 },
    });
    expect([node.toneMapping, node.fogFar, node.fogColor]).toEqual(['none', 100, '#202020']);
    expect(node.exposure).toBeGreaterThan(0);
  });

  const loader = (): SceneLoader =>
    new SceneLoader(
      new AssetLoader(new ResourceManager('/'), new AudioService()),
      new ScriptRegistry(),
      new ResourceManager('/')
    );
  const load = (properties: string) =>
    loader().parseScene(`version: 1.0.0
root:
  - id: env
    type: WorldEnvironment
    properties: ${properties}
`);

  it('saves the image as a texture reference, and reads a plain path too', async () => {
    const saved = (node: WorldEnvironment): unknown => {
      const properties = {};
      node.writeConfig(properties);
      return properties;
    };
    const url = 'res://sky.jpg';
    for (const backgroundImage of [url, { type: 'texture', url }]) {
      const node = new WorldEnvironment({ id: 'env', properties: { backgroundImage } });
      expect(node.backgroundImage).toBe(url);
      expect(saved(node)).toEqual({ backgroundImage: { type: 'texture', url } });
      node.backgroundImage = '';
      expect(saved(node)).toEqual({});
    }
  });

  it('saves only what differs from the defaults, and drops a value set back', async () => {
    const graph = await load('{ fog: exponential, fogDensity: 0.02, toneMapping: agx }');
    const node = graph.rootNodes[0] as WorldEnvironment;
    expect(node).toBeInstanceOf(WorldEnvironment);
    const saved = (): unknown => new SceneSaver().serializeSceneDocument(graph).root[0].properties;
    expect(saved()).toEqual({ fog: 'exponential', fogDensity: 0.02, toneMapping: 'agx' });
    node.toneMapping = 'none';
    node.backgroundColor = '#abcdef';
    expect(saved()).toEqual({ backgroundColor: '#abcdef', fog: 'exponential', fogDensity: 0.02 });
  });
});

describe('WorldEnvironment in a running scene', () => {
  interface Internals {
    runtimeGraph: unknown;
    scene: Scene;
    isRunning: boolean;
    prepareFrame(): void;
    warmUpShaders(): void;
  }
  const harness = (nodes: NodeBase[], gl: object = fakeGl()) => {
    const canvas = document.createElement('canvas');
    const renderer = Object.create(RuntimeRenderer.prototype, {
      renderer: { value: gl },
      canvas: { value: canvas },
    }) as RuntimeRenderer;
    const runner = new SceneRunner(
      {} as SceneManager,
      renderer,
      new AudioService(),
      new AssetLoader(new ResourceManager('/'), new AudioService())
    );
    const inner = runner as unknown as Internals;
    inner.runtimeGraph = { rootNodes: nodes };
    if (nodes.length > 0) inner.scene.add(...nodes);
    return { runner, inner };
  };

  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('writes nothing to the scene or the renderer when no scene has the node', () => {
    const gl = Object.freeze({ ...fakeGl(), shadowMap: Object.freeze({ type: PCFShadowMap }) });
    const { inner } = harness([new Camera3D({ id: 'camera' })], gl);
    const { background } = inner.scene;
    for (const key of ['background', 'environment', 'environmentIntensity', 'fog'] as const) {
      const value = inner.scene[key];
      Object.defineProperty(inner.scene, key, { value, writable: false });
    }
    inner.prepareFrame();
    inner.prepareFrame();
    expect(inner.scene.background).toBe(background);
  });

  it('applies it with the frame, and takes it back with the scene', () => {
    const gl = fakeGl();
    const node = environment({ toneMapping: 'neutral', fog: 'linear', backgroundColor: '#ffffff' });
    const { runner, inner } = harness([new Camera3D({ id: 'camera' }), group(node)], gl);
    const before = state(inner.scene, gl);
    inner.prepareFrame();
    expect(gl.toneMapping).toBe(NeutralToneMapping);
    node.visible = false;
    inner.prepareFrame();
    expect(state(inner.scene, gl)).toEqual(before);
    node.visible = true;
    inner.prepareFrame();
    runner.stop();
    expect(state(inner.scene, gl)).toEqual(before);
  });

  it('applies it before the first programs are compiled', () => {
    const seen: unknown[] = [];
    const gl = {
      ...fakeGl(),
      getRenderTarget: () => null,
      setRenderTarget: () => {},
      render: () => {},
      properties: { get: () => ({}) },
      compile: (list: Object3D, _camera: Camera, scene: Scene) =>
        list.traverse(o => {
          if (!(o as unknown as { material?: Material }).material) return;
          seen.push([scene.fog !== null, gl.toneMapping, gl.shadowMap.type]);
        }),
    };
    const box = new GeometryMesh({ id: 'box', name: 'box' });
    const node = environment({ toneMapping: 'neutral', fog: 'linear', shadowType: 'vsm' });
    const { inner } = harness([new Camera3D({ id: 'camera' }), box, node], gl);
    inner.warmUpShaders();
    expect(seen[0]).toEqual([true, NeutralToneMapping, VSMShadowMap]);
  });

  it('runs headless', async () => {
    vi.useRealTimers();
    const game = await createHeadlessGame({
      files: {
        'scenes/main.pix3scene': `version: 1.0.0
root:
  - id: camera
    type: Camera3D
  - id: env
    type: WorldEnvironment
    properties: { toneMapping: aces, fog: linear, shadowType: vsm, background: sky, environmentIntensity: 1 }
`,
      },
    });
    await game.start('scenes/main.pix3scene');
    expect(await game.step(10)).toBe(10);
    expect(game.errors).toEqual([]);
    await game.disposeAsync();
  });
});

// The type a host hands in: both the three.js renderer and the runtime's own.
void ((gl: WebGLRenderer, runtime: RuntimeRenderer) => [
  new WorldLook(new Scene(), gl),
  new WorldLook(new Scene(), runtime),
]);
