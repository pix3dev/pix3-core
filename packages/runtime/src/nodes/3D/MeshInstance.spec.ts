import { describe, expect, it, vi } from 'vitest';
import { AnimationClip, Mesh, VectorKeyframeTrack } from 'three';

import { AssetLoader } from '../../core/AssetLoader';
import type { ResourceManager } from '../../core/ResourceManager';
import type { SceneService } from '../../core/SceneService';
import { reactiveSchemaPropertyNames } from '../../fw/reactive-schema-properties';
import { NodeBase } from '../NodeBase';
import { GeometryMesh } from './GeometryMesh';
import { MeshInstance } from './MeshInstance';

it('a model that a script loads itself has shadows, and does not load again in the scene', async () => {
  const ship = {
    asset: { version: '2.0' },
    scenes: [{ nodes: [0] }],
    nodes: [{ name: 'hull', mesh: 0 }],
    meshes: [{ primitives: [{ attributes: {} }] }],
  };
  const readBlob = vi.fn(async () => new Blob([JSON.stringify(ship)]));
  const loader = new AssetLoader({ readBlob } as unknown as ResourceManager);
  const root = new NodeBase({ id: 'root' });
  root.scene = { getAssetLoader: () => loader } as unknown as SceneService;

  const { node } = await loader.loadAsset('res://ship.gltf');
  expect(node.getObjectByName('hull')).toMatchObject({ castShadow: true, receiveShadow: true });
  root.adoptChild(node);
  await node.loadFiles();
  expect(readBlob).toHaveBeenCalledTimes(1);
  expect(node.getObjectsByProperty('name', 'hull')).toHaveLength(1);
});

it('a model that lands after the nodes under it: its flags and clips are its own', async () => {
  const arm = Object.assign(new Mesh(), { name: 'Arm' });
  const wave = new VectorKeyframeTrack('Arm.position', [0, 1], [5, 0, 0, 5, 0, 0]);
  const file = Object.assign(new NodeBase({ id: 'enemy' }), {
    animations: [new AnimationClip('wave', 1, [wave])],
  });
  file.add(arm);
  const loader = { loadAsset: async () => ({ node: file }) };

  const enemy = new MeshInstance({ id: 'enemy', src: 'res://enemy.glb', initialAnimation: 'wave' });
  const ring = new GeometryMesh({
    id: 'ring',
    name: 'Arm',
    castShadow: false,
    receiveShadow: false,
  });
  const turret = new MeshInstance({ id: 'turret', castShadow: false });
  const barrel = new Mesh();
  turret.add(barrel);
  turret.applyLoadedShadowProperties();
  enemy.adoptChild(ring);
  enemy.adoptChild(turret);
  enemy.scene = { getAssetLoader: () => loader } as unknown as SceneService;
  await enemy.loadFiles();

  const flagsOf = (root: NodeBase | Mesh): boolean[][] =>
    root.getObjectsByProperty('isMesh', true).map(mesh => [mesh.castShadow, mesh.receiveShadow]);
  expect(flagsOf(arm)).toEqual([[true, true]]);
  expect(flagsOf(ring)).toEqual([[false, false]]);
  expect(flagsOf(turret)).toEqual([[false, true]]);
  enemy.receiveShadow = false;
  expect([flagsOf(arm), flagsOf(turret)]).toEqual([[[true, false]], [[false, true]]]);

  expect([arm.position.x, ring.position.x]).toEqual([5, 0]); // the clip's first pose
  expect(enemy.children).toEqual([arm, ring, turret]);
});

describe('MeshInstance script assignments', () => {
  it('propagates castShadow/receiveShadow assignments to the loaded child meshes', () => {
    const node = new MeshInstance({ id: 'm1', name: 'Model' }); // defaults: both true
    // Stand-in for a resolved GLTF: a mesh hierarchy under the container node.
    const child = new Mesh();
    const grandchild = new Mesh();
    child.add(grandchild);
    node.add(child);
    node.applyLoadedShadowProperties(); // what the load path does once the model resolves

    node.castShadow = false;

    // The consequence, not the field: the real renderable meshes stopped casting.
    expect(child.castShadow).toBe(false);
    expect(grandchild.castShadow).toBe(false);
    expect(child.receiveShadow).toBe(true); // the sibling flag is untouched

    node.receiveShadow = false;
    expect(grandchild.receiveShadow).toBe(false);

    node.castShadow = true;
    expect(child.castShadow).toBe(true);
    expect(grandchild.castShadow).toBe(true);
  });

  it('accepts shadow assignments before the GLTF resolves and applies them on load', () => {
    const node = new MeshInstance({ id: 'm2', name: 'Model' });

    // No children yet: the propagation walk visits nothing and must not throw.
    node.castShadow = false;

    const mesh = new Mesh();
    node.add(mesh);
    node.applyLoadedShadowProperties();
    expect(mesh.castShadow).toBe(false);
    expect(mesh.receiveShadow).toBe(true);
  });

  it('installs reactive accessors for the plain fields; isPlaying/isLoop keep their accessors', () => {
    const node = new MeshInstance({ id: 'm3', name: 'Model' });
    const reactive = reactiveSchemaPropertyNames(node);
    for (const name of ['castShadow', 'receiveShadow', 'initialAnimation']) {
      expect(reactive.has(name), `${name} should be reactive`).toBe(true);
    }
    // Already accessor pairs on the class — the install must leave them alone.
    expect(reactive.has('isPlaying')).toBe(false);
    expect(reactive.has('isLoop')).toBe(false);
  });
});
