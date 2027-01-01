import { describe, expect, it, vi } from 'vitest';
import { WebGLRenderTarget, type OrthographicCamera } from 'three';
import { AssetLoader } from '../../core/AssetLoader';
import { AudioService } from '../../core/AudioService';
import { ResourceManager } from '../../core/ResourceManager';
import { SceneLoader } from '../../core/SceneLoader';
import { SceneSaver } from '../../core/SceneSaver';
import { ScriptRegistry } from '../../core/ScriptRegistry';
import { getNodePropertySchema } from '../../fw/property-schema-utils';
import { DirectionalLightNode } from './DirectionalLightNode';
import { PointLightNode } from './PointLightNode';
import { SpotLightNode } from './SpotLightNode';

type LightNode = DirectionalLightNode | SpotLightNode | PointLightNode;

const CASES = [
  ['DirectionalLightNode', DirectionalLightNode, 2048],
  ['SpotLightNode', SpotLightNode, 512],
  ['PointLightNode', PointLightNode, 512],
] as const;

const load = async (type: string, properties: string): Promise<LightNode> => {
  const resources = new ResourceManager('/');
  const loader = new SceneLoader(
    new AssetLoader(resources, new AudioService()),
    new ScriptRegistry(),
    resources
  );
  const yaml = `version: 1.0.0\nroot:\n  - id: l\n    type: ${type}\n    properties: ${properties}\n`;
  const graph = await loader.parseScene(yaml, { filePath: 'res://a.pix3scene' });
  return graph.rootNodes[0] as LightNode;
};

const savedKeys = (node: LightNode): Record<string, unknown> =>
  new SceneSaver().serializeSceneDocument({
    version: '1.0.0',
    metadata: {},
    rootNodes: [node],
    nodeMap: new Map([[node.nodeId, node]]),
  }).root[0].properties ?? {};

const set = (node: LightNode, name: string, value: unknown): void => {
  const property = getNodePropertySchema(node).properties.find(p => p.name === name);
  if (!property) throw new Error(`no ${name}`);
  property.setValue(node, value);
};

describe.each(CASES)('shadow settings of %s', (type, Light, mapSize) => {
  it('keeps the values of three.js by default and writes none of them', () => {
    const node = new Light({ id: 'l', name: 'L' });
    expect(node.light.shadow).toMatchObject({ bias: 0, normalBias: 0, radius: 1, intensity: 1 });
    expect(node.light.shadow.mapSize.toArray()).toEqual([mapSize, mapSize]);
    const names = Object.keys(savedKeys(node)).filter(key => key.startsWith('shadow'));
    // A sun has always written these two.
    expect(names).toEqual(
      type === 'DirectionalLightNode' ? ['shadowCameraSize', 'shadowMapSize'] : []
    );
  });

  it('loads, saves and goes back to the default', async () => {
    const authored = {
      shadowMapSize: 1024,
      shadowBias: -0.0005,
      shadowNormalBias: 0.02,
      shadowRadius: 3,
      shadowIntensity: 0.6,
    };
    const node = await load(type, JSON.stringify(authored));
    expect(node.light.shadow).toMatchObject({
      bias: -0.0005,
      normalBias: 0.02,
      radius: 3,
      intensity: 0.6,
    });
    expect(node.light.shadow.mapSize.toArray()).toEqual([1024, 1024]);
    expect(savedKeys(node)).toMatchObject(authored);
    set(node, 'shadowBias', 0);
    expect(savedKeys(node)).not.toHaveProperty('shadowBias');
  });

  it('takes a map size too small to draw as the smallest one, from a file as from the inspector', async () => {
    for (const size of [0, -5]) {
      const node = await load(type, `{ shadowMapSize: ${size} }`);
      expect(node.light.shadow.mapSize.toArray()).toEqual([64, 64]);
      set(node, 'shadowMapSize', 128);
      set(node, 'shadowMapSize', size);
      expect(node.light.shadow.mapSize.toArray()).toEqual([64, 64]);
    }
  });

  it('keeps softness and darkness within their limits, from a file as from the inspector', async () => {
    const node = await load(type, '{ shadowRadius: -2, shadowIntensity: 1.5 }');
    const { shadow } = node.light;
    expect(shadow).toMatchObject({ radius: 0, intensity: 1 });
    set(node, 'shadowIntensity', -1);
    expect(shadow.intensity).toBe(0);
    set(node, 'shadowRadius', 2);
    set(node, 'shadowRadius', -2);
    set(node, 'shadowIntensity', 1.5);
    expect(shadow).toMatchObject({ radius: 0, intensity: 1 });
  });

  it('makes a new map of the new size, and only for a new size', () => {
    const node = new Light({ id: 'l', name: 'L' });
    const { shadow } = node.light;
    const map = new WebGLRenderTarget(1, 1);
    const pass = new WebGLRenderTarget(1, 1);
    const freed = [vi.spyOn(map, 'dispose'), vi.spyOn(pass, 'dispose')];
    Object.assign(shadow, { map, mapPass: pass });
    set(node, 'shadowMapSize', mapSize);
    expect(shadow.map).toBe(map);
    set(node, 'shadowMapSize', 256);
    expect(shadow.mapSize.toArray()).toEqual([256, 256]);
    expect([shadow.map, shadow.mapPass]).toEqual([null, null]);
    for (const dispose of freed) expect(dispose).toHaveBeenCalledTimes(1);
  });
});

describe('shadowCameraFar of a sun', () => {
  it('is 500 by default, loads, saves, and changes the projection', async () => {
    const plain = new DirectionalLightNode({ id: 'l', name: 'L' });
    expect(plain.light.shadow.camera.far).toBe(500);
    const node = (await load(
      'DirectionalLightNode',
      '{ shadowCameraFar: 60 }'
    )) as DirectionalLightNode;
    const camera: OrthographicCamera = node.light.shadow.camera;
    expect(camera.far).toBe(60);
    expect(savedKeys(node).shadowCameraFar).toBe(60);
    const before = camera.projectionMatrix.clone();
    set(node, 'shadowCameraFar', 500);
    expect(camera.projectionMatrix.equals(before)).toBe(false);
    expect(savedKeys(node)).not.toHaveProperty('shadowCameraFar');
  });

  it('stays beyond the near plane, from a file as from the inspector', async () => {
    const node = (await load(
      'DirectionalLightNode',
      '{ shadowCameraFar: 0 }'
    )) as DirectionalLightNode;
    const { camera } = node.light.shadow;
    expect(camera.far).toBeGreaterThan(camera.near);
    const { far } = camera;
    set(node, 'shadowCameraFar', 60);
    set(node, 'shadowCameraFar', 0);
    expect(camera.far).toBe(far);
  });
});
