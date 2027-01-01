import { parse } from 'yaml';
import { Euler, MathUtils, Vector2, Vector3 } from 'three';

import { NodeBase, type NodeBaseProps } from '../nodes/NodeBase';
import { Node3D } from '../nodes/Node3D';
import { MeshInstance } from '../nodes/3D/MeshInstance';
import { Sprite2D } from '../nodes/2D/Sprite2D';
import { AnimatedSprite2D } from '../nodes/2D/AnimatedSprite2D';
import { SpineSkeleton2D } from '../nodes/2D/SpineSkeleton2D';
import { ColorRect2D } from '../nodes/2D/ColorRect2D';
import { TiledSprite2D } from '../nodes/2D/TiledSprite2D';
import type { TiledSpriteAxisStretch, TiledSpritePatchMode } from './tiled-sprite-geometry';
import { Group2D } from '../nodes/2D/Group2D';
import { Camera2D, CAMERA2D_DEFAULTS } from '../nodes/2D/Camera2D';
import { CanvasLayer2D } from '../nodes/2D/CanvasLayer2D';
import { DirectionalLightNode } from '../nodes/3D/DirectionalLightNode';
import { PointLightNode } from '../nodes/3D/PointLightNode';
import { SpotLightNode } from '../nodes/3D/SpotLightNode';
import { readLightShadow, type LightShadowProps } from '../nodes/3D/light-shadow';
import { AmbientLightNode } from '../nodes/3D/AmbientLightNode';
import { resolveSceneNodeType } from './node-type-registry';
import { HemisphereLightNode } from '../nodes/3D/HemisphereLightNode';
import { Sprite3D } from '../nodes/3D/Sprite3D';
import { AnimatedSprite3D } from '../nodes/3D/AnimatedSprite3D';
import { Particles3D } from '../nodes/3D/Particles3D';
import { Joystick2D } from '../nodes/2D/UI/Joystick2D';
import { Button2D, type Button2DSpriteState } from '../nodes/2D/UI/Button2D';
import { Slider2D } from '../nodes/2D/UI/Slider2D';
import { Bar2D } from '../nodes/2D/UI/Bar2D';
import { Checkbox2D } from '../nodes/2D/UI/Checkbox2D';
import type { SliceBorder2D } from './nine-slice-skin';
import { InventorySlot2D } from '../nodes/2D/UI/InventorySlot2D';
import { Label2D } from '../nodes/2D/UI/Label2D';
import { ScrollContainer2D } from '../nodes/2D/UI/ScrollContainer2D';
import { AudioPlayer } from '../nodes/AudioPlayer';
import type { SceneGraph } from './SceneManager';

import {
  GeometryMesh,
  type GeometryModifier,
  type GeometryMeshEffectsConfig,
  type GeometryMeshEffectEntry,
} from '../nodes/3D/GeometryMesh';
import { InstancedMesh3D } from '../nodes/3D/InstancedMesh3D';

import { Camera3D } from '../nodes/3D/Camera3D';
import { VirtualCamera3D, VIRTUAL_CAMERA_DEFAULTS } from '../nodes/3D/VirtualCamera3D';
import { PostProcess } from '../nodes/PostProcess';
import { WorldEnvironment } from '../nodes/WorldEnvironment';
import { isKeyframeEasing } from '../animation/easing';

import {
  NODE2D_MARGIN_SIDES,
  Node2D,
  type Node2DFlowConfig,
  type Node2DLayoutConfig,
} from '../nodes/Node2D';
import { AssetLoader } from './AssetLoader';
import { ResourceManager } from './ResourceManager';
import { ScriptRegistry } from './ScriptRegistry';
import {
  attachComponentDefinitions,
  collectComponentDefinitions,
  resolvePendingComponents,
  type ComponentDefinition,
} from './component-hydration';
import { coerceTextureResource, type TextureResourceRef } from './TextureResource';
import { getNodePropertySchema } from '../fw/property-schema-utils';
import type { PropertyDefinition } from '../fw/property-schema';
import { isShaderEffectHost } from '../shader-effects/ShaderEffectStack';

const ZERO_VECTOR3 = new Vector3(0, 0, 0);
const UNIT_VECTOR3 = new Vector3(1, 1, 1);
const ZERO_VECTOR2 = new Vector2(0, 0);
const UNIT_VECTOR2 = new Vector2(1, 1);

export class SceneValidationError extends Error {
  readonly details: string[];

  constructor(message: string, details: string[]) {
    super(message);
    this.name = 'SceneValidationError';
    this.details = details;
  }
}

export type { ComponentDefinition };

export interface SceneNodeDefinition {
  id: string;
  type?: string;
  name?: string;
  instance?: string;
  instancePath?: string;
  groups?: string[];
  properties?: Record<string, unknown>;
  metadata?: Record<string, unknown>;
  children?: SceneNodeDefinition[];
  components?: ComponentDefinition[];
  overrides?: InstanceOverrides;
}

export interface InstanceOverrideEntry {
  properties?: Record<string, unknown>;
}

export interface InstanceOverrides {
  byLocalId: Record<string, InstanceOverrideEntry>;
}

export interface SceneDocument {
  version: string;
  description?: string;
  metadata?: Record<string, unknown>;
  root: SceneNodeDefinition[];
}

export interface GeometryMeshProperties {
  geometry?: string;
  size?: [number, number, number];
  shape?: Record<string, unknown>;
  modifiers?: Record<string, unknown>[];
  vertexColors?: Record<string, unknown>;
  shading?: 'smooth' | 'flat';
  castShadow?: boolean;
  receiveShadow?: boolean;
  material?: {
    color?: string;
    roughness?: number;
    metalness?: number;
    opacity?: number;
    blending?: string;
    type?: string;
    aoMap?: string;
    aoMapIntensity?: number;
    map?: string;
    effects?: unknown[];
  };
}

export interface Camera3DProperties {
  projection?: 'perspective' | 'orthographic';
  fov?: number;
  near?: number;
  far?: number;
  orthographicSize?: number;
}

export interface InstancedMesh3DProperties {
  maxInstances?: number;
  castShadow?: boolean;
  receiveShadow?: boolean;
  enablePerInstanceColor?: boolean;
  frustumCulled?: boolean;
  /** Same vocabulary as `GeometryMesh`'s, minus the maps — see `InstancedMaterialConfig`. */
  material?: {
    type?: string;
    color?: string;
    roughness?: number;
    metalness?: number;
  };
}

export interface DirectionalLightNodeProperties extends LightShadowProps {
  color?: string;
  intensity?: number;
  castShadow?: boolean;
  shadowCameraSize?: number;
  shadowCameraFar?: number;
  shadowFollowTargetId?: string;
}

export interface PointLightNodeProperties extends LightShadowProps {
  color?: string;
  intensity?: number;
  distance?: number;
  decay?: number;
  castShadow?: boolean;
}

export interface SpotLightNodeProperties extends LightShadowProps {
  color?: string;
  intensity?: number;
  distance?: number;
  angle?: number;
  penumbra?: number;
  decay?: number;
  castShadow?: boolean;
}

export interface AmbientLightNodeProperties {
  color?: string;
  intensity?: number;
}

export interface HemisphereLightNodeProperties {
  skyColor?: string;
  groundColor?: string;
  intensity?: number;
}

export interface Sprite3DProperties {
  texture?: TextureResourceRef | null;
  texturePath?: string | null;
  width?: number;
  height?: number;
  color?: string;
  billboard?: boolean;
  billboardRoll?: number;
  opacity?: number;
}

export interface Particles3DProperties {
  texture?: TextureResourceRef | null;
  texturePath?: string | null;
  emitterShape?: 'point' | 'sphere' | 'box';
  emitterRadius?: number;
  emitterBoxSize?: [number, number, number] | { x: number; y: number; z: number };
  particleShape?: 'plane' | 'sphere' | 'cube';
  emissionRate?: number;
  maxParticles?: number;
  lifetime?: number;
  speed?: number;
  speedSpread?: number;
  gravity?: [number, number, number] | { x: number; y: number; z: number };
  particleSize?: number;
  sizeRandomness?: number;
  startColor?: string;
  endColor?: string;
  startAlpha?: number;
  endAlpha?: number;
  billboard?: boolean;
  disableRotation?: boolean;
  blending?: string;
  playing?: boolean;
  loop?: boolean;
  prewarm?: boolean;
  preview?: boolean;
  simulationSpace?: 'local' | 'world';
  trailEnabled?: boolean;
  trailLifetime?: number;
  trailWidth?: number;
  trailSegments?: number;
  trailFade?: number;
  subEmitterId?: string;
  subEmitterBurstCount?: number;
  subEmitterInheritVelocity?: number;
}

export interface Node2DProperties {
  position?: Vector2 | [number, number];
  scale?: Vector2 | [number, number];
  rotation?: number;
  opacity?: number;
}

export interface Group2DProperties extends Node2DProperties {
  width?: number;
  height?: number;
}

export interface ScrollContainer2DProperties extends Group2DProperties {
  scrollY?: number;
  dragScrollEnabled?: boolean;
  wheelScrollEnabled?: boolean;
  inertiaEnabled?: boolean;
  showScrollbar?: boolean;
  wheelSensitivity?: number;
  dragThreshold?: number;
  inertiaDamping?: number;
  scrollbarWidth?: number;
  scrollbarMinHeight?: number;
  scrollbarInset?: number;
  scrollbarColor?: string;
  scrollbarTrackColor?: string;
  scrollbarThumbTexture?: TextureResourceRef | string | null;
  scrollbarTrackTexture?: TextureResourceRef | string | null;
}

export interface ParseSceneOptions {
  filePath?: string;
  instanceStack?: string[];
  /**
   * Prefabs already parsed during this load, by path. One scene load fetches and parses each
   * prefab once, however many instances it has; nested prefab parses share the same map. Not
   * kept between loads, so an edited prefab is picked up by the next load.
   */
  prefabCache?: Map<string, Promise<SceneGraph>>;
}

interface PrefabMarkerMetadata {
  localId: string;
  effectiveLocalId: string;
  instanceRootId: string;
  sourcePath: string;
  basePropertiesByLocalId?: Record<string, Record<string, unknown>>;
  /** On an instance root: the groups only its prefab gives it. A save leaves them out. */
  inheritedGroups?: string[];
}

export class SceneLoader {
  private readonly assetLoader: AssetLoader;
  private readonly scriptRegistry: ScriptRegistry;
  private readonly resourceManager: ResourceManager;

