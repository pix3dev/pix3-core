import { type CommandMetadata } from '@/core/command';
import {
  CreateNodeBaseCommand,
  type CreateNodeCommandPayload,
} from '@/features/scene/CreateNodeBaseCommand';
import {
  CreateWorldEnvironmentOperation,
  type CreateWorldEnvironmentOperationParams,
} from '@/features/scene/CreateWorldEnvironmentOperation';

export class CreateWorldEnvironmentCommand extends CreateNodeBaseCommand<
  CreateWorldEnvironmentOperationParams,
  CreateNodeCommandPayload
> {
  readonly metadata: CommandMetadata = {
    id: 'scene.create-world-environment',
    title: 'Create World Environment',
    description: 'Create the background, fog and tone mapping of the 3D world',
    keywords: ['create', 'world', 'environment', 'background', 'fog', 'tone', 'exposure', 'shadow'],
  };

  constructor(params: CreateWorldEnvironmentOperationParams = {}) {
    super(
      params,
      operationParams => new CreateWorldEnvironmentOperation(operationParams),
      'An active scene is required to create a world environment'
    );
  }
}
