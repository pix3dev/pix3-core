import { Color, DirectionalLight, Vector3, Quaternion } from 'three';
import { Node3D, type Node3DProps } from '../Node3D';
import type { PropertySchema } from '../../fw/property-schema';
import { defineProperty, mergeSchemas } from '../../fw/property-schema';
import { installReactiveSchemaProperties } from '../../fw/reactive-schema-properties';
import {
  DEFAULT_SHADOW_FAR,
  applyLightShadow,
  lightShadowSchema,
  type LightShadowProps,
} from './light-shadow';

const TARGET_DISTANCE = 5;
const SHADOW_NEAR = 0.1;
/** Beyond the near plane, or the shadow is broken. */
const MIN_SHADOW_FAR = SHADOW_NEAR * 2;

export interface DirectionalLightNodeProps extends Omit<Node3DProps, 'type'>, LightShadowProps {
  color?: string;
  intensity?: number;
  castShadow?: boolean;
  /** Half-size of the orthographic shadow camera frustum (left/right/top/bottom = ±shadowCameraSize). Default: 20. */
  shadowCameraSize?: number;
  /** Far plane of the shadow camera, from the light. Default: 500. */
  shadowCameraFar?: number;
}

export class DirectionalLightNode extends Node3D {
  readonly light: DirectionalLight;

  constructor(props: DirectionalLightNodeProps) {
    super(props, 'DirectionalLight');
    const color = new Color(props.color ?? '#ffffff');
    const intensity = typeof props.intensity === 'number' ? props.intensity : 1;
    this.light = new DirectionalLight(color, intensity);
    this.light.castShadow = props.castShadow ?? true;
    this.light.position.set(0, 0, 0);

    const shadowSize = typeof props.shadowCameraSize === 'number' ? props.shadowCameraSize : 20;
    this.light.shadow.camera.left = -shadowSize;
    this.light.shadow.camera.right = shadowSize;
    this.light.shadow.camera.top = shadowSize;
    this.light.shadow.camera.bottom = -shadowSize;
    this.light.shadow.camera.near = SHADOW_NEAR;
    this.light.shadow.camera.far = Math.max(
      MIN_SHADOW_FAR,
      props.shadowCameraFar ?? DEFAULT_SHADOW_FAR
    );
    this.light.shadow.camera.updateProjectionMatrix();

    applyLightShadow(this.light.shadow, props, 2048);

    this.add(this.light);
    this.add(this.light.target);

    // Initialize target in local space (-Z direction) without calling lookAt(),
    // which would normalize the Euler angles set by super(props) and corrupt saved rotations.
    this.light.target.position.set(0, 0, -TARGET_DISTANCE);
    this.light.target.updateMatrixWorld(true);

    // The group carries three.js's own flag, which nothing reads: it starts as the light's, and
    // (last) a script's write to it goes on to the light, as the Inspector's does.
    this.castShadow = this.light.castShadow;
    installReactiveSchemaProperties(this, DirectionalLightNode.getPropertySchema);
  }

  getTargetPosition(): Vector3 {
    this.light.target.updateMatrixWorld(true);
    return this.light.target.getWorldPosition(new Vector3());
  }

  setTargetPosition(targetPos: Vector3): void {
    const worldPosition = this.getWorldPosition(new Vector3());
    const rawDirection = targetPos.clone().sub(worldPosition);
    const direction =
      rawDirection.lengthSq() > 1e-8
        ? rawDirection.normalize()
        : new Vector3(0, 0, 1).applyQuaternion(this.getWorldQuaternion(new Quaternion()));
    const constrainedTarget = worldPosition.add(direction.multiplyScalar(TARGET_DISTANCE));

    this.lookAt(constrainedTarget);

    const localTarget = constrainedTarget.clone();
    this.worldToLocal(localTarget);
    this.light.target.position.copy(localTarget);
    this.light.target.updateMatrixWorld(true);
  }

  static override getPropertySchema(): PropertySchema {
    const base = super.getPropertySchema();
    const props: PropertySchema = {
      nodeType: 'DirectionalLight',
      properties: [
        defineProperty('color', 'color', {
          ui: { label: 'Color', group: 'Light' },
          getValue: (n: unknown) => '#' + (n as DirectionalLightNode).light.color.getHexString(),
          setValue: (n: unknown, v: unknown) => {
            (n as DirectionalLightNode).light.color.set(String(v));
          },
        }),
        defineProperty('intensity', 'number', {
          ui: { label: 'Intensity', group: 'Light', step: 0.1, precision: 2 },
          getValue: (n: unknown) => (n as DirectionalLightNode).light.intensity,
          setValue: (n: unknown, v: unknown) => {
            (n as DirectionalLightNode).light.intensity = Number(v);
          },
        }),
        defineProperty('castShadow', 'boolean', {
          ui: { label: 'Cast Shadow', group: 'Light' },
          getValue: (n: unknown) => (n as DirectionalLightNode).light.castShadow,
          setValue: (n: unknown, v: unknown) => {
            const node = n as DirectionalLightNode;
            node.castShadow = Boolean(v);
            node.light.castShadow = node.castShadow;
          },
        }),
        defineProperty('shadowCameraSize', 'number', {
          ui: {
            label: 'Shadow Area',
            group: 'Shadow',
            step: 1,
            precision: 0,
            description: 'Half-size of the shadow frustum (±units from center)',
          },
          getValue: (n: unknown) => (n as DirectionalLightNode).light.shadow.camera.right,
          setValue: (n: unknown, v: unknown) => {
            const node = n as DirectionalLightNode;
            const size = Math.max(0.1, Number(v));
            node.light.shadow.camera.left = -size;
            node.light.shadow.camera.right = size;
            node.light.shadow.camera.top = size;
            node.light.shadow.camera.bottom = -size;
            node.light.shadow.camera.updateProjectionMatrix();
          },
        }),
        defineProperty('shadowCameraFar', 'number', {
          ui: {
            label: 'Shadow Distance',
            group: 'Shadow',
            step: 1,
            precision: 1,
            min: MIN_SHADOW_FAR,
            description: 'How far from the light shadows reach',
          },
          getValue: (n: unknown) => (n as DirectionalLightNode).light.shadow.camera.far,
          setValue: (n: unknown, v: unknown) => {
            const { camera } = (n as DirectionalLightNode).light.shadow;
            camera.far = Math.max(MIN_SHADOW_FAR, Number(v));
            camera.updateProjectionMatrix();
          },
        }),
        ...lightShadowSchema(),
      ],
      groups: {
        Light: { label: 'Light', expanded: true },
        Shadow: { label: 'Shadow', expanded: false },
      },
    };

    return mergeSchemas(base, props);
  }
}
