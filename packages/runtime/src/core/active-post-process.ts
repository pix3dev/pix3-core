import type { PostProcess } from '../nodes/PostProcess';
import type { NodeBase } from '../nodes/NodeBase';

/**
 * The PostProcess node in effect, or null: of several active ones the last root's, a hidden one too.
 * The runner, the editor and the lint ask here, so they name the same one. By type and not by class:
 * a build without effects leaves the class out.
 */
export function findActivePostProcess(roots: readonly NodeBase[]): PostProcess | null {
  const stack: unknown[] = [...roots];
  while (stack.length > 0) {
    const node = stack.pop() as Partial<PostProcess>;
    if (node.type === 'PostProcess' && node.isActive?.()) return node as PostProcess;
    stack.push(...(node.children ?? []));
  }
  return null;
}