  constructor(
    assetLoader: AssetLoader,
    scriptRegistry: ScriptRegistry,
    resourceManager: ResourceManager
  ) {
    this.assetLoader = assetLoader;
    this.scriptRegistry = scriptRegistry;
    this.resourceManager = resourceManager;
  }

  async parseScene(sceneText: string, options: ParseSceneOptions = {}): Promise<SceneGraph> {
    let document: SceneDocument;

    try {
      document = parse(sceneText) as SceneDocument;
    } catch (error) {
      throw new SceneValidationError(
        `Failed to parse scene YAML${options.filePath ? ` (${options.filePath})` : ''}.`,
        [(error as Error).message]
      );
    }

    // Handle null document (empty or invalid YAML)
    if (!document) {
      console.error('[SceneLoader.parseScene] YAML parser returned null', {
        contentLength: sceneText.length,
        contentPreview: sceneText.substring(0, 100),
        filePath: options.filePath,
      });
      throw new SceneValidationError(
        `Scene document is empty or invalid${options.filePath ? ` (${options.filePath})` : ''}.`,
        ['The YAML parser returned null or undefined']
      );
    }

    const nodeIndex = new Map<string, NodeBase>();
    const rootNodes: NodeBase[] = [];
    const instanceStack = [...(options.instanceStack ?? [])];
    const prefabCache = options.prefabCache ?? new Map<string, Promise<SceneGraph>>();

    for (const definition of document.root ?? []) {
      const rootNode = await this.instantiateNode(
        definition,
        null,
        nodeIndex,
        options.filePath ?? 'unknown',
        instanceStack,
        prefabCache
      );
      rootNodes.push(rootNode);
    }

    return {
      version: document.version,
      description: document.description,
      metadata: document.metadata ?? {},
      rootNodes,
      nodeMap: nodeIndex,
    };
  }

  private async instantiateNode(
    definition: SceneNodeDefinition,
    parent: NodeBase | null,
    index: Map<string, NodeBase>,
    sceneIdentifier: string,
    instanceStack: string[],
    prefabCache: Map<string, Promise<SceneGraph>>
  ): Promise<NodeBase> {
    if (definition.instance) {
      return await this.instantiateInstanceNode(
        definition,
        parent,
        index,
        sceneIdentifier,
        instanceStack,
        prefabCache
      );
    }

    if (index.has(definition.id)) {
      throw new SceneValidationError(`Duplicate node id "${definition.id}" detected.`, [
        sceneIdentifier,
      ]);
    }

    const node = this.createNodeFromDefinition(definition);
    await this.loadNodeFiles(node, instanceStack);
    this.addGroupsFromDefinition(node, definition);
    index.set(node.nodeId, node);

    // Load components (unresolved types are parked, never dropped — see component-hydration).
    attachComponentDefinitions(node, definition.components, this.scriptRegistry);

    if (parent) {
      parent.adoptChild(node);
    }

    const childDefinitions = definition.children ?? [];
    for (const childDef of childDefinitions) {
      await this.instantiateNode(
        childDef,
        node,
        index,
        sceneIdentifier,
        instanceStack,
        prefabCache
      );
    }

    return node;
  }

  /**
   * Instantiate a prefab scene (`.pix3scene` with exactly one root node) as a
   * fresh subtree with unique runtime ids derived from `instanceId`. This is
   * the runtime-spawn entry point (Godot `PackedScene.instantiate()`); the
   * caller owns attaching the returned root to a live parent.
   */
  async instantiatePrefab(instancePath: string, instanceId: string): Promise<NodeBase> {
    const definition: SceneNodeDefinition = {
      id: instanceId,
      instance: instancePath,
    } as SceneNodeDefinition;
    return await this.instantiateInstanceNode(
      definition,
      null,
      new Map<string, NodeBase>(),
      `runtime-instantiate:${instancePath}`,
      [],
      new Map<string, Promise<SceneGraph>>()
    );
  }

  private async instantiateInstanceNode(
    definition: SceneNodeDefinition,
    parent: NodeBase | null,
    index: Map<string, NodeBase>,
    sceneIdentifier: string,
    instanceStack: string[],
    prefabCache: Map<string, Promise<SceneGraph>>
  ): Promise<NodeBase> {
    if (index.has(definition.id)) {
      throw new SceneValidationError(`Duplicate node id "${definition.id}" detected.`, [
        sceneIdentifier,
      ]);
    }

    const instancePath = definition.instance;
    if (!instancePath) {
      throw new SceneValidationError('Instance node is missing an instance path.', [
        sceneIdentifier,
      ]);
    }

    const normalizedInstancePath = this.normalizeInstancePath(instancePath);
    if (instanceStack.includes(normalizedInstancePath)) {
      const cycle = [...instanceStack, normalizedInstancePath].join(' -> ');
      throw new SceneValidationError(`Instance cycle detected for "${normalizedInstancePath}".`, [
        cycle,
      ]);
    }

    // Every instance clones from the same parsed prefab graph (the clone only reads it), so
    // a board of 64 cells is one fetch and one parse, not 64.
    let prefabGraphPromise = prefabCache.get(normalizedInstancePath);
    if (!prefabGraphPromise) {
      const nestedStack = [...instanceStack, normalizedInstancePath];
      prefabGraphPromise = this.resourceManager.readText(normalizedInstancePath).then(prefabText =>
        this.parseScene(prefabText, {
          filePath: normalizedInstancePath,
          instanceStack: nestedStack,
          prefabCache,
        })
      );
      prefabCache.set(normalizedInstancePath, prefabGraphPromise);
    }
    const prefabGraph = await prefabGraphPromise;

    if (!prefabGraph.rootNodes.length) {
      throw new SceneValidationError(`Instance "${normalizedInstancePath}" has no root nodes.`, [
        sceneIdentifier,
      ]);
    }

    if (prefabGraph.rootNodes.length > 1) {
      throw new SceneValidationError(
        `Instance "${normalizedInstancePath}" must contain exactly one root node.`,
        [sceneIdentifier]
      );
    }

    const sourceRoot = prefabGraph.rootNodes[0];
    // Reserve every id already present in the destination parse index plus the
    // instance root id, so ids minted during this clone are unique against each
    // other AND against nodes already loaded in the scene (clones aren't written
    // to `index` until registerSubtree runs at the very end).
    const reservedIds = new Set<string>(index.keys());
    reservedIds.add(definition.id);
    const clonedRoot = this.cloneNodeWithRuntimeIds(
      sourceRoot,
      definition.id,
      index,
      definition.id,
      normalizedInstancePath,
      this.normalizeLocalId(sourceRoot.nodeId),
      normalizedInstancePath,
      reservedIds
    );

    clonedRoot.name = definition.name ?? clonedRoot.name;
    // The scene's own groups first: a save writes them in this order, without the prefab's.
    this.addGroupsFromDefinition(clonedRoot, definition);
    const inheritedGroups = [...sourceRoot.groups].filter(group => clonedRoot.addToGroup(group));
    this.mergeMetadata(clonedRoot, definition.metadata ?? {});
    this.remapNodeReferences(clonedRoot);
    this.snapshotPrefabBase(clonedRoot, inheritedGroups);
    this.applyLegacyInstanceRootProperties(clonedRoot, definition.properties ?? {});
    this.applyInstanceOverrides(clonedRoot, definition.overrides ?? null);
    // After the overrides: an instance with its own picture shows that one, not the prefab's.
    const loads: Promise<void>[] = [];
    this.walkSubtree(clonedRoot, node => loads.push(this.loadNodeFiles(node, instanceStack)));
    await Promise.all(loads);

    if (parent) {
      parent.adoptChild(clonedRoot);
    }

    this.registerSubtree(index, clonedRoot, sceneIdentifier);
    return clonedRoot;
  }

  /**
   * Load the files a new node names, so that a scene is complete before it shows. Not so for the
   * animations: one may be a hundred pictures, and it appears when they are there. Nor for a model
   * in a prefab's own graph, which is only cloned from: each instance parses the model anew. Its
   * pictures do load: a sprite without a size hands the picture's to the clones.
   */
  private async loadNodeFiles(node: NodeBase, instanceStack: readonly string[]): Promise<void> {
    if (node instanceof MeshInstance && instanceStack.length > 0) return;
    const loaded = node.loadFiles(this.assetLoader);
    if (
      !(node instanceof AnimatedSprite2D) &&
      !(node instanceof AnimatedSprite3D) &&
      !(node instanceof SpineSkeleton2D)
    ) {
      await loaded;
    }
  }

  private normalizeInstancePath(path: string): string {
    return path.replace(/\\/g, '/').trim();
  }

  private normalizeLocalId(value: string): string {
    return value.replace(/\\/g, '/').replace(/^\/+/, '').trim();
  }

  private addGroupsFromDefinition(node: NodeBase, definition: SceneNodeDefinition): void {
    if (!Array.isArray(definition.groups)) {
      return;
    }

    for (const group of definition.groups) {
      if (typeof group === 'string' && group.trim().length > 0) {
        node.addToGroup(group);
      }
    }
  }

  private mergeMetadata(node: NodeBase, metadata: Record<string, unknown>): void {
    Object.assign(node.metadata, metadata);
  }

  private registerSubtree(
    index: Map<string, NodeBase>,
    root: NodeBase,
    sceneIdentifier: string
  ): void {
    const stack: NodeBase[] = [root];
    while (stack.length > 0) {
      const node = stack.pop();
      if (!node) {
        continue;
      }

      if (index.has(node.nodeId)) {
        throw new SceneValidationError(`Duplicate node id "${node.nodeId}" detected.`, [
          sceneIdentifier,
        ]);
      }

      index.set(node.nodeId, node);
      for (const child of node.children) {
        if (child instanceof NodeBase) {
          stack.push(child);
        }
      }
    }
  }

