import { describe, expect, it } from 'vitest';
import type { Mesh, Object3D, PlaneGeometry } from 'three';

import { Bar2D } from './Bar2D';
import { ColorRect2D } from '../ColorRect2D';
import { assign2DRenderOrder } from '../../../core/render-order-2d';

interface BarInternals {
  borderMesh: Mesh | null;
  backgroundMesh: Mesh;
  barMesh: Mesh<PlaneGeometry>;
}
const internalsOf = (bar: Bar2D): BarInternals => bar as unknown as BarInternals;

describe('Bar2D', () => {
  it('is empty while its range is', () => {
    const bar = new Bar2D({ id: 'bar', width: 200, minValue: 0, maxValue: 100, value: 50 });
    const { barMesh } = internalsOf(bar);

    bar.maxValue = 0; // 0/0

    expect(barMesh.geometry.parameters.width).toBe(0);
    expect(barMesh.position.x).toBe(-100);
    bar.maxValue = 10;
    bar.value = 5;
    expect(barMesh.geometry.parameters.width).toBe(100);
    expect(barMesh.position.x).toBe(-50);
  });

  it('draws its frame as thick as a script makes it', () => {
    const bar = new Bar2D({ id: 'bar', width: 120, height: 20, showBorder: true, borderWidth: 2 });
    const frame = (): PlaneGeometry => internalsOf(bar).borderMesh!.geometry as PlaneGeometry;
    expect(frame().parameters).toMatchObject({ width: 124, height: 24 });
    bar.borderWidth = 5;
    bar.tick(1 / 60);
    expect(frame().parameters).toMatchObject({ width: 130, height: 30 });
    const still = frame();
    bar.tick(1 / 60);
    expect(frame()).toBe(still);
  });

  it('draws a border behind its trough, also one switched on in a running scene', () => {
    const bar = new Bar2D({ id: 'bar', showBorder: true });
    const backdrop = new ColorRect2D({ id: 'backdrop' });
    /** The bar's parts from back to front, after the renumbering the runner makes every frame. */
    const drawn = (): (string | undefined)[] => {
      assign2DRenderOrder([backdrop, bar]);
      const { borderMesh, backgroundMesh, barMesh } = internalsOf(bar);
      const names = new Map<Object3D | null, string>([
        [borderMesh, 'border'],
        [backgroundMesh, 'trough'],
        [barMesh, 'fill'],
      ]);
      return [...bar.children]
        .sort((a, b) => a.renderOrder - b.renderOrder)
        .map(part => names.get(part));
    };
    expect(drawn()).toEqual(['border', 'trough', 'fill']);

    bar.showBorder = false;
    expect(drawn()).toEqual(['trough', 'fill']);

    bar.showBorder = true;
    expect(drawn()).toEqual(['border', 'trough', 'fill']);
    expect(drawn()).toEqual(['border', 'trough', 'fill']);
  });
});
