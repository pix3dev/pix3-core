import { expect, it } from 'vitest';
import { createHeadlessGame } from '../testing/headless-game';
import type { Node2D } from '../nodes/Node2D';
import type { Sprite2D } from '../nodes/2D/Sprite2D';
import type { Button2D } from '../nodes/2D/UI/Button2D';
import type { GeometryMesh } from '../nodes/3D/GeometryMesh';
import type { InstancedMesh3D } from '../nodes/3D/InstancedMesh3D';

// `mid` overrides nodes of its own instance of `inner`; the scene shows a clone of `mid`. What the
// file of `inner` says (`node.properties`) is stale there, so the clone must read the live nodes.
const inner = `version: 1.0.0
root:
  - id: inner
    type: Node3D
    children:
      - { id: lava, name: lava, type: GeometryMesh, properties: { material: { type: basic, color: "#ff8b3d" } } }
      - { id: grass, name: grass, type: InstancedMesh3D, properties: { maxInstances: 4, material: { color: "#ff8b3d" } } }
      - { id: btn, name: btn, type: Button2D, properties: { stateTextureKeys: { hover: old } } }
      - { id: pic, name: pic, type: Sprite2D, properties: { width: 9, height: 9, effects: [{ type: core:tint }] } }
      - { id: row, name: row, type: Group2D, properties: { transform: { position: [5, 6] } } }
`;
const mid = `version: 1.0.0
root:
  - id: mid
    type: Node3D
    children:
      - id: one
        instance: res://inner.pix3scene
        overrides:
          byLocalId:
            lava: { properties: { color: "#00ff00", materialType: lambert } }
            grass: { properties: { color: "#00ff00" } }
            btn: { properties: { textureNormalKey: new } }
            pic: { properties: { fx.tint.enabled: false } }
            row: { properties: { flowEnabled: true, flowGap: 9, transform: { position: [7, 8] } } }
`;
const main = `version: 1.0.0
root:
  - { id: two, instance: res://mid.pix3scene }
`;

it('a clone of a prefab carries what that prefab overrides in an instance of its own', async () => {
  const game = await createHeadlessGame({
    files: { 'main.pix3scene': main, 'mid.pix3scene': mid, 'inner.pix3scene': inner },
  });
  await game.start('main.pix3scene');
  const find = <T>(name: string): T => game.scene.findNode('two')!.findByName(name) as unknown as T;

  expect(find<GeometryMesh>('lava').serializeConfig().material).toMatchObject({
    type: 'lambert',
    color: '#00ff00',
  });
  expect(find<InstancedMesh3D>('grass').serializeMaterialConfig()?.color).toBe('#00ff00');
  expect(find<Button2D>('btn').stateTextureKeys).toEqual({ normal: 'new', hover: 'old' });
  expect(find<Sprite2D>('pic').getShaderEffectStack().serialize()[0].enabled).toBe(false);
  const row = find<Node2D>('row');
  expect(row.flow).toMatchObject({ enabled: true, gap: 9 });
  expect(row.position.toArray()).toEqual([7, 8, 0]);
  expect(game.errors).toEqual([]);
  game.dispose();
});