  private cloneNodeWithRuntimeIds(
    sourceNode: NodeBase,
    runtimeId: string,
    globalIndex: Map<string, NodeBase>,
    instanceRootId: string,
    sourcePath: string,
    effectiveLocalId: string,
    rootInstancePath: string | null,
    reservedIds: Set<string>
  ): NodeBase {
    const sourceMarker = this.getPrefabMarker(sourceNode);
    const localId = this.normalizeLocalId(sourceMarker?.localId ?? sourceNode.nodeId);
    const sourcePathForNode = sourceMarker?.sourcePath ?? sourcePath;

    const definition: SceneNodeDefinition = {
      id: runtimeId,
      type: sourceNode.type,
      name: sourceNode.name,
      instancePath:
        runtimeId === instanceRootId
          ? (rootInstancePath ?? sourceNode.instancePath ?? undefined)
          : (sourceNode.instancePath ?? undefined),
      groups: Array.from(sourceNode.groups),
      properties: this.captureCloneProperties(sourceNode, runtimeId === instanceRootId),
      metadata: {
        ...sourceNode.metadata,
      },
      components: collectComponentDefinitions(sourceNode),
    };

    const marker = this.createPrefabMarker({
      localId,
      effectiveLocalId,
      instanceRootId,
      sourcePath: sourcePathForNode,
    });
    // An instance inside the prefab keeps its own, for the day the outer one is unlinked.
    if (runtimeId !== instanceRootId && sourceMarker?.inheritedGroups) {
      marker.inheritedGroups = sourceMarker.inheritedGroups;
    }
    const metadataWithMarker = definition.metadata ?? {};
    metadataWithMarker.__pix3Prefab = marker;
    definition.metadata = metadataWithMarker;

    const node = this.createNodeFromDefinition(definition);
    // The root's wait for the groups of the instance itself (instantiateInstanceNode).
    if (runtimeId !== instanceRootId) {
      this.addGroupsFromDefinition(node, definition);
    }
    this.populateNodeComponents(node, definition.components ?? []);

    for (const child of sourceNode.children) {
      if (!(child instanceof NodeBase)) {
        continue;
      }

      const childRuntimeId = this.generateUniqueRuntimeNodeId(
        this.normalizeLocalId(child.nodeId),
        globalIndex,
        reservedIds
      );
      const childSourceMarker = this.getPrefabMarker(child);
      const childLocalId = this.normalizeLocalId(childSourceMarker?.localId ?? child.nodeId);
      const childEffectiveLocalId = `${effectiveLocalId}/${childLocalId}`;
      const clonedChild = this.cloneNodeWithRuntimeIds(
        child,
        childRuntimeId,
        globalIndex,
        instanceRootId,
        sourcePathForNode,
        childEffectiveLocalId,
        null,
        reservedIds
      );
      node.adoptChild(clonedChild);
    }

    return node;
  }

  private createPrefabMarker(input: {
    localId: string;
    effectiveLocalId: string;
    instanceRootId: string;
    sourcePath: string;
  }): PrefabMarkerMetadata {
    return {
      localId: this.normalizeLocalId(input.localId),
      effectiveLocalId: this.normalizeLocalId(input.effectiveLocalId),
      instanceRootId: input.instanceRootId,
      sourcePath: input.sourcePath,
    };
  }

  private populateNodeComponents(
    node: NodeBase,
    componentDefinitions: ComponentDefinition[]
  ): void {
    attachComponentDefinitions(node, componentDefinitions, this.scriptRegistry);
  }

  /**
   * Attach parked components whose script type has since been registered — see
   * {@link resolvePendingComponents}.
   */
  resolvePendingComponents(roots: Iterable<NodeBase>): number {
    return resolvePendingComponents(roots, this.scriptRegistry);
  }

  private generateUniqueRuntimeNodeId(
    seed: string,
    globalIndex: Map<string, NodeBase>,
    reserved: Set<string>
  ): string {
    const base = seed.replace(/[^a-zA-Z0-9_-]/g, '-').toLowerCase() || 'node';
    let nextId = base;
    let counter = 1;

    while (globalIndex.has(nextId) || reserved.has(nextId)) {
      nextId = `${base}-${counter}`;
      counter += 1;
    }

    reserved.add(nextId);
    return nextId;
  }

  private remapNodeReferences(root: NodeBase): void {
    const remapBySourcePath = new Map<string, Map<string, string>>();
    const remapByEffective = new Map<string, string>();

    this.walkSubtree(root, node => {
      const marker = this.getPrefabMarker(node);
      if (!marker) {
        return;
      }

      if (!remapBySourcePath.has(marker.sourcePath)) {
        remapBySourcePath.set(marker.sourcePath, new Map<string, string>());
      }
      remapBySourcePath.get(marker.sourcePath)?.set(marker.localId, node.nodeId);
      remapByEffective.set(marker.effectiveLocalId, node.nodeId);
    });

    this.walkSubtree(root, node => {
      const marker = this.getPrefabMarker(node);
      const sourceMap = marker ? (remapBySourcePath.get(marker.sourcePath) ?? null) : null;

      const schema = getNodePropertySchema(node);
      this.remapPropertiesBySchema(node, schema.properties, sourceMap, remapByEffective);

      for (const component of node.components) {
        const componentSchema = this.scriptRegistry.getComponentPropertySchema(component.type);
        if (!componentSchema) {
          continue;
        }
        this.remapPropertiesBySchema(
          component,
          componentSchema.properties,
          sourceMap,
          remapByEffective
        );
      }
    });
  }

  private remapPropertiesBySchema(
    target: unknown,
    properties: PropertyDefinition[],
    sourceMap: Map<string, string> | null,
    effectiveMap: Map<string, string>
  ): void {
    for (const prop of properties) {
      if (prop.type !== 'node') {
        continue;
      }

      const currentValue = prop.getValue(target);
      if (typeof currentValue !== 'string' || !currentValue.trim()) {
        continue;
      }

      const mappedValue =
        (sourceMap ? sourceMap.get(this.normalizeLocalId(currentValue)) : undefined) ??
        effectiveMap.get(this.normalizeLocalId(currentValue));

      if (mappedValue && mappedValue !== currentValue) {
        prop.setValue(target, mappedValue);
      }
    }
  }

  private snapshotPrefabBase(root: NodeBase, inheritedGroups: string[]): void {
    const basePropertiesByLocalId: Record<string, Record<string, unknown>> = {};
    this.walkSubtree(root, node => {
      const marker = this.getPrefabMarker(node);
      if (!marker) {
        return;
      }
      basePropertiesByLocalId[marker.effectiveLocalId] = this.captureNodeComparableProperties(node);
    });

    const rootMarker = this.getPrefabMarker(root);
    if (!rootMarker) {
      return;
    }

    const nextMarker: PrefabMarkerMetadata = {
      ...rootMarker,
      basePropertiesByLocalId,
      ...(inheritedGroups.length > 0 ? { inheritedGroups } : {}),
    };
    (root.metadata as Record<string, unknown>).__pix3Prefab = nextMarker;
  }

  /**
   * What a prefab clone is rebuilt from: everything the file says, with the node's live values over
   * it. The schema alone does not know every key a file carries (a model's `src`, a sprite's
   * `color`, a bar's `borderWidth`: `scene-disk-format`), and it spells some as flat inspector keys
   * where `createNodeFromDefinition` reads a block: `layout`, `flow`, `effects`, a mesh's
   * `material`, `transform.rotationOrder`. Those blocks are written here from the live node.
   */
  private captureCloneProperties(node: NodeBase, isInstanceRoot: boolean): Record<string, unknown> {
    const properties: Record<string, unknown> = {
      ...this.cloneValue(node.properties),
      ...this.captureNodeComparableProperties(node),
    };
    delete properties.transform;
    // The schema reads an unauthored `initiallyVisible` as the node's `visible`; kept, the clone
    // would carry it as authored and play would undo an instance's `visible` override.
    if (typeof node.properties.initiallyVisible !== 'boolean') {
      delete properties.initiallyVisible;
    }
    if (node instanceof GeometryMesh) {
      Object.assign(properties, node.serializeConfig());
    } else if (node instanceof InstancedMesh3D) {
      const material = node.serializeMaterialConfig();
      if (material) {
        properties.material = { ...material };
      }
    } else if (isShaderEffectHost(node)) {
      properties.effects = node.getShaderEffectStack().serialize();
    }
    if (node instanceof Button2D) {
      properties.stateTextureKeys = { ...node.stateTextureKeys };
    }
    if (node instanceof Node3D && node.rotation.order !== 'XYZ') {
      properties.transform = { rotationOrder: node.rotation.order };
    }
    if (node instanceof Node2D) {
      const layout: Node2DLayoutConfig = { ...node.getLayoutConfig() };
      // A legacy prefab root without margins was anchored against the viewport of its own file,
      // which is not the instance's parent: deriving them from the rect against that parent (what
      // a plain child gets) would offset the overlay by the size difference. Flush (0) is what the
      // root showed in its own file.
      if (isInstanceRoot && layout.enabled) {
        for (const side of NODE2D_MARGIN_SIDES) {
          layout[side] ??= 0;
        }
      }
      properties.layout = layout;
      properties.flow = { ...node.flow };
    }
    return properties;
  }

  private captureNodeComparableProperties(node: NodeBase): Record<string, unknown> {
    const schema = getNodePropertySchema(node);
    const result: Record<string, unknown> = {};
    for (const prop of schema.properties) {
      // Skip only STATICALLY read-only props (identity/derived). A function
      // `readOnly` marks a conditionally-editable real value (e.g. 2D anchor
      // align gated on layoutEnabled) and must be captured for the prefab base
      // snapshot so instance override diffs stay correct. See SceneSaver.
      if (prop.ui?.hidden || prop.ui?.readOnly === true) {
        continue;
      }
      result[prop.name] = this.cloneValue(prop.getValue(node));
    }
    return result;
  }

  private applyInstanceOverrides(root: NodeBase, overrides: InstanceOverrides | null): void {
    if (!overrides || !overrides.byLocalId) {
      return;
    }

    const map = new Map<string, NodeBase>();
    this.walkSubtree(root, node => {
      const marker = this.getPrefabMarker(node);
      if (marker) {
        map.set(marker.effectiveLocalId, node);
      }
    });

    const rootMarker = this.getPrefabMarker(root);
    const rootPrefix = rootMarker?.effectiveLocalId ?? '';

    for (const [effectiveLocalId, entry] of Object.entries(overrides.byLocalId)) {
      const normalizedKey = this.normalizeLocalId(effectiveLocalId);
      // Overrides are serialized root-relative (SceneSaver strips the root
      // prefix), so re-add it FIRST. Trying the prefixed key before the raw key
      // avoids the nested-prefab ambiguity where a stripped key like
      // "root/child" could either be a root-relative path or a full path — the
      // prefixed form ("<rootPrefix>/root/child") is the correct target, and the
      // raw key remains as a fallback for legacy unstripped/full keys.
      const prefixedKey =
        rootPrefix && normalizedKey !== rootPrefix
          ? `${rootPrefix}/${normalizedKey}`
          : normalizedKey;
      const target = map.get(prefixedKey) ?? map.get(normalizedKey);
      if (!target) {
        console.warn(`[SceneLoader] Override target "${effectiveLocalId}" not found in instance.`);
        continue;
      }
      this.applyLegacyInstanceRootProperties(target, entry.properties ?? {});
    }
  }

