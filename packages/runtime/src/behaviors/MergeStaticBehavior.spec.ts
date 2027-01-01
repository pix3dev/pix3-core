import { describe, expect, it } from 'vitest';
import { BAKE_DEFAULTS } from '../nodes/3D/static-merge';
import { MergeStaticBehavior, mergeStaticOptionsOf } from './MergeStaticBehavior';

const properties = MergeStaticBehavior.getPropertySchema().properties;
const light = properties.filter(({ ui }) => ui?.group === 'Light');

describe('core:MergeStatic', () => {
  it('shows the light settings by their defaults and writes none of them into the config', () => {
    const component = new MergeStaticBehavior('m', 'core:MergeStatic');
    const shown = Object.fromEntries(light.map(p => [p.name, p.getValue(component)]));
    expect(shown).toEqual({ ...BAKE_DEFAULTS, aoDistance: -1 });
    for (const name of Object.keys(shown)) {
      expect(component.config).not.toHaveProperty(name);
      expect(mergeStaticOptionsOf(component.config).bake).not.toHaveProperty(name);
    }
  });

  it('hands every changed one to the bake', () => {
    const component = new MergeStaticBehavior('m', 'core:MergeStatic');
    const changed: Record<string, unknown> = {
      sunColor: '#ffffff',
      sunIntensity: 2,
      sunSize: 6,
      skyColor: '#00ff00',
      groundColor: '#0000ff',
      ambient: 0.3,
      aoDistance: 0.5,
      aoStrength: 0.4,
      aoBackFaces: false,
      aoFalloff: true,
      flatFaces: true,
    };
    expect(light.map(({ name }) => name).sort()).toEqual(Object.keys(changed).sort());
    for (const property of light) property.setValue(component, changed[property.name]);
    expect(mergeStaticOptionsOf(component.config).bake).toMatchObject(changed);
  });

  it('reads a wrong value from a file as the default, -1 as the automatic distance', () => {
    const { bake } = mergeStaticOptionsOf({ ambient: 'much', sunColor: 7, aoDistance: -1 });
    expect(bake).toMatchObject({
      ambient: BAKE_DEFAULTS.ambient,
      sunColor: BAKE_DEFAULTS.sunColor,
    });
    expect(bake).not.toHaveProperty('aoDistance');
  });
});
