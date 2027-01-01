import { CreateNodeOperationBase } from '@/core/CreateNodeOperationBase';
import { WorldEnvironment, type SceneGraph } from '@pix3/runtime';

export interface CreateWorldEnvironmentOperationParams {
  nodeName?: string;
}

export class CreateWorldEnvironmentOperation extends CreateNodeOperationBase<CreateWorldEnvironmentOperationParams> {
  protected getMetadataId(): string {
    return 'scene.create-world-environment';
  }

  protected getMetadataTitle(): string {
    return 'Create World Environment';
  }

  protected getMetadataDescription(): string {
    return 'Create the background, fog and tone mapping of the 3D world';
  }

  protected getMetadataTags(): string[] {
    return ['scene', 'world', 'environment', 'background', 'fog', 'tone', 'shadow', 'node'];
  }

  protected getNodeTypeName(): string {
    return 'WorldEnvironment';
  }

  protected createNode(params: CreateWorldEnvironmentOperationParams, nodeId: string) {
    const node = new WorldEnvironment({
      id: nodeId,
      name: params.nodeName || 'WorldEnvironment',
    });
    return node as SceneGraph['rootNodes'][0];
  }
}