  private applyLegacyInstanceRootProperties(
    node: NodeBase,
    properties: Record<string, unknown>
  ): void {
    if (!properties || Object.keys(properties).length === 0) {
      return;
    }

    const schema = getNodePropertySchema(node);
    const byName = new Map(schema.properties.map(prop => [prop.name, prop] as const));

    // The margins go on last, whatever the file's key order: the `layoutEnabled` / align setters
    // drop the margins their new alignment does not keep, so a `layoutLeft` applied before
    // `horizontalAlign: left` would be gone by the time it is needed.
    const entries = Object.entries(properties);
    const marginNames = new Set(NODE2D_MARGIN_SIDES.map(side => Node2D.marginPropertyName(side)));
    const ordered = [
      ...entries.filter(([key]) => !marginNames.has(key)),
      ...entries.filter(([key]) => marginNames.has(key)),
    ];
    for (const [key, rawValue] of ordered) {
      if (key === 'transform') {
        this.applyTransformOverride(node, byName, rawValue);
        continue;
      }

      const prop = byName.get(key);
      if (!prop) {
        node.properties[key] = this.cloneValue(rawValue);
        continue;
      }

      prop.setValue(node, this.normalizePropertyValue(rawValue, prop));
    }
  }

  private applyTransformOverride(
    node: NodeBase,
    byName: Map<string, PropertyDefinition>,
    transformValue: unknown
  ): void {
    const transform = this.asRecord(transformValue);
    if (!transform) {
      return;
    }

    const position = transform.position ?? transform.translate;
    const rotation = transform.rotationEuler ?? transform.rotation ?? transform.euler;
    const scale = transform.scale;

    const positionProp = byName.get('position');
    if (positionProp && position !== undefined) {
      positionProp.setValue(node, this.normalizePropertyValue(position, positionProp));
    }

    const rotationProp = byName.get('rotation');
    if (rotationProp && rotation !== undefined) {
      rotationProp.setValue(node, this.normalizePropertyValue(rotation, rotationProp));
    }

    const scaleProp = byName.get('scale');
    if (scaleProp && scale !== undefined) {
      scaleProp.setValue(node, this.normalizePropertyValue(scale, scaleProp));
    }
  }

  private normalizePropertyValue(value: unknown, prop: PropertyDefinition): unknown {
    if (prop.type === 'vector2') {
      const vector = this.readVector2(value, ZERO_VECTOR2);
      return { x: vector.x, y: vector.y };
    }

    if (prop.type === 'vector3' || prop.type === 'euler') {
      const vector = this.readVector3(value, ZERO_VECTOR3);
      return { x: vector.x, y: vector.y, z: vector.z };
    }

    return value;
  }

  private walkSubtree(root: NodeBase, visitor: (node: NodeBase) => void): void {
    const stack: NodeBase[] = [root];
    while (stack.length > 0) {
      const node = stack.pop();
      if (!node) {
        continue;
      }
      visitor(node);
      for (const child of node.children) {
        if (child instanceof NodeBase) {
          stack.push(child);
        }
      }
    }
  }

  private getPrefabMarker(node: NodeBase): PrefabMarkerMetadata | null {
    const metadata = node.metadata as Record<string, unknown>;
    const markerCandidate = metadata.__pix3Prefab;
    if (!markerCandidate || typeof markerCandidate !== 'object') {
      return null;
    }
    const marker = markerCandidate as Partial<PrefabMarkerMetadata>;
    if (
      typeof marker.localId !== 'string' ||
      typeof marker.effectiveLocalId !== 'string' ||
      typeof marker.instanceRootId !== 'string' ||
      typeof marker.sourcePath !== 'string'
    ) {
      return null;
    }
    return marker as PrefabMarkerMetadata;
  }

  private cloneValue<T>(value: T): T {
    if (value === null || value === undefined) {
      return value;
    }

    if (typeof value !== 'object') {
      return value;
    }

    return JSON.parse(JSON.stringify(value)) as T;
  }

  /**
   * A 2D node's placement, read the same way for every 2D type: position / scale / rotation from
   * `transform:` (or the flat keys), then the anchor layout and the flow.
   */
  private readNode2DPlacement(props: Record<string, unknown>): {
    position: Vector2;
    scale: Vector2;
    rotation: number;
    layout: ReturnType<SceneLoader['parseNode2DLayout']>;
    flow: ReturnType<SceneLoader['parseNode2DFlow']>;
  } {
    const transform = this.asRecord(props.transform);
    const rotation = transform?.rotation ?? props.rotation;
    return {
      position: this.readVector2(transform?.position ?? props.position, ZERO_VECTOR2),
      scale: this.readVector2(transform?.scale ?? props.scale, UNIT_VECTOR2),
      rotation: typeof rotation === 'number' ? rotation : 0,
      layout: this.parseNode2DLayout(props),
      flow: this.parseNode2DFlow(props),
    };
  }

