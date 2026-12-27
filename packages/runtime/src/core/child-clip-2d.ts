import { Plane, Vector3, type Material, type Object3D } from 'three';

/** An object under a clip that may have a clip of its own. */
interface ClippingNode extends Object3D {
  material?: Material | Material[];
  /** Whether its own clip is on `child` now: one that has not run yet, or is off, holds nothing. */
  clipsChild?(child: Object3D): boolean;
}

/**
 * Clips 2D subtrees to an axis-aligned rect: four world-space clipping planes put on every material
 * under the subtrees (the 2D batcher keys its runs on them, so batched quads clip too). Used by
 * `ScrollContainer2D` for its viewport and by `Group2D.clipChildren`. Re-run {@link apply} each
 * frame: it follows the owner's world position and scale, picks up nodes spawned since the last
 * call and releases the materials of nodes that left. Rotation is ignored (the rect stays
 * axis-aligned). An outer clip stops where a nested one is on ({@link ClippingNode}): the innermost
 * rect wins rather than the intersection.
 */
export class ChildClip2D {
  private readonly planes = [
    new Plane(new Vector3(1, 0, 0), 0),
    new Plane(new Vector3(-1, 0, 0), 0),
    new Plane(new Vector3(0, 1, 0), 0),
    new Plane(new Vector3(0, -1, 0), 0),
  ];
  private readonly applied = new Set<Material>();
  private readonly worldPos = new Vector3();
  private readonly worldScale = new Vector3();

  /** Clip `subtrees` to the `width`×`height` rect centred on `owner`. */
  apply(owner: Object3D, width: number, height: number, subtrees: Iterable<Object3D>): void {
    owner.getWorldPosition(this.worldPos);
    owner.getWorldScale(this.worldScale);
    const halfWidth = (width * Math.abs(this.worldScale.x)) / 2;
    const halfHeight = (height * Math.abs(this.worldScale.y)) / 2;
    this.planes[0].constant = -(this.worldPos.x - halfWidth);
    this.planes[1].constant = this.worldPos.x + halfWidth;
    this.planes[2].constant = -(this.worldPos.y - halfHeight);
    this.planes[3].constant = this.worldPos.y + halfHeight;

    const next = new Set<Material>();
    for (const subtree of subtrees) this.claim(subtree, next);
    for (const material of this.applied) {
      if (!next.has(material)) this.release(material);
    }
    this.applied.clear();
    for (const material of next) this.applied.add(material);
  }

  /** Whether anything is clipped by it now. */
  get active(): boolean {
    return this.applied.size > 0;
  }

  /** Remove the planes from every material this clipper set them on. */
  clear(): void {
    for (const material of this.applied) this.release(material);
    this.applied.clear();
  }

  private claim(object: ClippingNode, next: Set<Material>): void {
    const { material } = object;
    if (material) {
      for (const entry of Array.isArray(material) ? material : [material]) {
        if (entry.clippingPlanes !== this.planes) {
          entry.clippingPlanes = this.planes;
          entry.clipIntersection = false;
          entry.needsUpdate = true;
        }
        next.add(entry);
      }
    }
    for (const child of object.children) {
      if (!object.clipsChild?.(child)) this.claim(child, next);
    }
  }

  private release(material: Material): void {
    // Another clipper may have claimed it since (a node moved into a nested clip group).
    if (material.clippingPlanes === this.planes) {
      material.clippingPlanes = null;
      material.needsUpdate = true;
    }
  }
}
