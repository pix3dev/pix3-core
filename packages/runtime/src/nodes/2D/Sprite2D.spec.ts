import { describe, expect, it } from 'vitest';
import { Texture, type Mesh, type MeshBasicMaterial } from 'three';

import { Sprite2D } from './Sprite2D';
import { reactiveSchemaPropertyNames } from '../../fw/reactive-schema-properties';

/** The rendered surface: size lives on mesh.scale, the pivot on mesh.position. */
const meshOf = (sprite: Sprite2D): Mesh => (sprite as unknown as { mesh: Mesh }).mesh;
const materialOf = (sprite: Sprite2D): MeshBasicMaterial =>
  (sprite as unknown as { material: MeshBasicMaterial }).material;

describe('Sprite2D schema-property reactivity (direct script assignment)', () => {
  it('installs the schema-backed fields as reactive accessors', () => {
    const sprite = new Sprite2D({ id: 's', name: 'S' });
    const reactive = reactiveSchemaPropertyNames(sprite);
    // updateSize/applyAnchorOffset are private — before the install these writes had no
    // working script spelling at all.
    for (const name of ['width', 'height', 'anchor', 'texture', 'textureKey']) {
      expect(reactive.has(name), `expected "${name}" to be reactive`).toBe(true);
    }
  });

  it('width/height assignment rescales the mesh (not just the field)', () => {
    const sprite = new Sprite2D({ id: 's', name: 'S', width: 100, height: 50 });
    expect(meshOf(sprite).scale.x).toBe(100);

    sprite.width = 200;
    expect(meshOf(sprite).scale.x).toBe(200);
    expect(meshOf(sprite).scale.y).toBe(50);

    sprite.height = 80;
    expect(meshOf(sprite).scale.y).toBe(80);
  });

  it('width assignment on an unsized sprite uses the placeholder height, like the Inspector', () => {
    const sprite = new Sprite2D({ id: 's', name: 'S' });
    sprite.width = 200;
    expect(meshOf(sprite).scale.x).toBe(200);
    expect(meshOf(sprite).scale.y).toBe(64);
  });

  it('one axis set before the picture lands leaves the other to the picture', () => {
    const wide = new Sprite2D({ id: 'w' });
    wide.width = 300;
    const tall = new Sprite2D({ id: 't' });
    tall.height = 300;
    for (const sprite of [wide, tall]) {
      const texture = new Texture();
      texture.image = { width: 200, height: 100 };
      sprite.setTexture(texture);
    }
    expect([wide.width, wide.height]).toEqual([300, 100]);
    expect([tall.width, tall.height]).toEqual([200, 300]);
    expect([meshOf(wide).scale.y, meshOf(tall).scale.x]).toEqual([100, 200]);
  });

  it('anchor assignment moves the mesh pivot offset', () => {
    const sprite = new Sprite2D({ id: 's', name: 'S', width: 100, height: 100 });
    expect(meshOf(sprite).position.x).toBe(0); // default centre anchor

    sprite.anchor = { x: 0, y: 0 };
    expect(meshOf(sprite).position.x).toBe(50);
    expect(meshOf(sprite).position.y).toBe(50);
  });

  it('an anchor changed in place moves the pivot on the next tick', () => {
    const sprite = new Sprite2D({ id: 's', width: 100, height: 100 });
    sprite.anchor.x = 0;
    sprite.tick(1 / 60);
    expect(meshOf(sprite).position.toArray()).toEqual([50, 0, 0]);
  });

  it('a fit set before the picture lands leaves the size to the picture', () => {
    const sprite = new Sprite2D({ id: 's' });
    sprite.fit = 'contain';
    const texture = new Texture();
    texture.image = { width: 200, height: 100 };
    sprite.setTexture(texture);
    expect([sprite.width, sprite.height]).toEqual([200, 100]);
  });

  it('leaves the material untouched by unrelated writes (sanity)', () => {
    const sprite = new Sprite2D({ id: 's', name: 'S', width: 10, height: 10, color: '#ff0000' });
    sprite.width = 20;
    expect(materialOf(sprite).color.getHex()).toBe(0xff0000);
  });
});

describe('Sprite2D.fit', () => {
  /** A 200×100 (2:1) image. */
  const wideTexture = (): Texture => {
    const texture = new Texture();
    texture.image = { width: 200, height: 100 };
    return texture;
  };

  it('stretch (default) distorts to the box; contain draws the image whole inside it', () => {
    const stretched = new Sprite2D({ id: 's', width: 100, height: 100 });
    stretched.setTexture(wideTexture());
    expect([meshOf(stretched).scale.x, meshOf(stretched).scale.y]).toEqual([100, 100]);

    const contained = new Sprite2D({ id: 'c', width: 100, height: 100, fit: 'contain' });
    contained.setTexture(wideTexture());
    expect([meshOf(contained).scale.x, meshOf(contained).scale.y]).toEqual([100, 50]);
    // The box stays what layout and scripts set; only the drawn quad shrinks.
    expect([contained.width, contained.height]).toEqual([100, 100]);
  });

  it('a sprite whose picture is taken off fills its box, and still knows the natural size', () => {
    const texturePath = 'res://wide.png';
    const sprite = new Sprite2D({ id: 'n', width: 100, height: 100, fit: 'contain', texturePath });
    sprite.setTexture(wideTexture());
    sprite.texturePath = null;
    expect([meshOf(sprite).scale.x, meshOf(sprite).scale.y]).toEqual([100, 100]);
    // The inspector reads it: undoing a cleared picture in the editor loads nothing on the node.
    expect([sprite.originalWidth, sprite.originalHeight, sprite.textureAspectRatio]).toEqual([
      200, 100, 2,
    ]);
  });

  it('cover fills the box and crops the overflow symmetrically (via the texture region)', () => {
    const covered = new Sprite2D({ id: 'v', width: 100, height: 100, fit: 'cover' });
    covered.setTexture(wideTexture());
    expect([meshOf(covered).scale.x, meshOf(covered).scale.y]).toEqual([100, 100]);
    const map = materialOf(covered).map as Texture;
    expect(map.repeat.x).toBeCloseTo(0.5);
    expect(map.offset.x).toBeCloseTo(0.25);
    expect(map.repeat.y).toBeCloseTo(1);

    covered.setFit('stretch');
    expect((materialOf(covered).map as Texture).repeat.x).toBeCloseTo(1);
  });

  it('round-trips through the scene file and the inspector schema', () => {
    const sprite = new Sprite2D({ id: 'x', width: 10, height: 10 });
    const def = Sprite2D.getPropertySchema().properties.find(p => p.name === 'fit');
    def?.setValue(sprite, 'cover');
    expect(sprite.fit).toBe('cover');
    def?.setValue(sprite, 'bogus');
    expect(sprite.fit).toBe('stretch');
  });
});
