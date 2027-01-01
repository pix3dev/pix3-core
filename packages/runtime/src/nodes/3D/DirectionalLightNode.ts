import { Color, DirectionalLight, Matrix4, Vector3, Quaternion, type Object3D } from 'three';
import { Node3D, type Node3DProps } from '../Node3D';
import { NodeBase } from '../NodeBase';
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
  /** Node the shadow box stays around during play. Default: '' = the box stays at the light. */
  shadowFollowTargetId?: string;
}

export class DirectionalLightNode extends Node3D {
  readonly light: DirectionalLight;
  /** Id of the node the shadow box stays around during play; '' = none. */
  shadowFollowTargetId: string;
  private shadowTarget: Object3D | null = null;
  /** Where the light looks, in its own space, while the box is away from it. */
  private aim: Vector3 | null = null;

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
    this.shadowFollowTargetId = props.shadowFollowTargetId ?? '';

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

  /** Keep the shadow box around `object` (`null`: back to {@link shadowFollowTargetId}). */
  setShadowFollowTarget(object: Object3D | null): void {
    this.shadowTarget = object;
  }

  /**
   * @internal The runner calls it once a frame, after the scripts. Moves the three.js light inside,
   * not the node: a sun lights by its direction alone. In whole texels of the map, along the axes
   * three.js draws it by, or every edge would crawl as the target moves.
   */
  followShadowTarget(): void {
    const { light } = this;
    const { camera, mapSize } = light.shadow;
    const own = this.shadowTarget;
    if (own instanceof NodeBase && own.isDisposed) this.shadowTarget = null;
    const id = this.shadowFollowTargetId;
    const target = this.shadowTarget ?? (id ? (this.scene?.findNode(id) ?? null) : null);
    if (!target) {
      if (!this.aim) return;
      light.position.set(0, 0, 0);
      light.target.position.copy(this.aim);
      camera.up.set(0, 1, 0);
      this.aim = null;
      return;
    }
    this.aim ??= light.target.position.clone();
    this.updateWorldMatrix(true, false);
    const center = target.getWorldPosition(new Vector3());
    const ahead = this.localToWorld(this.aim.clone())
      .sub(new Vector3().setFromMatrixPosition(this.matrixWorld))
      .normalize();
    // Straight down three.js has no side to turn the map by, and a rounding error would choose it.
    if (Math.abs(ahead.y) > 0.999) camera.up.set(0, 0, 1);
    else camera.up.set(0, 1, 0);
    const [right, up] = [new Vector3(), new Vector3()];
    new Matrix4().lookAt(new Vector3(), ahead, camera.up).extractBasis(right, up, new Vector3());
    const texel = (camera.right - camera.left) / mapSize.width;
    for (const axis of [right, up]) {
      const along = center.dot(axis);
      center.addScaledVector(axis, Math.round(along / texel) * texel - along);
    }
    // The target in the middle of the depth range.
    const position = center.clone().addScaledVector(ahead, -(camera.near + camera.far) / 2);
    light.position.copy(this.worldToLocal(position.clone()));
    light.target.position.copy(this.worldToLocal(position.addScaledVector(ahead, TARGET_DISTANCE)));
    light.updateMatrixWorld(true);
    light.target.updateMatrixWorld(true);
  }

  getTargetPosition(): Vector3 {
    if (this.aim) {
      this.updateWorldMatrix(true, false);
      return this.localToWorld(this.aim.clone());
    }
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
    (this.aim ?? this.light.target.position).copy(localTarget);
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
        defineProperty('shadowFollowTargetId', 'node', {
          ui: {
            label: 'Shadow Follows',
            description: 'Node the shadow box stays around during play (empty = the light)',
            group: 'Shadow',
          },
          getValue: node => (node as DirectionalLightNode).shadowFollowTargetId,
          setValue: (node, value) => {
            (node as DirectionalLightNode).shadowFollowTargetId =
              typeof value === 'string' ? value : '';
          },
        }),
      ],
      groups: {
        Light: { label: 'Light', expanded: true },
        Shadow: { label: 'Shadow', expanded: false },
      },
    };

    return mergeSchemas(base, props);
  }
}
