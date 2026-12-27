import { describe, expect, it } from 'vitest';
import { Group2D } from './Group2D';
import { ColorRect2D } from './ColorRect2D';
import { ScrollContainer2D } from './UI/ScrollContainer2D';
import { SceneLoader } from '../../core/SceneLoader';
import { SceneSaver } from '../../core/SceneSaver';
import { AssetLoader } from '../../core/AssetLoader';
import { AudioService } from '../../core/AudioService';
import { ResourceManager } from '../../core/ResourceManager';
import { ScriptRegistry } from '../../core/ScriptRegistry';
import type { Mesh, MeshBasicMaterial, Object3D, PlaneGeometry } from 'three';

const materialOf = (node: ColorRect2D): MeshBasicMaterial =>
  (node as unknown as { material: MeshBasicMaterial }).material;

describe('Group2D.clipChildren', () => {
  it('puts the group rect as clipping planes on every child material, spawned ones included', () => {
    const board = new Group2D({ id: 'board', width: 200, height: 100, clipChildren: true });
    board.position.set(50, 0, 0);
    const gem = new ColorRect2D({ id: 'gem', width: 10, height: 10 });
    board.adoptChild(gem);
    board.updateMatrixWorld(true);
    board.tick(0);

    const planes = materialOf(gem).clippingPlanes;
    expect(planes).toHaveLength(4);
    // x ∈ [-50, 150], y ∈ [-50, 50]
    expect(planes!.map(plane => plane.constant)).toEqual([50, 150, 50, 50]);

    const spawned = new ColorRect2D({ id: 'spawned', width: 10, height: 10 });
    board.adoptChild(spawned);
    board.tick(0);
    expect(materialOf(spawned).clippingPlanes).toBe(planes);

    board.disownChild(gem);
    board.tick(0);
    expect(materialOf(gem).clippingPlanes).toBeNull();

    board.clipChildren = false;
    expect(materialOf(spawned).clippingPlanes).toBeNull();
  });

  it('round-trips through the scene file', async () => {
    const resources = new ResourceManager('/');
    const loader = new SceneLoader(
      new AssetLoader(resources, new AudioService()),
      new ScriptRegistry(),
      resources
    );
    const graph = await loader.parseScene(`version: 1.0.0
root:
  - id: board
    type: Group2D
    name: Board
    properties:
      width: 200
      height: 100
      clipChildren: true
`);
    const board = graph.rootNodes[0] as Group2D;
    expect(board.clipChildren).toBe(true);
    const yaml = new SceneSaver().serializeScene(graph);
    expect(yaml).toContain('clipChildren: true');
  });
});

describe('a clip inside a clip: the innermost rect wins', () => {
  /** The rect an object is cut to, as the four plane constants: from the left, right, bottom, top. */
  const cutTo = (object: Object3D): number[] | null => {
    const planes = (object as Mesh<PlaneGeometry, MeshBasicMaterial>).material.clippingPlanes;
    return planes && planes.map(plane => plane.constant);
  };
  const meshOf = (node: ColorRect2D): Object3D => node.getObjectByProperty('isMesh', true)!;
  const item = (): ColorRect2D => new ColorRect2D({ id: 'item', width: 20, height: 300 });
  const group = (id: string, width: number, height: number, clipChildren = true): Group2D =>
    new Group2D({ id, width, height, clipChildren });
  /** Does something in its tick, like a script further down the tree than what it changes. */
  class Late extends Group2D {
    constructor(private readonly act: () => void) {
      super({ id: 'late' });
    }
    override tick(dt: number): void {
      super.tick(dt);
      this.act();
    }
  }

  it('a list in a clipping group: its rows get its window, its scrollbar the group', () => {
    const board = group('board', 200, 100);
    const list = new ScrollContainer2D({ id: 'list', width: 80, height: 60 });
    const row = item();
    list.adoptChild(row);
    board.adoptChild(list);
    board.tick(1 / 60);
    board.tick(1 / 60);
    expect(cutTo(meshOf(row))).toEqual([40, 40, 30, 30]);
    const bars = list.children.filter(child => /Scrollbar/.test(child.name));
    expect(bars.map(cutTo)).toEqual([
      [100, 100, 50, 50],
      [100, 100, 50, 50],
    ]);
  });

  it('a list with clipChildren, disposed: a row that outlives it is whole again', () => {
    const list = new ScrollContainer2D({ id: 'l', width: 100, height: 50, clipChildren: true });
    const row = new ColorRect2D({ id: 'row', width: 100, height: 20 });
    list.adoptChild(row);
    list.tick(0);
    expect(materialOf(row).clippingPlanes).toHaveLength(4);
    list.remove(row);
    list.dispose();
    expect(materialOf(row).clippingPlanes ?? []).toHaveLength(0);
  });

  it('a clipping group in a list: its own rect while it clips, the list’s when it stops', () => {
    const list = new ScrollContainer2D({ id: 'list', width: 100, height: 100 });
    const inner = group('inner', 40, 40);
    const inside = item();
    inner.adoptChild(inside);
    list.adoptChild(inner);
    list.tick(1 / 60);
    expect(cutTo(meshOf(inside))).toEqual([20, 20, 20, 20]);

    let clip = false;
    list.adoptChild(new Late(() => (inner.clipChildren = clip)));
    list.tick(1 / 60);
    expect(cutTo(meshOf(inside))).toEqual([50, 50, 50, 50]);

    // Switched on after its own tick: the list's rect for that frame, never none at all.
    clip = true;
    list.tick(1 / 60);
    expect(cutTo(meshOf(inside))).toEqual([50, 50, 50, 50]);
    list.tick(1 / 60);
    expect(cutTo(meshOf(inside))).toEqual([20, 20, 20, 20]);
  });

  const clips: Record<string, (id: string, size: number) => Group2D> = {
    group: (id, size) => group(id, size, size),
    list: (id, size) => new ScrollContainer2D({ id, width: size, height: size }),
  };
  it.each([
    ['group', 'group'],
    ['group', 'list'],
    ['list', 'group'],
    ['list', 'list'],
  ])('what a script adds under a %s, a %s too, is cut in the same frame', (outside, nested) => {
    const outer = clips[outside]('outer', 100);
    const panel = group('panel', 60, 60, false);
    const inner = clips[nested]('inner', 40);
    const plain = item();
    const inside = item();
    inner.adoptChild(inside);
    outer.adoptChild(panel);
    outer.adoptChild(
      new Late(() => {
        if (inner.parentNode) return;
        panel.adoptChild(plain);
        panel.adoptChild(inner);
      })
    );
    const cuts = (): unknown[] => [plain, inside].map(node => cutTo(meshOf(node)));
    outer.tick(1 / 60);
    expect(cuts()).toEqual([
      [50, 50, 50, 50],
      [50, 50, 50, 50], // the inner clip has not run yet
    ]);
    outer.tick(1 / 60);
    expect(cuts()).toEqual([
      [50, 50, 50, 50],
      [20, 20, 20, 20],
    ]);
  });
});
