import { expect, it } from 'vitest';
import { createHeadlessGame, type HeadlessGame } from '../testing/headless-game';
import { SceneSaver } from './SceneSaver';

// A clone of a prefab keeps the groups its file gives the nodes (spec §6.19.3): the root's, the
// inner nodes', and those of a prefab inside the prefab.
const inner = `version: 1.0.0
root:
  - id: inner
    type: Node3D
    name: Inner
    groups: [inner-root]
    children:
      - id: wheel
        type: Node3D
        name: Wheel
        groups: [wheels, ' round ']
`;
const outer = `version: 1.0.0
root:
  - id: outer
    type: Node3D
    name: Outer
    groups: [cars]
    children:
      - id: socket
        type: Node3D
        name: Socket
        groups: [sockets]
      - id: axle
        name: Axle
        instance: res://inner.pix3scene
        groups: [axles]
`;
const main = `version: 1.0.0
root:
  - id: world
    type: Node3D
    name: World
    children:
      - id: plain
        name: Plain
        instance: res://outer.pix3scene
      - id: own
        name: Own
        instance: res://outer.pix3scene
        groups: [cars, player]
`;
const empty = `version: 1.0.0
root:
  - { id: world, type: Node3D, name: World }
`;
const files = {
  'main.pix3scene': main,
  'empty.pix3scene': empty,
  'outer.pix3scene': outer,
  'inner.pix3scene': inner,
};

const names = (game: HeadlessGame, group: string) =>
  game.scene.getNodesInGroup(group).map(node => node.name);

it('an instance in a scene file keeps the groups of the prefab', async () => {
  const game = await createHeadlessGame({ files });
  await game.start('main.pix3scene');

  expect(names(game, 'sockets')).toEqual(['Socket', 'Socket']);
  expect(names(game, 'wheels')).toEqual(['Wheel', 'Wheel']);
  expect(names(game, 'round')).toEqual(['Wheel', 'Wheel']);
  // A nested instance has its own groups and those of its prefab's root.
  expect(names(game, 'axles')).toEqual(['Axle', 'Axle']);
  expect(names(game, 'inner-root')).toEqual(['Axle', 'Axle']);
  // So has the instance itself; a group both name is there once.
  expect(names(game, 'cars')).toEqual(['Plain', 'Own']);
  expect([...game.scene.findNode('Own')!.groups]).toEqual(['cars', 'player']);
  expect(game.errors).toEqual([]);
  game.dispose();
});

it('a prefab spawned at run time keeps its groups', async () => {
  const game = await createHeadlessGame({ files });
  await game.start('empty.pix3scene');
  await game.scene.instantiate('res://outer.pix3scene');

  expect(names(game, 'cars')).toEqual(['Outer']);
  expect(names(game, 'sockets')).toEqual(['Socket']);
  expect(names(game, 'wheels')).toEqual(['Wheel']);
  expect(names(game, 'axles')).toEqual(['Axle']);
  expect(names(game, 'inner-root')).toEqual(['Axle']);
  expect(game.errors).toEqual([]);
  game.dispose();
});

it('a save writes the groups the scene gives an instance, not those of its prefab', async () => {
  const game = await createHeadlessGame({ files });
  await game.start('main.pix3scene');
  const parse = (text: string) => game.runner['sceneManager'].parseScene(text);
  const saver = new SceneSaver();

  const graph = await parse(main);
  const saved = saver.serializeSceneDocument(graph).root[0].children!;
  expect(saved.map(node => node.groups)).toEqual([undefined, ['cars', 'player']]);
  expect(saved.map(node => node.overrides)).toEqual([undefined, undefined]);
  const text = saver.serializeScene(graph);
  expect(saver.serializeScene(await parse(text))).toBe(text);

  // A group the editor adds to the instance is the scene's.
  graph.nodeMap.get('plain')!.addToGroup('parked');
  expect(saver.serializeSceneDocument(graph).root[0].children![0].groups).toEqual(['parked']);
  game.dispose();
});