  createNodeFromDefinition(definition: SceneNodeDefinition): NodeBase {
    const baseProps: NodeBaseProps = {
      id: definition.id,
      // An unnamed node in a file is named by its type, as it always was (NodeBase's own default,
      // the id, is for nodes a script builds).
      name: definition.name ?? resolveSceneNodeType(definition.type) ?? definition.type,
      instancePath: definition.instancePath ?? null,
      properties: { ...(definition.properties ?? {}) },
      metadata: definition.metadata ?? {},
    };

    // Resolve read-compat spellings (`DirectionalLight` → `DirectionalLightNode`, `sprite2d` →
    // `Sprite2D`) before dispatching; an unresolvable type keeps its authored spelling so the
    // `default` arm below can preserve it on the inert node and the lint can name it back.
    switch (resolveSceneNodeType(definition.type) ?? definition.type) {
      case 'ColorRect2D': {
        const props = baseProps.properties as Record<string, unknown>;
        return new ColorRect2D({
          ...baseProps,
          properties: props,
          ...this.readNode2DPlacement(props),
          width: this.asNumber(props.width, undefined),
          height: this.asNumber(props.height, undefined),
          color: typeof props.color === 'string' ? props.color : undefined,
          opacity: typeof props.opacity === 'number' ? props.opacity : undefined,
        });
      }
      case 'AnimatedSprite2D': {
        const props = baseProps.properties as Record<string, unknown>;
        const animationResourcePath =
          typeof props.animationResourcePath === 'string' &&
          props.animationResourcePath.trim().length > 0
            ? props.animationResourcePath.trim()
            : null;

        return new AnimatedSprite2D({
          ...baseProps,
          properties: props,
          ...this.readNode2DPlacement(props),
          opacity: this.asNumber(props.opacity, undefined),
          animationResourcePath,
          currentClip: typeof props.currentClip === 'string' ? props.currentClip : undefined,
          isPlaying: typeof props.isPlaying === 'boolean' ? props.isPlaying : undefined,
          freeOnFinish: typeof props.freeOnFinish === 'boolean' ? props.freeOnFinish : undefined,
          currentFrame: typeof props.currentFrame === 'number' ? props.currentFrame : undefined,
          width: this.asNumber(props.width, undefined),
          height: this.asNumber(props.height, undefined),
          color: typeof props.color === 'string' ? props.color : undefined,
          anchor: this.readVector2(props.anchor, new Vector2(0.5, 0.5)),
          sizeMode: props.sizeMode === 'native' ? 'native' : undefined,
        });
      }
      case 'SpineSkeleton2D': {
        const props = baseProps.properties as Record<string, unknown>;

        return new SpineSkeleton2D({
          ...baseProps,
          properties: props,
          ...this.readNode2DPlacement(props),
          opacity: this.asNumber(props.opacity, undefined),
          skeletonPath: this.asString(props.skeletonPath) ?? null,
          atlasPath: this.asString(props.atlasPath) ?? null,
          texture: coerceTextureResource(props.texture ?? props.texturePath ?? null),
          animation: this.asString(props.animation),
          loop: typeof props.loop === 'boolean' ? props.loop : undefined,
          isPlaying: typeof props.isPlaying === 'boolean' ? props.isPlaying : undefined,
          skin: this.asString(props.skin),
          timeScale: this.asNumber(props.timeScale, undefined),
          defaultMix: this.asNumber(props.defaultMix, undefined),
          color: this.asString(props.color),
          twoColorTint: typeof props.twoColorTint === 'boolean' ? props.twoColorTint : undefined,
          freeOnFinish: typeof props.freeOnFinish === 'boolean' ? props.freeOnFinish : undefined,
          previewInEditor:
            typeof props.previewInEditor === 'boolean' ? props.previewInEditor : undefined,
        });
      }
      case 'Sprite2D': {
        const props = baseProps.properties as Record<string, unknown>;
        const texture = coerceTextureResource(props.texture ?? props.texturePath ?? null);

        return new Sprite2D({
          ...baseProps,
          properties: props,
          ...this.readNode2DPlacement(props),
          opacity: this.asNumber(props.opacity, undefined),
          texture,
          textureKey: this.asString(props.textureKey),
          width: this.asNumber(props.width, undefined),
          height: this.asNumber(props.height, undefined),
          aspectRatioLocked:
            typeof props.aspectRatioLocked === 'boolean' ? props.aspectRatioLocked : undefined,
          fit:
            props.fit === 'contain' || props.fit === 'cover' || props.fit === 'stretch'
              ? props.fit
              : undefined,
          anchor: this.readVector2(props.anchor, new Vector2(0.5, 0.5)),
          color: typeof props.color === 'string' ? props.color : undefined,
        });
      }
      case 'TiledSprite2D': {
        const props = baseProps.properties as Record<string, unknown>;
        const texture = coerceTextureResource(props.texture ?? props.texturePath ?? null);

        return new TiledSprite2D({
          ...baseProps,
          properties: props,
          ...this.readNode2DPlacement(props),
          opacity: this.asNumber(props.opacity, undefined),
          texture,
          width: this.asNumber(props.width, undefined),
          height: this.asNumber(props.height, undefined),
          patchMode:
            typeof props.patchMode === 'string'
              ? (props.patchMode as TiledSpritePatchMode)
              : undefined,
          sliceBorder: {
            left: this.asNumber(props.sliceBorderLeft, 0),
            right: this.asNumber(props.sliceBorderRight, 0),
            top: this.asNumber(props.sliceBorderTop, 0),
            bottom: this.asNumber(props.sliceBorderBottom, 0),
          },
          drawCenter: typeof props.drawCenter === 'boolean' ? props.drawCenter : undefined,
          axisStretchHorizontal:
            typeof props.axisStretchHorizontal === 'string'
              ? (props.axisStretchHorizontal as TiledSpriteAxisStretch)
              : undefined,
          axisStretchVertical:
            typeof props.axisStretchVertical === 'string'
              ? (props.axisStretchVertical as TiledSpriteAxisStretch)
              : undefined,
          tileScale: this.readVector2(props.tileScale, new Vector2(1, 1)),
          tileOffset: this.readVector2(props.tileOffset, ZERO_VECTOR2),
          anchor: this.readVector2(props.anchor, new Vector2(0.5, 0.5)),
          color: typeof props.color === 'string' ? props.color : undefined,
        });
      }
      case 'AudioPlayer': {
        const props = baseProps.properties as Record<string, unknown>;
        return new AudioPlayer({
          ...baseProps,
          audioTrack: this.asString(props.audioTrack),
          autoplay: typeof props.autoplay === 'boolean' ? props.autoplay : undefined,
          loop: typeof props.loop === 'boolean' ? props.loop : undefined,
          volume: this.asNumber(props.volume, undefined),
          bus: this.asString(props.bus),
          pitchVariation: this.asNumber(props.pitchVariation, undefined),
          volumeVariation: this.asNumber(props.volumeVariation, undefined),
        });
      }
      case 'PostProcess': {
        // Flat scalar config lives directly in `properties`; the node's
        // constructor reads it from there (see PostProcess), so no per-field
        // parsing is needed here.
        return new PostProcess({ ...baseProps });
      }
      case 'WorldEnvironment':
        return new WorldEnvironment({ ...baseProps });
      case 'Group':
        return new NodeBase({ ...baseProps, type: 'Group' });
      case 'Node3D':
      case undefined: {
        const parsed = this.parseNode3DTransforms(baseProps.properties as Record<string, unknown>);
        return new Node3D({
          ...baseProps,
          properties: parsed.restProps,
          position: parsed.position,
          rotation: parsed.rotation,
          rotationOrder: parsed.rotationOrder,
          scale: parsed.scale,
        });
      }
      case 'Node2D': {
        const props = baseProps.properties as Node2DProperties;
        // `SceneSaver` writes a 2D node's placement ONLY inside `properties.transform` (and its
        // `flow` like every 2D node's): reading only the flat keys here, as this branch once did,
        // reset a plain `Node2D` to the origin on the first save/load round trip.
        return new Node2D({
          ...baseProps,
          ...this.readNode2DPlacement(baseProps.properties as Record<string, unknown>),
          opacity: this.asNumber(props.opacity, undefined),
        });
      }
      case 'Layout2D': {
        throw new SceneValidationError('Layout2D nodes are no longer supported.', [
          `Node ${definition.id} still uses legacy type Layout2D. Replace it with root Node2D/Group2D anchors and project viewport settings.`,
        ]);
      }
      case 'Group2D': {
        const props = baseProps.properties as Record<string, unknown>;

        return new Group2D({
          ...baseProps,
          ...this.readNode2DPlacement(props),
          opacity: this.asNumber(props.opacity, undefined),
          width: this.asNumber(props.width, 100),
          height: this.asNumber(props.height, 100),
          clipChildren: props.clipChildren === true,
        });
      }
      case 'CanvasLayer2D': {
        const props = baseProps.properties as Record<string, unknown>;

        return new CanvasLayer2D({
          ...baseProps,
          ...this.readNode2DPlacement(props),
          opacity: this.asNumber(props.opacity, undefined),
          width: this.asNumber(props.width, 100),
          height: this.asNumber(props.height, 100),
          clipChildren: props.clipChildren === true,
        });
      }
      case 'Camera2D': {
        const props = baseProps.properties as Record<string, unknown>;
        const d = CAMERA2D_DEFAULTS;

        return new Camera2D({
          ...baseProps,
          ...this.readNode2DPlacement(props),
          opacity: this.asNumber(props.opacity, undefined),
          priority: this.asNumber(props.priority, d.priority),
          zoom: this.asNumber(props.zoom, d.zoom),
          offset: this.readVector2(props.offset, ZERO_VECTOR2),
          followTargetId: this.asString(props.followTargetId) ?? '',
          followDamping: this.asNumber(props.followDamping, d.followDamping),
          followOffset: this.readVector2(props.followOffset, ZERO_VECTOR2),
          deadzone: this.readVector2(props.deadzone, ZERO_VECTOR2),
          limitsEnabled: typeof props.limitsEnabled === 'boolean' ? props.limitsEnabled : false,
          limitsCenter: this.readVector2(props.limitsCenter, ZERO_VECTOR2),
          limitsSize:
            props.limitsSize !== undefined
              ? this.readVector2(props.limitsSize, ZERO_VECTOR2)
              : undefined,
          shakeAmplitude: this.asNumber(props.shakeAmplitude, d.shakeAmplitude),
          shakeFrequency: this.asNumber(props.shakeFrequency, d.shakeFrequency),
          shakeDuration: this.asNumber(props.shakeDuration, d.shakeDuration),
          shakeDecay: this.asNumber(props.shakeDecay, d.shakeDecay),
        });
      }
      case 'ScrollContainer2D': {
        const props = baseProps.properties as ScrollContainer2DProperties & Record<string, unknown>;

        return new ScrollContainer2D({
          ...baseProps,
          ...this.readNode2DPlacement(props),
          opacity: this.asNumber(props.opacity, undefined),
          width: this.asNumber(props.width, 100),
          height: this.asNumber(props.height, 100),
          clipChildren: props.clipChildren === true,
          scrollY: this.asNumber(props.scrollY, 0),
          dragScrollEnabled:
            typeof props.dragScrollEnabled === 'boolean' ? props.dragScrollEnabled : undefined,
          wheelScrollEnabled:
            typeof props.wheelScrollEnabled === 'boolean' ? props.wheelScrollEnabled : undefined,
          inertiaEnabled:
            typeof props.inertiaEnabled === 'boolean' ? props.inertiaEnabled : undefined,
          showScrollbar: typeof props.showScrollbar === 'boolean' ? props.showScrollbar : undefined,
          wheelSensitivity: this.asNumber(props.wheelSensitivity, undefined),
          dragThreshold: this.asNumber(props.dragThreshold, undefined),
          inertiaDamping: this.asNumber(props.inertiaDamping, undefined),
          scrollbarWidth: this.asNumber(props.scrollbarWidth, undefined),
          scrollbarMinHeight: this.asNumber(props.scrollbarMinHeight, undefined),
          scrollbarInset: this.asNumber(props.scrollbarInset, undefined),
          scrollbarColor: this.asString(props.scrollbarColor),
          scrollbarTrackColor: this.asString(props.scrollbarTrackColor),
          scrollbarThumbTexture: coerceTextureResource(props.scrollbarThumbTexture ?? null),
          scrollbarTrackTexture: coerceTextureResource(props.scrollbarTrackTexture ?? null),
        });
      }
      case 'Joystick2D': {
        const props = baseProps.properties as Record<string, unknown>;
        return new Joystick2D({
          ...baseProps,
          ...this.readNode2DPlacement(props),
          opacity: this.asNumber(props.opacity, undefined),
          radius: this.asNumber(props.radius, undefined),
          handleRadius: this.asNumber(props.handleRadius, undefined),
          axisHorizontal: this.asString(props.axisHorizontal),
          axisVertical: this.asString(props.axisVertical),
          baseColor: this.asString(props.baseColor),
          handleColor: this.asString(props.handleColor),
          floating: typeof props.floating === 'boolean' ? props.floating : undefined,
        });
      }
      case 'Button2D': {
        const props = baseProps.properties as Record<string, unknown>;

        const stateTextureKeys: Partial<Record<Button2DSpriteState, string>> = {};
        {
          const keys = this.asRecord(props.stateTextureKeys);
          for (const state of ['normal', 'hover', 'pressed', 'disabled'] as const) {
            const key = keys ? this.asString(keys[state]) : undefined;
            if (key) stateTextureKeys[state] = key;
          }
        }

        return new Button2D({
          ...baseProps,
          ...this.readNode2DPlacement(props),
          opacity: this.asNumber(props.opacity, undefined),
          width: this.asNumber(props.width, undefined),
          height: this.asNumber(props.height, undefined),
          backgroundColor: this.asString(props.backgroundColor),
          hoverColor: this.asString(props.hoverColor),
          pressedColor: this.asString(props.pressedColor),
          buttonAction: this.asString(props.buttonAction),
          label: this.asString(props.label),
          labelKey: this.asString(props.labelKey),
          ...this.readLabelStyle(props),
          labelAlign: this.asString(props.labelAlign) as 'left' | 'center' | 'right' | undefined,
          texturePath: this.asString(props.texturePath),
          enabled: typeof props.enabled === 'boolean' ? props.enabled : undefined,
          textureNormal: coerceTextureResource(props.textureNormal ?? null),
          textureHover: coerceTextureResource(props.textureHover ?? null),
          texturePressed: coerceTextureResource(props.texturePressed ?? null),
          textureDisabled: coerceTextureResource(props.textureDisabled ?? null),
          stateTextureKeys,
          sliceBorder: this.readSliceBorder(props),
        });
      }
      case 'Label2D': {
        const props = baseProps.properties as Record<string, unknown>;
        return new Label2D({
          ...baseProps,
          ...this.readNode2DPlacement(props),
          opacity: this.asNumber(props.opacity, undefined),
          label: this.asString(props.label),
          labelKey: this.asString(props.labelKey),
          ...this.readLabelStyle(props),
          labelAlign: this.asString(props.labelAlign) as 'left' | 'center' | 'right' | undefined,
          labelVAlign: this.asString(props.labelVAlign) as 'top' | 'middle' | 'bottom' | undefined,
          width: this.asNumber(props.width, undefined),
          height: this.asNumber(props.height, undefined),
          typewriterSpeed: this.asNumber(props.typewriterSpeed, undefined),
          glowColor: this.asString(props.glowColor),
          glowStrength: this.asNumber(props.glowStrength, undefined),
          outlineColor: this.asString(props.outlineColor),
          outlineWidth: this.asNumber(props.outlineWidth, undefined),
          enabled: typeof props.enabled === 'boolean' ? props.enabled : undefined,
        });
      }
      case 'Slider2D': {
        const props = baseProps.properties as Record<string, unknown>;
        return new Slider2D({
          ...baseProps,
          ...this.readNode2DPlacement(props),
          opacity: this.asNumber(props.opacity, undefined),
          width: this.asNumber(props.width, undefined),
          height: this.asNumber(props.height, undefined),
          handleSize: this.asNumber(props.handleSize, undefined),
          trackBackgroundColor: this.asString(props.trackBackgroundColor),
          trackFilledColor: this.asString(props.trackFilledColor),
          handleColor: this.asString(props.handleColor),
          minValue: this.asNumber(props.minValue, undefined),
          maxValue: this.asNumber(props.maxValue, undefined),
          value: this.asNumber(props.value, undefined),
          axisName: this.asString(props.axisName),
          label: this.asString(props.label),
          labelKey: this.asString(props.labelKey),
          ...this.readLabelStyle(props),
          labelAlign: this.asString(props.labelAlign) as 'left' | 'center' | 'right' | undefined,
          texturePath: this.asString(props.texturePath),
          enabled: typeof props.enabled === 'boolean' ? props.enabled : undefined,
          textureTrack: coerceTextureResource(props.textureTrack ?? null),
          textureFill: coerceTextureResource(props.textureFill ?? null),
          textureThumb: coerceTextureResource(props.textureThumb ?? null),
          sliceBorder: this.readSliceBorder(props),
        });
      }
      case 'Bar2D': {
        const props = baseProps.properties as Record<string, unknown>;
        return new Bar2D({
          ...baseProps,
          ...this.readNode2DPlacement(props),
          opacity: this.asNumber(props.opacity, undefined),
          width: this.asNumber(props.width, undefined),
          height: this.asNumber(props.height, undefined),
          backBackgroundColor: this.asString(props.backBackgroundColor),
          barColor: this.asString(props.barColor),
          minValue: this.asNumber(props.minValue, undefined),
          maxValue: this.asNumber(props.maxValue, undefined),
          value: this.asNumber(props.value, undefined),
          showBorder: typeof props.showBorder === 'boolean' ? props.showBorder : undefined,
          borderColor: this.asString(props.borderColor),
          borderWidth: this.asNumber(props.borderWidth, undefined),
          label: this.asString(props.label),
          labelKey: this.asString(props.labelKey),
          ...this.readLabelStyle(props),
          labelAlign: this.asString(props.labelAlign) as 'left' | 'center' | 'right' | undefined,
          texturePath: this.asString(props.texturePath),
          enabled: typeof props.enabled === 'boolean' ? props.enabled : undefined,
          textureTrough: coerceTextureResource(props.textureTrough ?? null),
          textureFill: coerceTextureResource(props.textureFill ?? null),
          sliceBorder: this.readSliceBorder(props),
        });
      }
      case 'Checkbox2D': {
        const props = baseProps.properties as Record<string, unknown>;
        return new Checkbox2D({
          ...baseProps,
          ...this.readNode2DPlacement(props),
          opacity: this.asNumber(props.opacity, undefined),
          size: this.asNumber(props.size, undefined),
          checked: typeof props.checked === 'boolean' ? props.checked : undefined,
          uncheckedColor: this.asString(props.uncheckedColor),
          checkedColor: this.asString(props.checkedColor),
          checkmarkColor: this.asString(props.checkmarkColor),
          checkmarkAction: this.asString(props.checkmarkAction),
          label: this.asString(props.label),
          labelKey: this.asString(props.labelKey),
          ...this.readLabelStyle(props),
          labelAlign: this.asString(props.labelAlign) as 'left' | 'center' | 'right' | undefined,
          texturePath: this.asString(props.texturePath),
          enabled: typeof props.enabled === 'boolean' ? props.enabled : undefined,
          textureBox: coerceTextureResource(props.textureBox ?? null),
          textureBoxChecked: coerceTextureResource(props.textureBoxChecked ?? null),
          textureMark: coerceTextureResource(props.textureMark ?? null),
        });
      }
      case 'InventorySlot2D': {
        const props = baseProps.properties as Record<string, unknown>;
        return new InventorySlot2D({
          ...baseProps,
          ...this.readNode2DPlacement(props),
          opacity: this.asNumber(props.opacity, undefined),
          width: this.asNumber(props.width, undefined),
          height: this.asNumber(props.height, undefined),
          backdropColor: this.asString(props.backdropColor),
          borderColor: this.asString(props.borderColor),
          borderWidth: this.asNumber(props.borderWidth, undefined),
          quantity: this.asNumber(props.quantity, undefined),
          showQuantity: typeof props.showQuantity === 'boolean' ? props.showQuantity : undefined,
          quantityFontSize: this.asNumber(props.quantityFontSize, undefined),
          selectionColor: this.asString(props.selectionColor),
          selectedAction: this.asString(props.selectedAction),
          label: this.asString(props.label),
          labelKey: this.asString(props.labelKey),
          ...this.readLabelStyle(props),
          labelAlign: this.asString(props.labelAlign) as 'left' | 'center' | 'right' | undefined,
          texturePath: this.asString(props.texturePath),
          enabled: typeof props.enabled === 'boolean' ? props.enabled : undefined,
        });
      }
      case 'GeometryMesh': {
        const parsed = this.parseNode3DTransforms(baseProps.properties as Record<string, unknown>);
        const propsRec = baseProps.properties as Record<string, unknown>;
        const geometry = this.asString(propsRec.geometry) ?? 'box';
        const size = this.readVector3(propsRec.size, UNIT_VECTOR3);
        // Both default to true — the value this node hardcoded before the flags were authorable.
        const castShadow = typeof propsRec.castShadow === 'boolean' ? propsRec.castShadow : true;
        const receiveShadow =
          typeof propsRec.receiveShadow === 'boolean' ? propsRec.receiveShadow : true;
        const material = this.asRecord(propsRec.material);
        const materialColor = this.asString(material?.color) ?? '#4e8df5';
        const materialConfig: {
          type?: string;
          color: string;
          roughness?: number;
          metalness?: number;
          opacity?: number;
          blending?: string;
          aoMap?: string;
          aoMapIntensity?: number;
          map?: string;
          effects?: GeometryMeshEffectsConfig;
        } = {
          color: materialColor,
        };
        const materialType = this.asString(material?.type);
        if (materialType) {
          materialConfig.type = materialType;
        }
        if (typeof material?.roughness === 'number') {
          materialConfig.roughness = material.roughness;
        }
        if (typeof material?.metalness === 'number') {
          materialConfig.metalness = material.metalness;
        }
        if (typeof material?.opacity === 'number') {
          materialConfig.opacity = material.opacity;
        }
        const blending = this.asString(material?.blending);
        if (blending) {
          materialConfig.blending = blending;
        }
        const aoMapSrc = this.asString(material?.aoMap);
        if (aoMapSrc) {
          materialConfig.aoMap = aoMapSrc;
        }
        if (typeof material?.aoMapIntensity === 'number') {
          materialConfig.aoMapIntensity = material.aoMapIntensity;
        }
        const mapSrc = this.asString(material?.map);
        if (mapSrc) {
          materialConfig.map = mapSrc;
        }
        const effects = this.parseGeometryMeshEffects(material?.effects);
        if (effects) {
          materialConfig.effects = effects;
        }
        return new GeometryMesh({
          ...baseProps,
          properties: parsed.restProps,
          position: parsed.position,
          rotation: parsed.rotation,
          rotationOrder: parsed.rotationOrder,
          scale: parsed.scale,
          geometry,
          size: [size.x, size.y, size.z],
          shape: this.asRecord(propsRec.shape) ?? null,
          modifiers: Array.isArray(propsRec.modifiers)
            ? (propsRec.modifiers as GeometryModifier[])
            : null,
          vertexColors: this.asRecord(propsRec.vertexColors) ?? null,
          shading: this.asString(propsRec.shading) ?? null,
          castShadow,
          receiveShadow,
          material: materialConfig,
        });
      }
      case 'InstancedMesh3D': {
        const parsed = this.parseNode3DTransforms(baseProps.properties as Record<string, unknown>);
        const props = baseProps.properties as InstancedMesh3DProperties;
        const maxInstances = this.asPositiveInteger(props.maxInstances);
        // Authored material, in the same shape GeometryMesh reads. Passed even when the scene
        // declares none: the node then builds its own default instead of sharing one global white
        // PBR material, which is what made the family unreachable from the inspector.
        const material = this.asRecord((props as Record<string, unknown>).material);
        const materialConfig = {
          type: this.asString(material?.type),
          color: this.asString(material?.color),
          roughness: typeof material?.roughness === 'number' ? material.roughness : undefined,
          metalness: typeof material?.metalness === 'number' ? material.metalness : undefined,
        };

        if (maxInstances === null) {
          throw new SceneValidationError(
            `Node "${definition.id}" has invalid InstancedMesh3D.maxInstances value.`,
            ['maxInstances must be a positive integer.']
          );
        }

        return new InstancedMesh3D({
          ...baseProps,
          properties: parsed.restProps,
          position: parsed.position,
          rotation: parsed.rotation,
          rotationOrder: parsed.rotationOrder,
          scale: parsed.scale,
          maxInstances,
          castShadow: typeof props.castShadow === 'boolean' ? props.castShadow : false,
          receiveShadow: typeof props.receiveShadow === 'boolean' ? props.receiveShadow : false,
          enablePerInstanceColor:
            typeof props.enablePerInstanceColor === 'boolean'
              ? props.enablePerInstanceColor
              : false,
          frustumCulled: typeof props.frustumCulled === 'boolean' ? props.frustumCulled : undefined,
          materialConfig,
        });
      }
      case 'DirectionalLightNode': {
        const parsed = this.parseNode3DTransforms(baseProps.properties as Record<string, unknown>);
        const props = baseProps.properties as DirectionalLightNodeProperties;
        return new DirectionalLightNode({
          ...baseProps,
          properties: parsed.restProps,
          position: parsed.position,
          rotation: parsed.rotation,
          rotationOrder: parsed.rotationOrder,
          scale: parsed.scale,
          color: props.color ?? '#ffffff',
          intensity: props.intensity ?? 1,
          castShadow: typeof props.castShadow === 'boolean' ? props.castShadow : true,
          shadowCameraSize:
            typeof props.shadowCameraSize === 'number' ? props.shadowCameraSize : 20,
          shadowCameraFar:
            typeof props.shadowCameraFar === 'number' ? props.shadowCameraFar : undefined,
          shadowFollowTargetId: this.asString(props.shadowFollowTargetId) ?? '',
          ...readLightShadow(props),
        });
      }
      case 'PointLightNode': {
        const parsed = this.parseNode3DTransforms(baseProps.properties as Record<string, unknown>);
        const props = baseProps.properties as PointLightNodeProperties;
        return new PointLightNode({
          ...baseProps,
          properties: parsed.restProps,
          position: parsed.position,
          rotation: parsed.rotation,
          rotationOrder: parsed.rotationOrder,
          scale: parsed.scale,
          color: props.color ?? '#ffffff',
          intensity: props.intensity ?? 1,
          distance: props.distance ?? 0,
          decay: props.decay ?? 2,
          castShadow: typeof props.castShadow === 'boolean' ? props.castShadow : true,
          ...readLightShadow(props),
        });
      }
      case 'SpotLightNode': {
        const parsed = this.parseNode3DTransforms(baseProps.properties as Record<string, unknown>);
        const props = baseProps.properties as SpotLightNodeProperties;
        return new SpotLightNode({
          ...baseProps,
          properties: parsed.restProps,
          position: parsed.position,
          rotation: parsed.rotation,
          rotationOrder: parsed.rotationOrder,
          scale: parsed.scale,
          color: props.color ?? '#ffffff',
          intensity: props.intensity ?? 1,
          distance: props.distance ?? 0,
          angle: typeof props.angle === 'number' ? (props.angle * Math.PI) / 180 : Math.PI / 3,
          penumbra: props.penumbra ?? 0,
          decay: props.decay ?? 2,
          castShadow: typeof props.castShadow === 'boolean' ? props.castShadow : true,
          ...readLightShadow(props),
        });
      }
      case 'AmbientLightNode': {
        const parsed = this.parseNode3DTransforms(baseProps.properties as Record<string, unknown>);
        const props = baseProps.properties as AmbientLightNodeProperties;
        return new AmbientLightNode({
          ...baseProps,
          properties: parsed.restProps,
          position: parsed.position,
          rotation: parsed.rotation,
          rotationOrder: parsed.rotationOrder,
          scale: parsed.scale,
          color: props.color ?? '#ffffff',
          intensity: props.intensity ?? 0.5,
        });
      }
      case 'HemisphereLightNode': {
        const parsed = this.parseNode3DTransforms(baseProps.properties as Record<string, unknown>);
        const props = baseProps.properties as HemisphereLightNodeProperties;
        return new HemisphereLightNode({
          ...baseProps,
          properties: parsed.restProps,
          position: parsed.position,
          rotation: parsed.rotation,
          rotationOrder: parsed.rotationOrder,
          scale: parsed.scale,
          skyColor: props.skyColor ?? '#ffffff',
          groundColor: props.groundColor ?? '#444444',
          intensity: props.intensity ?? 0.5,
        });
      }
      case 'Camera3D': {
        const parsed = this.parseNode3DTransforms(baseProps.properties as Record<string, unknown>);
        const props = baseProps.properties as Camera3DProperties;
        return new Camera3D({
          ...baseProps,
          properties: parsed.restProps,
          position: parsed.position,
          rotation: parsed.rotation,
          rotationOrder: parsed.rotationOrder,
          scale: parsed.scale,
          projection: props.projection ?? 'perspective',
          fov: props.fov ?? 60,
          near: props.near ?? 0.1,
          far: props.far ?? 1000,
          orthographicSize: props.orthographicSize ?? 5,
        });
      }
      case 'VirtualCamera3D': {
        const parsed = this.parseNode3DTransforms(baseProps.properties as Record<string, unknown>);
        const props = baseProps.properties as Record<string, unknown>;
        return new VirtualCamera3D({
          ...baseProps,
          properties: parsed.restProps,
          position: parsed.position,
          rotation: parsed.rotation,
          rotationOrder: parsed.rotationOrder,
          scale: parsed.scale,
          priority: this.asNumber(props.priority, VIRTUAL_CAMERA_DEFAULTS.priority),
          fov: this.asNumber(props.fov, VIRTUAL_CAMERA_DEFAULTS.fov),
          orthographicSize: this.asNumber(
            props.orthographicSize,
            VIRTUAL_CAMERA_DEFAULTS.orthographicSize
          ),
          followTargetId: this.asString(props.followTargetId) ?? '',
          followDamping: this.asNumber(props.followDamping, VIRTUAL_CAMERA_DEFAULTS.followDamping),
          followOffset: this.readVector3(props.followOffset, ZERO_VECTOR3),
          deadzone: this.readVector3(props.deadzone, ZERO_VECTOR3),
          lookAtTargetId: this.asString(props.lookAtTargetId) ?? '',
          lookAtWeight: this.asNumber(props.lookAtWeight, VIRTUAL_CAMERA_DEFAULTS.lookAtWeight),
          rotationDamping: this.asNumber(
            props.rotationDamping,
            VIRTUAL_CAMERA_DEFAULTS.rotationDamping
          ),
          confinerEnabled:
            typeof props.confinerEnabled === 'boolean' ? props.confinerEnabled : false,
          confinerCenter: this.readVector3(props.confinerCenter, ZERO_VECTOR3),
          confinerSize: this.readVector3(props.confinerSize, new Vector3(10, 10, 10)),
          blendDuration: this.asNumber(props.blendDuration, VIRTUAL_CAMERA_DEFAULTS.blendDuration),
          blendEasing: isKeyframeEasing(props.blendEasing)
            ? props.blendEasing
            : VIRTUAL_CAMERA_DEFAULTS.blendEasing,
        });
      }
      case 'MeshInstance': {
        const parsed = this.parseNode3DTransforms(baseProps.properties as Record<string, unknown>);
        const props = baseProps.properties as Record<string, unknown>;
        const src = this.asString(props['src']) ?? null;
        const castShadow = typeof props['castShadow'] === 'boolean' ? props['castShadow'] : true;
        const receiveShadow =
          typeof props['receiveShadow'] === 'boolean' ? props['receiveShadow'] : true;
        const initialAnimation = this.asString(props['initialAnimation']) ?? null;
        const isPlaying = typeof props['isPlaying'] === 'boolean' ? props['isPlaying'] : true;
        const isLoop = typeof props['isLoop'] === 'boolean' ? props['isLoop'] : true;

        return new MeshInstance({
          ...baseProps,
          properties: parsed.restProps,
          position: parsed.position,
          rotation: parsed.rotation,
          rotationOrder: parsed.rotationOrder,
          scale: parsed.scale,
          src,
          castShadow,
          receiveShadow,
          initialAnimation,
          isPlaying,
          isLoop,
        });
      }
      case 'AnimatedSprite3D': {
        const parsed = this.parseNode3DTransforms(baseProps.properties as Record<string, unknown>);
        const props = baseProps.properties as Record<string, unknown>;
        const frames = Array.isArray(props.frames) ? props.frames.map(coerceTextureResource) : [];

        return new AnimatedSprite3D({
          ...baseProps,
          properties: parsed.restProps,
          position: parsed.position,
          rotation: parsed.rotation,
          rotationOrder: parsed.rotationOrder,
          scale: parsed.scale,
          frames,
          width: this.asNumber(props.width, 1),
          height: this.asNumber(props.height, 1),
          color: this.asString(props.color) ?? '#ffffff',
          fps: typeof props.fps === 'number' ? props.fps : undefined,
          playing: typeof props.playing === 'boolean' ? props.playing : undefined,
          loop: typeof props.loop === 'boolean' ? props.loop : undefined,
          freeOnFinish: typeof props.freeOnFinish === 'boolean' ? props.freeOnFinish : undefined,
          billboard: typeof props.billboard === 'boolean' ? props.billboard : false,
          opacity: this.asNumber(props.opacity, undefined),
        });
      }
      case 'Sprite3D': {
        const parsed = this.parseNode3DTransforms(baseProps.properties as Record<string, unknown>);
        const props = baseProps.properties as Sprite3DProperties;
        const texture = coerceTextureResource(props.texture ?? props.texturePath ?? null);
        return new Sprite3D({
          ...baseProps,
          properties: parsed.restProps,
          position: parsed.position,
          rotation: parsed.rotation,
          rotationOrder: parsed.rotationOrder,
          scale: parsed.scale,
          texture,
          width: this.asNumber(props.width, 1),
          height: this.asNumber(props.height, 1),
          color: this.asString(props.color) ?? '#ffffff',
          billboard: typeof props.billboard === 'boolean' ? props.billboard : false,
          billboardRoll: this.asNumber(props.billboardRoll, 0),
          opacity: this.asNumber(props.opacity, undefined),
        });
      }
      case 'Particles3D': {
        const parsed = this.parseNode3DTransforms(baseProps.properties as Record<string, unknown>);
        const props = baseProps.properties as Particles3DProperties;
        const texture = coerceTextureResource(props.texture ?? props.texturePath ?? null);
        const emitterBoxSize = this.readVector3(props.emitterBoxSize, new Vector3(1, 1, 1));
        const gravity = this.readVector3(props.gravity, new Vector3(0, 0, 0));

        return new Particles3D({
          ...baseProps,
          properties: parsed.restProps,
          position: parsed.position,
          rotation: parsed.rotation,
          rotationOrder: parsed.rotationOrder,
          scale: parsed.scale,
          texture,
          emitterShape: props.emitterShape,
          emitterRadius: this.asNumber(props.emitterRadius, 0.5),
          emitterBoxSize: {
            x: emitterBoxSize.x,
            y: emitterBoxSize.y,
            z: emitterBoxSize.z,
          },
          particleShape: props.particleShape,
          emissionRate: this.asNumber(props.emissionRate, 24),
          maxParticles: this.asNumber(props.maxParticles, 512),
          lifetime: this.asNumber(props.lifetime, 2),
          speed: this.asNumber(props.speed, 2),
          speedSpread: this.asNumber(props.speedSpread, 0.5),
          gravity: {
            x: gravity.x,
            y: gravity.y,
            z: gravity.z,
          },
          particleSize: this.asNumber(props.particleSize, 0.2),
          sizeRandomness: this.asNumber(props.sizeRandomness, 0.2),
          startColor: this.asString(props.startColor) ?? '#ffffff',
          endColor: this.asString(props.endColor) ?? '#ffd24d',
          startAlpha: this.asNumber(props.startAlpha, 1),
          endAlpha: this.asNumber(props.endAlpha, 0),
          billboard: typeof props.billboard === 'boolean' ? props.billboard : true,
          disableRotation:
            typeof props.disableRotation === 'boolean' ? props.disableRotation : false,
          blending: props.blending === 'normal' ? 'normal' : 'additive',
          playing: typeof props.playing === 'boolean' ? props.playing : true,
          loop: typeof props.loop === 'boolean' ? props.loop : true,
          prewarm: typeof props.prewarm === 'boolean' ? props.prewarm : false,
          preview: typeof props.preview === 'boolean' ? props.preview : false,
          simulationSpace: props.simulationSpace === 'world' ? 'world' : 'local',
          trailEnabled: typeof props.trailEnabled === 'boolean' ? props.trailEnabled : false,
          trailLifetime: this.asNumber(props.trailLifetime, 0.3),
          trailWidth: this.asNumber(props.trailWidth, 0.05),
          trailSegments: this.asNumber(props.trailSegments, 16),
          trailFade: this.asNumber(props.trailFade, 1),
          subEmitterId: this.asString(props.subEmitterId) ?? '',
          subEmitterBurstCount: this.asNumber(props.subEmitterBurstCount, 8),
          subEmitterInheritVelocity: this.asNumber(props.subEmitterInheritVelocity, 0),
        });
      }
      default:
        return new NodeBase({ ...baseProps, type: definition.type });
    }
  }

