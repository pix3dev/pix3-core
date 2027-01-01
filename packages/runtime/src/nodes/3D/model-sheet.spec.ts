import {
  BoxGeometry,
  Color,
  Fog,
  Mesh,
  NeutralToneMapping,
  Scene,
  Texture,
  type Vector2,
  type WebGLRenderer,
} from 'three';
import { describe, expect, it } from 'vitest';

import { installCanvas2DStub } from '../../testing/canvas-2d-stub';
import {
  MODEL_VIEWS,
  parseModelViews,
  renderModelSheet,
  type ModelSheetOptions,
} from './model-sheet';

describe('parseModelViews', () => {
  it('reads named views, azimuth:elevation pairs and all', () => {
    expect(parseModelViews('iso,30:-15')).toEqual([
      { name: 'iso', ...MODEL_VIEWS.iso },
      { name: '30:-15', azimuth: 30, elevation: -15 },
    ]);
    expect(parseModelViews('all')).toHaveLength(Object.keys(MODEL_VIEWS).length);
  });

  it('names the views it knows when one is unknown', () => {
    expect(parseModelViews('iso,diagonal')).toEqual({
      error: expect.stringContaining('unknown view "diagonal"'),
    });
  });
});

const OPTIONS: ModelSheetOptions = {
  views: [{ name: 'front', azimuth: 0, elevation: 0 }],
  size: 64,
  lights: 'scene',
  background: '#808080',
};

const fakeGl = (render: (scene: Scene) => void): WebGLRenderer =>
  ({
    domElement: null,
    toneMapping: NeutralToneMapping,
    info: { reset: () => {}, render: { calls: 1, triangles: 12 } },
    getPixelRatio: () => 1,
    setPixelRatio: () => {},
    getSize: (size: Vector2) => size.set(1, 1),
    setSize: () => {},
    getRenderTarget: () => null,
    setRenderTarget: () => {},
    render,
  }) as unknown as WebGLRenderer;

describe('renderModelSheet', () => {
  it('draws on its own background without the fog of the scene, its tone mapping kept', () => {
    const world = new Scene();
    const background = (world.background = new Color('#93a0ad'));
    const fog = (world.fog = new Fog('#93a0ad'));
    const mesh = new Mesh(new BoxGeometry());
    world.add(mesh);
    const drawn: unknown[] = [];
    const gl = fakeGl(scene =>
      drawn.push([(scene.background as Color).getHexString(), scene.fog, gl.toneMapping])
    );
    const canvas = installCanvas2DStub();
    try {
      renderModelSheet(gl, world, [mesh], OPTIONS);
    } finally {
      canvas.uninstall();
    }
    expect(drawn).toEqual([['808080', null, NeutralToneMapping]]);
    expect(world.fog).toBe(fog);
    expect(world.background).toBe(background);
  });

  it('takes the light of the background for a light, and leaves it out under studio light', () => {
    const world = new Scene();
    const environment = (world.environment = new Texture());
    const mesh = new Mesh(new BoxGeometry());
    world.add(mesh);
    const lit: unknown[] = [];
    const canvas = installCanvas2DStub();
    try {
      const sheet = (lights: 'auto' | 'studio'): string =>
        renderModelSheet(
          fakeGl(() => lit.push(world.environment)),
          world,
          [mesh],
          { ...OPTIONS, lights }
        ).info.lights;
      expect(sheet('auto')).toBe('scene (0 + environment)');
      expect(sheet('studio')).toBe('studio');
      world.environmentIntensity = 0;
      expect(sheet('auto')).toBe('studio (the scene has none)');
    } finally {
      canvas.uninstall();
    }
    expect(lit).toEqual([environment, null, environment]);
    expect(world.environment).toBe(environment);
  });
});
