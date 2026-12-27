import { Vector3 } from 'three';

import { Script } from '../core/ScriptComponent';
import type { NodeBase } from '../nodes/NodeBase';

/**
 * An effect that moves its node's scale for a moment, then puts the resting one back (a pop, a
 * punch). One plays on a node at a time: the next to start takes over.
 */
export abstract class ScaleEffect extends Script {
  protected active = false;
  /** The scale the node has again when the effect ends. */
  protected readonly baseScale = new Vector3(1, 1, 1);

  override onDetach(): void {
    if (this.node && this.active) {
      this.node.scale.copy(this.baseScale);
    }
    this.active = false;
    super.onDetach();
  }

  /**
   * Start moving the node's scale. Answers the scale it rests at; an effect still playing on the
   * node ends here.
   */
  protected takeScale(node: NodeBase): Vector3 {
    const rest = this.restingScaleOf(node);
    for (const component of node.components) {
      if (component instanceof ScaleEffect) component.active = false;
    }
    this.active = true;
    return rest;
  }

  /**
   * The node's own scale, or the one an effect still playing there will put back: the scale it has
   * meanwhile is on the move, and taken for the rest it would stay for good.
   */
  protected restingScaleOf(node: NodeBase): Vector3 {
    if (this.active) return this.baseScale;
    for (const component of node.components) {
      if (component instanceof ScaleEffect && component.active) return component.baseScale;
    }
    return node.scale;
  }
}
