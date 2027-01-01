import { describe, expect, it } from 'vitest';
import type { OperationContext } from '@/core/Operation';
import { createInitialAppState } from '@/state/AppState';
import { SceneManager, WorldEnvironment, type NodeBase } from '@pix3/runtime';
import { CreateWorldEnvironmentOperation } from './CreateWorldEnvironmentOperation';

describe('CreateWorldEnvironmentOperation', () => {
  it('creates a node that changes nothing yet, and undoes it', async () => {
    const state = createInitialAppState();
    state.scenes.activeSceneId = 'scene-1';
    state.scenes.descriptors['scene-1'] = {
      id: 'scene-1',
      filePath: 'res://scene.pix3scene',
      name: 'Scene',
      version: '1.0.0',
      isDirty: false,
      lastSavedAt: null,
      lastModifiedTime: null,
    };
    const rootNodes: NodeBase[] = [];
    const graph = { version: '1.0.0', metadata: {}, rootNodes, nodeMap: new Map() };
    const context = {
      state,
      snapshot: { selection: { primaryNodeId: null } },
      container: {
        getOrCreateToken: <T>(token: T): T => token,
        getService: (token: unknown) => {
          if (token === SceneManager) return { getSceneGraph: () => graph };
          throw new Error(`Unexpected token: ${String(token)}`);
        },
      },
      requestedAt: Date.now(),
    } as unknown as OperationContext;

    const result = await new CreateWorldEnvironmentOperation().perform(context);
    expect(result.didMutate).toBe(true);
    const node = rootNodes[0] as WorldEnvironment;
    expect(node).toBeInstanceOf(WorldEnvironment);
    const properties = {};
    node.writeConfig(properties);
    expect(properties).toEqual({});
    await result.commit?.undo();
    expect(rootNodes).toEqual([]);
    await result.commit?.redo();
    expect(rootNodes).toEqual([node]);
  });
});
