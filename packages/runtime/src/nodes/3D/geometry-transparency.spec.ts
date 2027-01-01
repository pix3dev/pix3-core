import { describe, expect, it } from 'vitest';
import { AdditiveBlending, NormalBlending, type Material } from 'three';

import type { SceneService } from '../../core/SceneService';
import { AnimationPlayerBehavior } from '../../animation/AnimationPlayerBehavior';
import { getNodePropertySchema } from '../../fw/property-schema-utils';
import { createHeadlessGame } from '../../testing/headless-game';
import { GeometryMesh, type GeometryMeshProps } from './GeometryMesh';

const box = (material: GeometryMeshProps['material'] = {}) =>
  new GeometryMesh({ id: 'glass', name: 'Glass', geometry: 'box', material });

const look = (node: GeometryMesh) => {
  const m = node.renderMesh!.material as Material & { fog: boolean };
  return {
    opacity: m.opacity,
    transparent: m.transparent,
    depthWrite: m.depthWrite,
    blending: m.blending,
    fog: m.fog,
  };
};
const version = (node: GeometryMesh) => (node.renderMesh!.material as Material).version;
const setProp = (node: GeometryMesh, name: string, value: unknown) =>
  getNodePropertySchema(node)
    .properties.find(p => p.name === name)!
    .setValue(node, value);

const OPAQUE = {
  opacity: 1,
  transparent: false,
  depthWrite: true,
  blending: NormalBlending,
  fog: true,
};
const ADDITIVE = {
  opacity: 1,
  transparent: true,
  depthWrite: false,
  blending: AdditiveBlending,
  fog: false,
};

describe('GeometryMesh opacity and blending', () => {
  it('a mesh that says neither is opaque, as before, and saves neither', () => {
    expect(look(box())).toEqual(OPAQUE);
    const material = box().serializeConfig().material;
    expect(material).not.toHaveProperty('opacity');
    expect(material).not.toHaveProperty('blending');
  });

  it('draws glass and light in every material family', () => {
    for (const type of ['standard', 'lambert', 'basic']) {
      expect(look(box({ type, opacity: 0.4 }))).toEqual({
        ...OPAQUE,
        opacity: 0.4,
        transparent: true,
        depthWrite: false,
      });
      expect(look(box({ type, blending: 'additive' }))).toEqual(ADDITIVE);
    }
  });

  it('clamps opacity and reads an unknown blending as normal', () => {
    expect(box({ opacity: 3 }).opacity).toBe(1);
    expect(box({ opacity: -1 }).opacity).toBe(0);
    expect(box({ blending: 'multiply' }).blending).toBe('normal');
  });

  it('the inspector and a script set the same thing, and back', () => {
    const node = box();
    setProp(node, 'opacity', 0.5);
    setProp(node, 'blending', 'additive');
    expect(look(node)).toEqual({ ...ADDITIVE, opacity: 0.5 });
    expect(node.serializeConfig().material).toMatchObject({ opacity: 0.5, blending: 'additive' });
    node.opacity = 1;
    node.blending = 'normal';
    expect(look(node)).toEqual(OPAQUE);
  });

  it('asks three for a program only when the kind of drawing changes', () => {
    const node = box();
    const start = version(node);
    node.opacity = 0.9;
    expect(version(node)).toBe(start + 1);
    node.opacity = 0.5;
    node.opacity = 0;
    expect(version(node)).toBe(start + 1);
    node.opacity = 1;
    expect(version(node)).toBe(start + 2);
    node.blending = 'additive';
    expect(version(node)).toBe(start + 3);
    node.opacity = 0.5; // additive is transparent already
    expect(version(node)).toBe(start + 3);
  });

  it('keeps both across a material family swap', () => {
    const node = box({ opacity: 0.3, blending: 'additive' });
    node.materialType = 'basic';
    expect(look(node)).toEqual({ ...ADDITIVE, opacity: 0.3 });
    node.opacity = 0.6;
    expect(look(node).opacity).toBe(0.6);
  });

  it('fades with hide() and show(), back to the authored opacity', () => {
    const node = box({ opacity: 0.8 });
    node.hide(1);
    node.tick(0.5);
    expect(look(node).opacity).toBeCloseTo(0.4);
    node.tick(0.5);
    expect(node.visible).toBe(false);
    node.show(0);
    expect(look(node).opacity).toBe(0.8);
  });

  it('a clip keys the opacity', () => {
    const node = box();
    const player = new AnimationPlayerBehavior('p', 'core:AnimationPlayer');
    player.scene = {
      getAssetLoader: () => ({}),
      getAudioService: () => ({}),
    } as unknown as SceneService;
    const keys = [
      { time: 0, value: 1, easing: 'linear' },
      { time: 1, value: 0, easing: 'linear' },
    ];
    const track = {
      kind: 'property',
      targetPath: '',
      property: 'opacity',
      valueType: 'number',
      keys,
    };
    const animations = { clips: [{ name: 'out', duration: 1, loop: false, tracks: [track] }] };
    player.config = { ...player.config, autoplay: 'out', animations };
    node.addComponent(player);
    node.tick(0.25);
    expect(look(node).opacity).toBeCloseTo(0.75);
  });

  it('loads from a scene and a prefab, takes an instance override, and fades with a tween', async () => {
    const game = await createHeadlessGame({
      files: {
        'scenes/prefabs/lamp.pix3scene': `version: 1.0.0
root:
  - id: lamp
    type: Node3D
    children:
      - id: glass
        type: GeometryMesh
        name: glass
        properties: { material: { opacity: 0.4, blending: additive } }
`,
        'scenes/main.pix3scene': `version: 1.0.0
root:
  - id: a
    instance: res://scenes/prefabs/lamp.pix3scene
  - id: b
    instance: res://scenes/prefabs/lamp.pix3scene
    overrides:
      byLocalId:
        glass: { properties: { opacity: 0.9, blending: normal } }
`,
      },
    });
    await game.start('scenes/main.pix3scene');
    const glass = (id: string) => game.scene.findNode(id)!.findByName('glass') as GeometryMesh;
    expect(look(glass('a'))).toEqual({ ...ADDITIVE, opacity: 0.4 });
    expect(look(glass('b'))).toMatchObject({ opacity: 0.9, blending: NormalBlending, fog: true });

    game.scene.tween.fadeOut(glass('b'), 0.1);
    await game.step(3);
    expect(look(glass('b')).opacity).toBeLessThan(0.9);
    expect(look(glass('b')).opacity).toBeGreaterThan(0);
    await game.step(10);
    expect(glass('b').visible).toBe(false);
    expect(game.errors).toEqual([]);
    game.dispose();
  });
});