  private parseNode3DTransforms(properties: Record<string, unknown>): {
    position: Vector3;
    rotation: Euler;
    rotationOrder: Euler['order'];
    scale: Vector3;
    restProps: Record<string, unknown>;
  } {
    const { position, rotation, scale, transform, ...rest } = properties;

    const fallbackPosition = this.readVector3(position, ZERO_VECTOR3);
    const fallbackRotation = this.readVector3(rotation, ZERO_VECTOR3);
    const fallbackScale = this.readVector3(scale, UNIT_VECTOR3);

    const transformRecord = this.asRecord(transform);

    let resolvedPosition = fallbackPosition;
    let resolvedRotation = fallbackRotation;
    let resolvedScale = fallbackScale;
    let rotationOrder: Euler['order'] = 'XYZ';

    if (transformRecord) {
      rotationOrder = this.readRotationOrder(transformRecord.rotationOrder) ?? rotationOrder;
      resolvedPosition = this.readVector3(
        transformRecord.position ?? transformRecord.translate,
        fallbackPosition
      );
      resolvedRotation = this.readVector3(
        transformRecord.rotationEuler ?? transformRecord.rotation ?? transformRecord.euler,
        fallbackRotation
      );
      resolvedScale = this.readVector3(transformRecord.scale, fallbackScale);

      const remainingTransformEntries = Object.entries(transformRecord).filter(
        ([key]) =>
          ![
            'position',
            'translate',
            'rotation',
            'rotationEuler',
            'euler',
            'scale',
            'rotationOrder',
          ].includes(key)
      );

      if (remainingTransformEntries.length > 0) {
        rest.transform = Object.fromEntries(remainingTransformEntries);
      }
    }

    const rotationEuler = new Euler(
      MathUtils.degToRad(resolvedRotation.x),
      MathUtils.degToRad(resolvedRotation.y),
      MathUtils.degToRad(resolvedRotation.z),
      rotationOrder
    );

    return {
      position: resolvedPosition,
      rotation: rotationEuler,
      rotationOrder,
      scale: resolvedScale,
      restProps: rest,
    };
  }

