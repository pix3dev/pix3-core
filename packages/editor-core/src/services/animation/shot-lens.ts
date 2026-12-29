/**
 * What a shot of a clip is seen through while the scene does not run: no `core:CameraBrain` solves
 * the virtual cameras then, so the preview works out the pose of the shot itself.
 */

import {
  applyEasing,
  Camera3D,
  CameraBrainBehavior,
  shotAt,
  VirtualCamera3D,
  type ClipBinding,
  type NodeBase,
} from '@pix3/runtime';
import { Quaternion, Vector3 } from 'three';

/** The camera the scene is seen through in the game: the one with a camera brain. */
export function findBrainCamera(roots: readonly NodeBase[]): Camera3D | null {
  for (const node of roots) {
    if (node instanceof Camera3D && node.getComponent(CameraBrainBehavior)) return node;
    const below = findBrainCamera(node.children.filter((c): c is NodeBase => 'nodeId' in c));
    if (below) return below;
  }
  return null;
}

/** A camera of no scene, put where the shot is. */
export class ShotLens {
  private camera: Camera3D | null = null;
  private readonly from = { position: new Vector3(), quaternion: new Quaternion() };
  private readonly to = new Quaternion();

  /** The camera as it sees the clip at `time`; null when no shot is on. */
  at(binding: ClipBinding, time: number, roots: readonly NodeBase[]): Camera3D | null {
    const shot = shotAt(binding, time);
    if (!shot || !(shot.camera instanceof VirtualCamera3D)) return null;
    const { camera: target, before, blend, since } = shot;
    const brain = findBrainCamera(roots);
    const lens = (this.camera ??= new Camera3D({ id: 'shot-lens', name: 'Shot' }));
    if (brain) {
      lens.projection = brain.projection;
      lens.near = brain.near;
      lens.far = brain.far;
    }
    target.readRestingPose(lens.position, lens.quaternion);
    lens.fov = target.fov;
    lens.orthographicSize = target.orthographicSize;

    const share = blend > 0 ? (time - since) / blend : 1;
    if (share < 1 && before instanceof VirtualCamera3D) {
      const eased = applyEasing(target.blendEasing, share);
      const { position, quaternion } = this.from;
      before.readRestingPose(position, quaternion);
      lens.position.lerpVectors(position, lens.position, eased);
      // Not into itself: slerpQuaternions writes the first rotation over the result at once.
      lens.quaternion.slerpQuaternions(quaternion, this.to.copy(lens.quaternion), eased);
      lens.fov = before.fov + (target.fov - before.fov) * eased;
      lens.orthographicSize =
        before.orthographicSize + (target.orthographicSize - before.orthographicSize) * eased;
    }
    lens.updateWorldMatrix(true, true);
    return lens;
  }
}
