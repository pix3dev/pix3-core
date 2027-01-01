import type { LightShadow } from 'three';
import {
  defineProperty,
  type PropertyDefinition,
  type PropertyUIHints,
} from '../../fw/property-schema';

/** The shadow settings the directional, spot and point lights share. */
export interface LightShadowProps {
  /** Shadow map resolution in pixels (width and height). Default: 2048 for a sun, else 512. */
  shadowMapSize?: number;
  /** Depth offset against stripes on lit surfaces. Default: 0. */
  shadowBias?: number;
  /** The same, as an offset along the surface normal. Default: 0. */
  shadowNormalBias?: number;
  /** Edge softness. Default: 1. */
  shadowRadius?: number;
  /** Darkness of the shadow, 0..1. Default: 1. */
  shadowIntensity?: number;
}

/** Key in the file, field of three's `LightShadow`, default (three's own), inspector hints. */
const SETTINGS = [
  [
    'shadowBias',
    'bias',
    0,
    {
      label: 'Bias',
      step: 0.0001,
      precision: 5,
      description: 'Depth offset: a small negative value removes stripes on lit surfaces',
    },
  ],
  [
    'shadowNormalBias',
    'normalBias',
    0,
    {
      label: 'Normal Bias',
      step: 0.01,
      precision: 3,
      description: 'Offset along the surface normal; too much detaches the shadow',
    },
  ],
  [
    'shadowRadius',
    'radius',
    1,
    { label: 'Softness', step: 0.1, precision: 2, min: 0, description: 'Blur of the shadow edge' },
  ],
  [
    'shadowIntensity',
    'intensity',
    1,
    { label: 'Darkness', step: 0.05, precision: 2, min: 0, max: 1, slider: true },
  ],
] as const;

/** Of a spot and a point light; a sun covers a whole scene and has its own. */
const DEFAULT_MAP_SIZE = 512;

/** A smaller map draws no usable shadow, and one of 0 breaks it. */
const MIN_MAP_SIZE = 64;

/** `shadowCameraFar` of a sun. */
export const DEFAULT_SHADOW_FAR = 500;

/** The value within the limits the inspector shows for it. */
const clamp = (value: number, { min = -Infinity, max = Infinity }: PropertyUIHints): number =>
  Math.min(max, Math.max(min, value));

type ShadowLightNode = { light: { shadow: LightShadow } };

/** Write the authored settings, and the default of each that is not authored. */
export function applyLightShadow(
  shadow: LightShadow,
  props: LightShadowProps,
  defaultMapSize = DEFAULT_MAP_SIZE
): void {
  const size = Math.max(MIN_MAP_SIZE, props.shadowMapSize ?? defaultMapSize);
  shadow.mapSize.set(size, size);
  for (const [name, field, fallback, ui] of SETTINGS) {
    shadow[field] = clamp(props[name] ?? fallback, ui);
  }
}

/** The settings among a node's `properties:`, for the loader. */
export function readLightShadow(properties: LightShadowProps): LightShadowProps {
  const read: LightShadowProps = {};
  for (const name of ['shadowMapSize', ...SETTINGS.map(([key]) => key)] as const) {
    if (typeof properties[name] === 'number') read[name] = properties[name];
  }
  return read;
}

/** Into the saved `properties:`, only what differs from the default (a sun always wrote its size). */
export function writeLightShadow(
  properties: Record<string, unknown>,
  shadow: LightShadow,
  alwaysMapSize = false
): void {
  const write = (name: string, value: number, fallback: number): void => {
    if (value === fallback) delete properties[name];
    else properties[name] = value;
  };
  write('shadowMapSize', shadow.mapSize.width, alwaysMapSize ? Number.NaN : DEFAULT_MAP_SIZE);
  for (const [name, field, fallback] of SETTINGS) write(name, shadow[field], fallback);
}

export function lightShadowSchema(): PropertyDefinition[] {
  const shadowOf = (node: unknown): LightShadow => (node as ShadowLightNode).light.shadow;
  return [
    defineProperty('shadowMapSize', 'number', {
      ui: {
        label: 'Shadow Map Res',
        group: 'Shadow',
        step: 256,
        precision: 0,
        min: MIN_MAP_SIZE,
        description: 'Shadow map resolution (pixels)',
      },
      getValue: node => shadowOf(node).mapSize.width,
      setValue: (node, value) =>
        resizeShadowMap(shadowOf(node), Math.max(MIN_MAP_SIZE, Number(value))),
    }),
    ...SETTINGS.map(([name, field, , ui]) =>
      defineProperty(name, 'number', {
        ui: { ...ui, group: 'Shadow' },
        getValue: node => shadowOf(node)[field],
        setValue: (node, value) => {
          shadowOf(node)[field] = clamp(Number(value), ui);
        },
      })
    ),
  ];
}

/** three.js reads `mapSize` only when it creates the map, so the old one has to go. */
function resizeShadowMap(shadow: LightShadow, size: number): void {
  if (shadow.mapSize.width === size && shadow.mapSize.height === size) return;
  shadow.mapSize.set(size, size);
  shadow.dispose();
  shadow.map = null;
  shadow.mapPass = null;
  shadow.needsUpdate = true; // a light whose shadow was frozen (`autoUpdate = false`) draws it again
}