  private readVector3(value: unknown, fallback: Vector3): Vector3 {
    if (!value) {
      return fallback.clone();
    }

    if (value instanceof Vector3) {
      return value.clone();
    }

    if (Array.isArray(value)) {
      return new Vector3(
        this.asNumber(value[0], fallback.x),
        this.asNumber(value[1], fallback.y),
        this.asNumber(value[2], fallback.z)
      );
    }

    if (typeof value === 'object') {
      const vector = value as Record<string, unknown>;
      return new Vector3(
        this.asNumber(vector.x, fallback.x),
        this.asNumber(vector.y, fallback.y),
        this.asNumber(vector.z, fallback.z)
      );
    }

    return fallback.clone();
  }

  /**
   * The four `sliceBorder*` scalars a skinned 2D control writes, read back as one
   * border. Same YAML spelling `TiledSprite2D` uses, so a skin authored once can be
   * pasted between a panel and a button.
   */
  /**
   * The caption style every `UIControl2D` shares: family, size, colour, weight and the sticker
   * decoration (outline + drop shadow + tracking) the UI kit's captions are drawn with. One
   * reader, because six node types load the same block and a seventh will too.
   */
  private readLabelStyle(props: Record<string, unknown>): {
    labelFontFamily?: string;
    labelFontSize?: number;
    labelColor?: string;
    labelFontWeight?: number | string;
    labelOutlineWidth?: number;
    labelOutlineColor?: string;
    labelShadowColor?: string | null;
    labelShadowOffsetX?: number;
    labelShadowOffsetY?: number;
    labelLetterSpacing?: number;
  } {
    const weight = props.labelFontWeight;
    return {
      labelFontFamily: this.asString(props.labelFontFamily),
      labelFontSize: this.asNumber(props.labelFontSize, undefined),
      labelColor: this.asString(props.labelColor),
      labelFontWeight:
        typeof weight === 'number' || typeof weight === 'string' ? weight : undefined,
      labelOutlineWidth: this.asNumber(props.labelOutlineWidth, undefined),
      labelOutlineColor: this.asString(props.labelOutlineColor),
      labelShadowColor: this.asString(props.labelShadowColor),
      labelShadowOffsetX: this.asNumber(props.labelShadowOffsetX, undefined),
      labelShadowOffsetY: this.asNumber(props.labelShadowOffsetY, undefined),
      labelLetterSpacing: this.asNumber(props.labelLetterSpacing, undefined),
    };
  }

