import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { ColorRect2D, GeometryMesh, WorldEnvironment } from '@pix3/runtime';
import { SceneThumbnailGenerator } from './SceneThumbnailGenerator';

describe('SceneThumbnailGenerator — WorldEnvironment', () => {
  it('draws the 3D with its background and tone mapping, without fog, and leaves the renderer', () => {
    const drawn: unknown[] = [];
    const renderer = {
      autoClear: true,
      toneMapping: THREE.NoToneMapping as THREE.ToneMapping,
      toneMappingExposure: 1,
      shadowMap: { type: THREE.PCFShadowMap as THREE.ShadowMapType },
      setSize: () => {},
      setClearColor: () => {},
      clearDepth: () => {},
      render: ({ background, fog }: THREE.Scene) =>
        drawn.push({
          background: (background as THREE.Color | null)?.getHexString() ?? null,
          fog,
          tone: renderer.toneMapping,
          exposure: renderer.toneMappingExposure,
        }),
    };
    const generator = new SceneThumbnailGenerator();
    const internals = generator as unknown as {
      pipeline: unknown;
      renderGraph(graph: { rootNodes: unknown[] }): string;
    };
    internals.pipeline = { renderer, canvas: { toDataURL: () => 'data:' } };
    internals.renderGraph({
      rootNodes: [
        new WorldEnvironment({
          id: 'env',
          backgroundColor: '#93a0ad',
          fog: 'linear',
          toneMapping: 'neutral',
          exposure: 2,
        }),
        new GeometryMesh({ id: 'box' }),
        new ColorRect2D({ id: 'rect', width: 10, height: 10 }),
      ],
    });
    expect(drawn).toEqual([
      { background: '93a0ad', fog: null, tone: THREE.NeutralToneMapping, exposure: 2 },
      { background: null, fog: null, tone: THREE.NoToneMapping, exposure: 2 },
    ]);
    expect(renderer).toMatchObject({ toneMapping: THREE.NoToneMapping, toneMappingExposure: 1 });
  });
});
