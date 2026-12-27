import { describe, expect, it, vi } from 'vitest';
import { Mesh, Texture, type MeshBasicMaterial, type PlaneGeometry } from 'three';

import type { NodeFileLoader } from '../../core/node-files';
import type { SceneService } from '../../core/SceneService';
import { reactiveSchemaPropertyNames } from '../../fw/reactive-schema-properties';
import { NodeBase } from '../NodeBase';
import { AnimatedSprite3D } from './AnimatedSprite3D';

const spriteMesh = (sprite: AnimatedSprite3D): Mesh =>
  sprite.children.find(child => child instanceof Mesh) as Mesh;

describe('AnimatedSprite3D script assignments', () => {
  it('rebuilds the plane geometry when a script assigns width/height directly', () => {
    const sprite = new AnimatedSprite3D({ id: 'a1', name: 'Anim' });

    sprite.width = 5;
    sprite.height = 2;

    // The consequence, not the field: the mounted geometry was actually rebuilt at the new size.
    const parameters = (spriteMesh(sprite).geometry as PlaneGeometry).parameters;
    expect(parameters.width).toBe(5);
    expect(parameters.height).toBe(2);
  });

  it('refreshes the material tint when a script assigns color directly', () => {
    const sprite = new AnimatedSprite3D({ id: 'a2', name: 'Anim' });

    sprite.color = '#ff0000';

    // With no frame texture loaded, updateTexture paints the material with the tint color.
    const material = spriteMesh(sprite).material as MeshBasicMaterial;
    expect(material.color.getHexString()).toBe('ff0000');
  });

  it('installs reactive accessors for the plain fields; currentFrame keeps its class accessor', () => {
    const sprite = new AnimatedSprite3D({ id: 'a3', name: 'Anim' });
    const reactive = reactiveSchemaPropertyNames(sprite);
    for (const name of ['width', 'height', 'color', 'fps', 'playing', 'loop', 'freeOnFinish']) {
      expect(reactive.has(name), `${name} should be reactive`).toBe(true);
    }
    // Already an accessor pair on the class — the install must leave it alone.
    expect(reactive.has('currentFrame')).toBe(false);
  });
});

describe('AnimatedSprite3D in a running scene', () => {
  /** A scene whose pictures arrive when the test says so. */
  const running = () => {
    const waiting: (() => void)[] = [];
    const loader = {
      loadTexture: (name: string) =>
        new Promise<Texture>(resolve =>
          waiting.push(() => resolve(Object.assign(new Texture(), { name })))
        ),
    } as unknown as NodeFileLoader;
    const root = new NodeBase({ id: 'root' });
    root.scene = { getAssetLoader: () => loader } as unknown as SceneService;
    const settled = (): Promise<void> => new Promise(resolve => setTimeout(resolve));
    const picturesArrive = async (): Promise<void> => {
      await settled();
      waiting.splice(0).forEach(arrive => arrive());
      await settled();
    };
    return { root, picturesArrive };
  };
  const pictures = (stem: string, count: number) =>
    Array.from({ length: count }, (_, at) => ({ type: 'texture' as const, url: `${stem}${at}` }));
  const shown = (sprite: AnimatedSprite3D): string | undefined =>
    (spriteMesh(sprite).material as MeshBasicMaterial).map?.name;

  it('plays a one-shot from its first frame, however long the pictures take', async () => {
    const { root, picturesArrive } = running();
    const boom = new AnimatedSprite3D({ id: 'b', frames: pictures('boom', 3), loop: false });
    const finished = vi.fn();
    boom.connect('animation-finished', {}, finished);
    root.adoptChild(boom);
    boom.tick(1);
    expect(finished).not.toHaveBeenCalled();

    await picturesArrive();
    expect(shown(boom)).toBe('boom0');
    boom.tick(0.11);
    expect(shown(boom)).toBe('boom1');
    boom.tick(1);
    expect(finished).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['longer', 6],
    ['shorter', 2],
  ])('another list, a %s one: the last picture stands until it is there', async (_, count) => {
    const { root, picturesArrive } = running();
    const flag = new AnimatedSprite3D({ id: 'f', frames: pictures('old', 4) });
    root.adoptChild(flag);
    await picturesArrive();
    flag.tick(0.31);
    flag.frames = pictures('new', count);
    flag.tick(1);
    expect(shown(flag)).toBe('old3');
    await picturesArrive();
    expect(shown(flag)).toBe('new0');
    flag.tick(0.11);
    expect(shown(flag)).toBe('new1');

    // The same list again changes nothing: a script may assign it every frame.
    flag.frames = pictures('new', count);
    expect(shown(flag)).toBe('new1');

    // A frame picked meanwhile is one of the list asked for.
    flag.frames = pictures('last', count);
    flag.currentFrame = count - 1;
    expect(shown(flag)).toBe('new1');
    await picturesArrive();
    expect(shown(flag)).toBe(`last${count - 1}`);
  });

  it('the end of a one-shot is not the end of the one that replaces it', async () => {
    const { root, picturesArrive } = running();
    const boom = new AnimatedSprite3D({
      id: 'b',
      frames: pictures('puff', 2),
      loop: false,
      freeOnFinish: true,
    });
    const finished = vi.fn();
    boom.connect('animation-finished', {}, finished);
    root.adoptChild(boom);
    await picturesArrive();

    boom.frames = pictures('boom', 2);
    boom.tick(1);
    NodeBase.flushFreeQueue();
    expect([boom.isDisposed, boom.playing]).toEqual([false, true]);
    expect(finished).not.toHaveBeenCalled();

    await picturesArrive();
    expect(shown(boom)).toBe('boom0');
    boom.tick(0.11);
    expect(shown(boom)).toBe('boom1');
    boom.tick(0.1);
    expect(finished).toHaveBeenCalledTimes(1);
  });

  it('one that has ended plays another list from its first frame', async () => {
    const { root, picturesArrive } = running();
    const fx = new AnimatedSprite3D({ id: 'e', frames: pictures('puff', 2), loop: false });
    root.adoptChild(fx);
    await picturesArrive();
    fx.tick(1);
    expect(fx.playing).toBe(false);

    fx.frames = pictures('boom', 2);
    fx.playing = true;
    await picturesArrive();
    expect(shown(fx)).toBe('boom0');
    fx.tick(0.11);
    expect(shown(fx)).toBe('boom1');
  });
});
