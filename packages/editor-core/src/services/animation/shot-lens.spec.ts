import {
  Camera3D,
  CameraBrainBehavior,
  createClipBindings,
  Node3D,
  normalizeKeyframeAnimationSet,
  VirtualCamera3D,
} from '@pix3/runtime';
import { describe, expect, it } from 'vitest';

import { ShotLens } from './shot-lens';

const vcam = (name: string, x: number, fov: number): VirtualCamera3D => {
  const node = new VirtualCamera3D({ id: name, name, fov, blendEasing: 'linear' });
  node.position.set(x, 0, 0);
  node.rotation.y = x / 10;
  return node;
};

describe('ShotLens', () => {
  const host = new Node3D({ id: 'scene', name: 'Scene' });
  const near = vcam('Near', 0, 40);
  const far = vcam('Far', 10, 60);
  const main = new Camera3D({ id: 'main', name: 'Main', near: 0.5, far: 77 });
  main.addComponent(new CameraBrainBehavior('brain', 'core:CameraBrain'));
  host.add(near, far, main);
  const { clips } = normalizeKeyframeAnimationSet({
    clips: [
      {
        name: 'talk',
        duration: 5,
        tracks: [
          {
            id: 'shots',
            kind: 'shot',
            keys: [
              { time: 1, camera: 'Near', blend: 0 },
              { time: 2, camera: 'Far', blend: 2 },
            ],
          },
        ],
      },
    ],
  });
  const binding = createClipBindings(host, clips[0]);
  const lens = new ShotLens();

  it('shows nothing before the first shot', () => {
    expect(lens.at(binding, 0.5, [host])).toBeNull();
  });

  it('stands where the camera of the shot is, with the projection of the game camera', () => {
    const camera = lens.at(binding, 1.5, [host]);
    expect(camera).toMatchObject({ fov: 40, near: 0.5, far: 77 });
    expect(camera?.position.x).toBe(0);
  });

  it('moves from one camera to the next, and leaves the scene as it is', () => {
    const camera = lens.at(binding, 3, [host]);
    expect(camera?.position.x).toBeCloseTo(5);
    expect(camera?.fov).toBeCloseTo(50);
    expect(camera?.rotation.y).toBeCloseTo(0.5);
    expect(lens.at(binding, 4.5, [host])?.position.x).toBeCloseTo(10);
    expect([near.position.x, far.position.x]).toEqual([0, 10]);
  });
});