  private readSliceBorder(props: Record<string, unknown>): SliceBorder2D {
    return {
      left: this.asNumber(props.sliceBorderLeft, 0),
      right: this.asNumber(props.sliceBorderRight, 0),
      top: this.asNumber(props.sliceBorderTop, 0),
      bottom: this.asNumber(props.sliceBorderBottom, 0),
    };
  }

  private readVector2(value: unknown, fallback: Vector2): Vector2 {
    if (!value) {
      return fallback.clone();
    }

    if (value instanceof Vector2) {
      return value.clone();
    }

    if (Array.isArray(value)) {
      return new Vector2(this.asNumber(value[0], fallback.x), this.asNumber(value[1], fallback.y));
    }

    if (typeof value === 'object') {
      const vector = value as Record<string, unknown>;
      return new Vector2(this.asNumber(vector.x, fallback.x), this.asNumber(vector.y, fallback.y));
    }

    return fallback.clone();
  }

  /**
   * Coerce a serialized `material.effects` array into a typed config. Each entry
   * needs a `type` (registry id); `enabled` defaults to true; `params` are passed
   * through as a record and coerced per param-type by the node on attach. Unknown
   * types are dropped by the node with a warning. Non-array input → no effects.
   */
  private parseGeometryMeshEffects(raw: unknown): GeometryMeshEffectsConfig | undefined {
    if (!Array.isArray(raw)) {
      return undefined;
    }
    const effects: GeometryMeshEffectsConfig = [];
    for (const item of raw) {
      const rec = this.asRecord(item);
      const type = this.asString(rec?.type);
      if (!type) {
        continue;
      }
      const entry: GeometryMeshEffectEntry = { type };
      if (rec && typeof rec.enabled === 'boolean') {
        entry.enabled = rec.enabled;
      }
      const params = this.asRecord(rec?.params);
      if (params) {
        entry.params = { ...params };
      }
      effects.push(entry);
    }
    return effects.length > 0 ? effects : undefined;
  }

  private readRotationOrder(value: unknown): Euler['order'] | undefined {
    if (typeof value !== 'string') {
      return undefined;
    }

    const normalized = value.trim().toUpperCase();
    const validOrders: Euler['order'][] = ['XYZ', 'XZY', 'YXZ', 'YZX', 'ZXY', 'ZYX'];
    return validOrders.includes(normalized as Euler['order'])
      ? (normalized as Euler['order'])
      : undefined;
  }

  private asNumber<T>(value: unknown, fallback: T): number | T {
    return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
  }

  private asPositiveInteger(value: unknown): number | null {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      return null;
    }

    const normalized = Math.floor(value);
    return normalized > 0 ? normalized : null;
  }

  private asRecord(value: unknown): Record<string, unknown> | null {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      return null;
    }
    return value as Record<string, unknown>;
  }

  private asString(value: unknown): string | undefined {
    return typeof value === 'string' ? value : undefined;
  }

  /**
   * Container flow (`Node2DFlowConfig`): a stacked column/row, as opposed to `layout`, which
   * anchors ONE node to its parent's edges. Absent or `enabled: false` ⇒ children keep the
   * positions they were authored at (a disabled block still carries its parameters).
   */
  private parseNode2DFlow(props: Record<string, unknown>): Node2DFlowConfig | undefined {
    const raw = props.flow;
    if (!raw || typeof raw !== 'object') return undefined;
    const record = raw as Record<string, unknown>;
    const num = (value: unknown): number | undefined =>
      typeof value === 'number' && Number.isFinite(value) ? value : undefined;
    const direction = record.direction === 'horizontal' ? 'horizontal' : 'vertical';
    const align =
      record.align === 'center' || record.align === 'end'
        ? (record.align as 'center' | 'end')
        : 'start';
    return {
      // A disabled flow keeps its parameters (`SceneSaver` writes them as `enabled: false`).
      enabled: record.enabled === true,
      direction,
      gap: num(record.gap),
      paddingX: num(record.paddingX),
      paddingY: num(record.paddingY),
      align,
      autoSize: record.autoSize === true,
    };
  }

  private parseNode2DLayout(props: Record<string, unknown>): Node2DLayoutConfig | undefined {
    const layout = this.asRecord(props.layout);
    if (!layout) {
      return undefined;
    }

    const horizontalAlignValues = ['left', 'center', 'right', 'stretch'] as const;
    const verticalAlignValues = ['top', 'center', 'bottom', 'stretch'] as const;

    const horizontalAlign = horizontalAlignValues.find(v => v === layout.horizontalAlign);
    const verticalAlign = verticalAlignValues.find(v => v === layout.verticalAlign);
    const margin = (value: unknown): number | undefined =>
      typeof value === 'number' && Number.isFinite(value) ? value : undefined;

    return {
      enabled: typeof layout.enabled === 'boolean' ? layout.enabled : undefined,
      horizontalAlign,
      verticalAlign,
      ...(layout.safeArea === true ? { safeArea: true } : {}),
      // Margins of the anchored axes (W21); a file without them derives them from the rect.
      left: margin(layout.left),
      right: margin(layout.right),
      top: margin(layout.top),
      bottom: margin(layout.bottom),
    };
  }
}
