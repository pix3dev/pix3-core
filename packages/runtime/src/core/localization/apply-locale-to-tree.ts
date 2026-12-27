import type { Object3D } from 'three';
import { NodeBase } from '../../nodes/NodeBase';
import { UIControl2D } from '../../nodes/2D/UI/UIControl2D';

/**
 * Re-render every localized node under `roots` after a locale switch or table edit. Walks the tree
 * once, repaints each `UIControl2D` whose `labelKey` is set (covers authored keys and script
 * `setTextKey`), and has each node show the pictures that its localized keys
 * (`Sprite2D.textureKey`, `Button2D.stateTextureKeys`) now resolve to. Only what changed loads, and
 * a load that another switch overtook is dropped.
 */
export function applyLocaleToTree(roots: readonly NodeBase[]): void {
  const visit = (node: Object3D): void => {
    if (node instanceof UIControl2D && node.labelKey) {
      node.refreshLocalizedLabel();
    }
    if (node instanceof NodeBase) {
      node.refreshFiles();
    }
    node.children.forEach(visit);
  };
  roots.forEach(visit);
}
