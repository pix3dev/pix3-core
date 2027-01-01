import { MathUtils, type Material, type Object3D, Vector2, Vector3 } from 'three';

import { NodeBase, type NodeBaseProps } from './NodeBase';
import type { PropertyDefinition, PropertySchema } from '../fw/property-schema';
import {
  getNodePropertySchema,
  getPropertyDefinition,
  setNodePropertyValue,
} from '../fw/property-schema-utils';
import { LAYER_2D } from '../constants';
import type { UIPress } from '../core/InputService';
import {
  applyBlendMode2DToMaterial,
  normalizeBlendMode2D,
  BLEND_MODE_2D_OPTIONS,
  type BlendMode2D,
} from '../core/blend-mode-2d';

export type Node2DHorizontalAlign = 'left' | 'center' | 'right' | 'stretch';
export type Node2DVerticalAlign = 'top' | 'center' | 'bottom' | 'stretch';

/** A side of the parent an anchored axis keeps its distance to. */
export type Node2DMarginSide = 'left' | 'right' | 'top' | 'bottom';

export const NODE2D_MARGIN_SIDES: readonly Node2DMarginSide[] = ['left', 'right', 'top', 'bottom'];

/**
 * Margins of an anchored node: the distance from the parent's edge to the node's same edge, in
 * design pixels, for the sides the alignment uses (`left` → `left`; `right` → `right`; `stretch` →
 * both; `top`/`bottom` likewise; a centred axis has none). They are what the `layout:` block of a
 * scene file stores (`.plans/done/write-model.md` W21): the node's rect on an anchored axis is derived
 * from them and the parent's current size, so a parent resize changes nothing in the child.
 *
 * A file without them (every scene before W21) derives them once from the node's authored rect
 * against the parent's authored size, exactly as the layout always did — no visual change.
 */
export interface Node2DLayoutMargins {
  left?: number;
  right?: number;
  top?: number;
  bottom?: number;
}

export interface Node2DLayoutConfig extends Node2DLayoutMargins {
  enabled?: boolean;
  horizontalAlign?: Node2DHorizontalAlign;
  verticalAlign?: Node2DVerticalAlign;
  /**
   * Lay this node out in the screen's safe area — the screen minus the notch, the rounded corners
   * and the home indicator (`env(safe-area-inset-*)`) — instead of the whole screen. Effective on a
   * child of a 2D root that covers the screen (a root itself, or a child of a root stretched over
   * it): anchors measure from the safe edges, an unanchored node is centred in the safe area.
   * No insets (the editor, a desktop) = no change.
   */
  safeArea?: boolean;
}

/** Safe-area insets in the 2D design units of the reference they shrink (top/bottom: screen). */
export interface Node2DSafeInsets {
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly left: number;
}

type LayoutAxis = 'x' | 'y';
/** Which margins an axis's alignment keeps: the low side (left/bottom), the high one (right/top), both, or none. */
type LayoutAxisMode = 'none' | 'lo' | 'hi' | 'both';
const AXIS_SIDES: Readonly<Record<LayoutAxis, readonly [Node2DMarginSide, Node2DMarginSide]>> = {
  x: ['left', 'right'],
  y: ['bottom', 'top'],
};

/**
 * Container flow: children are stacked by the parent instead of sitting where they were authored.
 *
 * This is the gap the anchors could not fill. `Node2DLayoutConfig` anchors a child to an EDGE of
 * its parent, which places a close button or an OK row perfectly — but a column of settings rows
 * needs each row to know where the previous one ended, and that is a container decision. A `flow`
 * container owns the main axis; a child's own anchor still owns the cross axis.
 *
 * A `Layout2D` NODE is deliberately not what this is: that node was removed on purpose
 * (`.plans/done/layout2d-implementation-plan.md`), so the flow lives on the container that
 * already exists, exactly as the anchor config does.
 */
export interface Node2DFlowConfig {
  enabled?: boolean;
  direction?: 'vertical' | 'horizontal';
  /** Space between two children, px. */
  gap?: number;
  paddingX?: number;
  paddingY?: number;
  /** Cross-axis placement of each child inside the container. */
  align?: 'start' | 'center' | 'end';
  /** Grow the container along the main axis so the last child fits. */
  autoSize?: boolean;
}

interface ResolvedFlow {
  enabled: boolean;
  direction: 'vertical' | 'horizontal';
  gap: number;
  paddingX: number;
  paddingY: number;
  align: 'start' | 'center' | 'end';
  autoSize: boolean;
}

export interface Node2DLayoutSize {
  width: number;
  height: number;
}

export interface Node2DLayoutPosition {
  x: number;
  y: number;
}

export interface Node2DProps extends Omit<NodeBaseProps, 'type'> {
  position?: Vector2;
  scale?: Vector2;
  rotation?: number; // degrees
  opacity?: number;
  blendMode?: BlendMode2D;
  layout?: Node2DLayoutConfig;
  flow?: Node2DFlowConfig;
  zIndex?: number;
  zAsRelative?: boolean;
}

/** Godot-compatible bound for {@link Node2D.zIndex}. */
export const Z_INDEX_LIMIT = 4096;

/** What takes a press at a point, and the node whose place in the paint order it has there. */
interface PressCandidate {
  readonly node: Node2D;
  readonly at: Node2D;
}

export class Node2D extends NodeBase {
  /** Shared scratch for pointer unprojection (single-threaded, reused per call). */
  private static readonly scratchUnproject = new Vector3();
  private static readonly scratchContains = new Vector2();
  private static readonly scratchOwn = new Vector2();
  /**
   * Marks this node as a CanvasLayer2D boundary — its subtree renders in the
   * fixed overlay band (LAYER_2D_OVERLAY) through the identity overlay camera,
   * unaffected by an active Camera2D. Set by the CanvasLayer2D constructor.
   */
  isCanvasLayer = false;
  private _opacity: number;
  private _computedOpacity: number;
  private _blendMode: BlendMode2D;
  private _zIndex: number;
  private _zAsRelative: boolean;
  private _layoutEnabled: boolean;
  private _flow: ResolvedFlow;
  private _horizontalAlign: Node2DHorizontalAlign;
  private _verticalAlign: Node2DVerticalAlign;
  private _layoutSafeArea = false;
  /** Stored margins (from the file, the inspector, or derived once from a legacy rect). */
  private readonly layoutMargins: Node2DLayoutMargins = {};
  private readonly authoredLayoutPosition = new Vector2();
  private readonly authoredLayoutSize = new Vector2();
  protected readonly tmpPointerWorld = new Vector2();
  private hasAuthoredLayoutSize = false;
  private readonly opacityMaterials: Set<Material> = new Set();
  private visibleOpacity: number;
  private visibilityFade: {
    from: number;
    to: number;
    duration: number;
    elapsed: number;
    hideAfterComplete: boolean;
    onComplete?: () => void;
  } | null = null;

  constructor(props: Node2DProps, nodeType: string = 'Node2D') {
    super({ ...props, type: nodeType });

    this.layers.set(LAYER_2D);

    const position = props.position ?? new Vector2(0, 0);
    this.position.set(position.x, position.y, 0);

    const scale = props.scale ?? new Vector2(1, 1);
    this.scale.set(scale.x, scale.y, 1);

    const rotationDegrees = props.rotation ?? 0;
    const rotationRadians = MathUtils.degToRad(rotationDegrees);
    this.rotation.set(0, 0, rotationRadians);

    const layout = Node2D.normalizeLayout(props.layout);
    this._flow = Node2D.normalizeFlow(props.flow);
    this._layoutEnabled = layout.enabled;
    this._horizontalAlign = layout.horizontalAlign;
    this._verticalAlign = layout.verticalAlign;
    this._layoutSafeArea = layout.safeArea;
    Object.assign(this.layoutMargins, Node2D.readMargins(props.layout));
    this.authoredLayoutPosition.set(position.x, position.y);

    const initialLayoutSize = Node2D.readInitialLayoutSize(props);
    if (initialLayoutSize) {
      this.authoredLayoutSize.copy(initialLayoutSize);
      this.hasAuthoredLayoutSize = true;
    }

    this._opacity = Node2D.clampOpacity(props.opacity ?? 1);
    this._computedOpacity = this._opacity;
    this.visibleOpacity = this._opacity > 0 ? this._opacity : 1;
    if (props.opacity !== undefined || typeof this.properties.opacity === 'number') {
      this.properties.opacity = this._opacity;
    }

    // Authored values arrive in `properties` (the loader hands the raw YAML bag
    // to every node type), so reading them here covers every Node2D subclass.
    this._blendMode = normalizeBlendMode2D(props.blendMode ?? this.properties.blendMode);
    this.syncBlendModeProperty();

    // Draw-order override. Authored values arrive in `properties` (the loader
    // hands the raw YAML bag to every node type), so reading them here covers
    // every Node2D subclass without touching SceneLoader.
    this._zIndex = Node2D.clampZIndex(props.zIndex ?? this.properties.zIndex);
    this._zAsRelative =
      typeof props.zAsRelative === 'boolean'
        ? props.zAsRelative
        : typeof this.properties.zAsRelative === 'boolean'
          ? this.properties.zAsRelative
          : true;
    this.syncZOrderProperties();

    this.syncLayoutProperties();
  }

  get opacity(): number {
    return this._opacity;
  }

  set opacity(value: number) {
    const nextOpacity = Node2D.clampOpacity(value);
    if (this._opacity === nextOpacity) {
      return;
    }

    this._opacity = nextOpacity;
    this.properties.opacity = nextOpacity;
    if (!this.visibilityFade && nextOpacity > 0) {
      this.visibleOpacity = nextOpacity;
    }
    this.refreshComputedOpacityRecursive();
  }

  get computedOpacity(): number {
    return this._computedOpacity;
  }

  /**
   * How this node's own visuals combine with what is already on screen
   * (Godot `CanvasItem.blend_mode`). Applies to the materials this node owns —
   * it is NOT inherited by child 2D nodes the way {@link opacity} is, so an
   * additive glow on a sprite leaves its children alone.
   *
   * A non-normal mode opts the node's meshes out of the 2D quad batcher
   * (`Batch2D` only merges runs that share the default blend).
   */
  get blendMode(): BlendMode2D {
    return this._blendMode;
  }

  set blendMode(value: BlendMode2D) {
    const next = normalizeBlendMode2D(value);
    if (this._blendMode === next) {
      return;
    }
    this._blendMode = next;
    this.syncBlendModeProperty();
    this.refreshBlendMode();
  }

  /** Re-applies the current blend mode to every managed material. */
  public refreshBlendMode(): void {
    for (const material of this.opacityMaterials) {
      applyBlendMode2DToMaterial(material, this._blendMode);
      // Keep `transparent` consistent with both inputs — the opacity pass owns
      // that flag too, and the two must not fight over it.
      this.applyOpacityToMaterial(material);
    }
  }

  private syncBlendModeProperty(): void {
    if (this._blendMode !== 'normal') {
      this.properties.blendMode = this._blendMode;
    } else {
      delete this.properties.blendMode;
    }
  }

  /**
   * Draw-order override for the 2D pass (Godot `z_index`). Higher draws on top.
   *
   * The 2D pass has no depth test, so paint order is normally the scene-tree DFS
   * order (see `assign2DRenderOrder`). `zIndex` lifts a node out of that order
   * without moving it in the tree: nodes are bucketed by effective z first, and
   * tree order only breaks ties inside a bucket.
   */
  get zIndex(): number {
    return this._zIndex;
  }

  set zIndex(value: number) {
    const next = Node2D.clampZIndex(value);
    if (this._zIndex === next) {
      return;
    }
    this._zIndex = next;
    this.syncZOrderProperties();
  }

  /**
   * When `true` (the default, as in Godot) {@link zIndex} is added to the parent's
   * effective z, so a subtree keeps its internal layering wherever it is reparented.
   * When `false` the node's `zIndex` is absolute — use it for "always on top"
   * overlays that must not inherit an ancestor's offset.
   */
  get zAsRelative(): boolean {
    return this._zAsRelative;
  }

  set zAsRelative(value: boolean) {
    const next = Boolean(value);
    if (this._zAsRelative === next) {
      return;
    }
    this._zAsRelative = next;
    this.syncZOrderProperties();
  }

  /** Effective (inherited) z used by the render-order walk. */
  get effectiveZIndex(): number {
    if (!this._zAsRelative) {
      return this._zIndex;
    }
    const parent = this.parent;
    return parent instanceof Node2D ? parent.effectiveZIndex + this._zIndex : this._zIndex;
  }

  get layoutEnabled(): boolean {
    return this._layoutEnabled;
  }

  set layoutEnabled(value: boolean) {
    const nextValue = Boolean(value);
    if (this._layoutEnabled === nextValue) {
      return;
    }

    this.captureAuthoredLayoutRectFromCurrent();
    this._layoutEnabled = nextValue;
    this.pruneLayoutMargins();
    this.syncLayoutProperties();
  }

  get horizontalAlign(): Node2DHorizontalAlign {
    return this._horizontalAlign;
  }

  set horizontalAlign(value: Node2DHorizontalAlign) {
    const nextValue = Node2D.normalizeHorizontalAlign(value);
    if (this._horizontalAlign === nextValue) {
      return;
    }

    // The node stays where it is: the rect is captured first, and the margins the new alignment
    // needs are derived from it at the next layout pass (the ones it no longer needs go — a side
    // nothing maintained would place the node somewhere else when it is needed again).
    this.captureAuthoredLayoutRectFromCurrent();
    this._horizontalAlign = nextValue;
    this.pruneLayoutMargins();
    this.syncLayoutProperties();
  }

  get verticalAlign(): Node2DVerticalAlign {
    return this._verticalAlign;
  }

  set verticalAlign(value: Node2DVerticalAlign) {
    const nextValue = Node2D.normalizeVerticalAlign(value);
    if (this._verticalAlign === nextValue) {
      return;
    }

    this.captureAuthoredLayoutRectFromCurrent();
    this._verticalAlign = nextValue;
    this.pruneLayoutMargins();
    this.syncLayoutProperties();
  }

  getLayoutConfig(): Node2DLayoutConfig {
    return {
      enabled: this._layoutEnabled,
      horizontalAlign: this._horizontalAlign,
      verticalAlign: this._verticalAlign,
      ...(this._layoutSafeArea ? { safeArea: true } : {}),
      ...this.layoutMargins,
    };
  }

  /** `layout.safeArea` ({@link Node2DLayoutConfig.safeArea}). */
  get layoutSafeArea(): boolean {
    return this._layoutSafeArea;
  }

  set layoutSafeArea(value: boolean) {
    this._layoutSafeArea = Boolean(value);
    this.syncLayoutProperties();
  }

  setLayoutConfig(layout: Node2DLayoutConfig | null | undefined): void {
    const normalized = Node2D.normalizeLayout(layout);
    this.captureAuthoredLayoutRectFromCurrent();
    this._layoutEnabled = normalized.enabled;
    this._horizontalAlign = normalized.horizontalAlign;
    this._verticalAlign = normalized.verticalAlign;
    this._layoutSafeArea = normalized.safeArea;
    for (const side of NODE2D_MARGIN_SIDES) delete this.layoutMargins[side];
    Object.assign(this.layoutMargins, Node2D.readMargins(layout));
    this.pruneLayoutMargins();
    this.syncLayoutProperties();
  }

  /** The stored margin of `side` (as loaded or set), whether or not the alignment uses it. */
  getLayoutMargin(side: Node2DMarginSide): number | undefined {
    return this.layoutMargins[side];
  }

  setLayoutMargin(side: Node2DMarginSide, value: number | undefined): void {
    if (typeof value === 'number' && Number.isFinite(value)) this.layoutMargins[side] = value;
    else delete this.layoutMargins[side];
    this.syncLayoutProperties();
  }

  /**
   * True when `side` places this node: anchors on, the alignment of that axis keeps this side,
   * the axis is not a parent flow's, and there is a 2D parent to measure from (a root's reference
   * is the project's viewport, which the node cannot see — its rect stays authored, as before).
   */
  usesLayoutMargin(side: Node2DMarginSide): boolean {
    const axis: LayoutAxis = side === 'left' || side === 'right' ? 'x' : 'y';
    const mode = this.layoutAxisMode(axis);
    const [lo, hi] = AXIS_SIDES[axis];
    const kept = (side === lo && mode !== 'hi') || (side === hi && mode !== 'lo');
    return mode !== 'none' && kept && !this.flowOwnsAxis(axis) && this.parent instanceof Node2D;
  }

  /**
   * The margins the file carries for this node: the stored ones the alignment uses, filled in
   * from the authored rect against the parent's authored size where a legacy file has none.
   * Pure — the first layout pass is what stores a derived margin ({@link applyAnchoredLayout}).
   */
  resolveLayoutMargins(): Node2DLayoutMargins {
    const out: Node2DLayoutMargins = {};
    if (!this._layoutEnabled) return out;
    const parent = this.parent instanceof Node2D ? this.parent : null;
    const reference = parent ? this.normalizeReferenceSize(parent.getAuthoredLayoutSize()) : null;
    const authoredSize = this.getAuthoredLayoutSize();
    for (const axis of ['x', 'y'] as const) {
      const mode = this.layoutAxisMode(axis);
      if (mode === 'none' || this.flowOwnsAxis(axis)) continue;
      const [lo, hi] = AXIS_SIDES[axis];
      const derived =
        reference &&
        Node2D.deriveMargins(
          axis === 'x' ? this.authoredLayoutPosition.x : this.authoredLayoutPosition.y,
          axis === 'x' ? authoredSize.width : authoredSize.height,
          axis === 'x' ? reference.width : reference.height
        );
      if (mode !== 'hi') {
        const value = this.layoutMargins[lo] ?? derived?.lo;
        if (value !== undefined) out[lo] = value;
      }
      if (mode !== 'lo') {
        const value = this.layoutMargins[hi] ?? derived?.hi;
        if (value !== undefined) out[hi] = value;
      }
    }
    return out;
  }

  /**
   * True when the node's rect on `axis` is what the margins give it (every margin the alignment
   * needs is known), so a scene file need not carry it: the position component on that axis, and
   * for `stretch` the size.
   */
  isMarginAxis(axis: LayoutAxis): boolean {
    const mode = this.layoutAxisMode(axis);
    if (mode === 'none' || this.flowOwnsAxis(axis)) return false;
    const [lo, hi] = AXIS_SIDES[axis];
    const margins = this.resolveLayoutMargins();
    return (
      (mode === 'hi' || margins[lo] !== undefined) && (mode === 'lo' || margins[hi] !== undefined)
    );
  }

  /**
   * The size keys the margins derive, which a scene file need not carry: `width` / `height` of a
   * `stretch` margin axis. A square (`size` — `Checkbox2D`, `radius` — `Joystick2D`) has one key
   * for both axes, and under `stretch` its side is the stretched span ({@link applyAnchoredLayout}),
   * so the key is derived as soon as one axis is a stretched margin axis.
   */
  marginDerivedSizeKeys(): string[] {
    const x = this._horizontalAlign === 'stretch' && this.isMarginAxis('x');
    const y = this._verticalAlign === 'stretch' && this.isMarginAxis('y');
    const square = this.squareSizeKey();
    if (square) return x || y ? [square] : [];
    return [...(x ? ['width'] : []), ...(y ? ['height'] : [])];
  }

  /** The one key of a square node's rect (`size` / `radius`); null for a width/height node. */
  private squareSizeKey(): 'size' | 'radius' | null {
    const record = this as unknown as Record<string, unknown>;
    if (typeof record.width === 'number' && typeof record.height === 'number') return null;
    if (typeof record.size === 'number') return 'size';
    if (typeof record.radius === 'number') return 'radius';
    return null;
  }

  /** `stretch` on `axis`, and the axis is the anchor's (not a parent flow's). */
  private stretchesAxis(axis: LayoutAxis): boolean {
    return this.layoutAxisMode(axis) === 'both' && !this.flowOwnsAxis(axis);
  }

  /**
   * Take the node's current position and size as its authored rect. With `rederiveMargins` (an
   * edit of the node itself — a drag, an inspector value) the margins of every anchored axis are
   * read off the new rect against the parent's current size; without it (the children of a resized
   * parent, whose rects the margins just produced) they stay as they are.
   */
  captureAuthoredLayoutRectFromCurrent(rederiveMargins = false): void {
    const parent = this.parent instanceof Node2D ? this.parent : null;
    const y = this.position.y - (parent?.getChildOffsetY(this) ?? 0);
    this.authoredLayoutPosition.set(this.position.x, y);
    const currentSize = this.getCurrentLayoutSize();
    if (currentSize.width > 0 && currentSize.height > 0) {
      this.authoredLayoutSize.set(currentSize.width, currentSize.height);
      this.hasAuthoredLayoutSize = true;
    }
    if (!rederiveMargins) return;
    for (const side of NODE2D_MARGIN_SIDES) delete this.layoutMargins[side];
    if (!this._layoutEnabled || !parent) return;
    const reference = this.normalizeReferenceSize(parent.getCurrentLayoutSize());
    for (const axis of ['x', 'y'] as const) {
      const mode = this.layoutAxisMode(axis);
      if (mode === 'none' || this.flowOwnsAxis(axis)) continue;
      const [lo, hi] = AXIS_SIDES[axis];
      const derived = Node2D.deriveMargins(
        axis === 'x' ? this.position.x : y,
        axis === 'x' ? currentSize.width : currentSize.height,
        axis === 'x' ? reference.width : reference.height
      );
      if (mode !== 'hi') this.layoutMargins[lo] = derived.lo;
      if (mode !== 'lo') this.layoutMargins[hi] = derived.hi;
    }
    this.syncLayoutProperties();
  }

  /** What this node adds to the `y` of `child` on top of the child's own place: a list's scroll. */
  getChildOffsetY(_child: Node2D): number {
    return 0;
  }

  /** Drop the stored margins the current alignment does not keep. */
  private pruneLayoutMargins(): void {
    for (const axis of ['x', 'y'] as const) {
      const mode = this._layoutEnabled ? this.layoutAxisMode(axis) : 'none';
      const [lo, hi] = AXIS_SIDES[axis];
      if (mode === 'none' || mode === 'hi') delete this.layoutMargins[lo];
      if (mode === 'none' || mode === 'lo') delete this.layoutMargins[hi];
    }
  }

  private layoutAxisMode(axis: LayoutAxis): LayoutAxisMode {
    if (!this._layoutEnabled) return 'none';
    const align = axis === 'x' ? this._horizontalAlign : this._verticalAlign;
    switch (align) {
      case 'left':
      case 'bottom':
        return 'lo';
      case 'right':
      case 'top':
        return 'hi';
      case 'stretch':
        return 'both';
      default:
        return 'none';
    }
  }

  /** A parent flow owns its main axis: the anchor on that axis is not applied (`applyFlowLayout`). */
  private flowOwnsAxis(axis: LayoutAxis): boolean {
    const parent = this.parent;
    if (!(parent instanceof Node2D) || !parent.flow.enabled) return false;
    return (parent.flow.direction === 'horizontal') === (axis === 'x');
  }

  /** Margins of a rect (centre + size) inside a reference span centred on the origin. */
  private static deriveMargins(
    center: number,
    size: number,
    reference: number
  ): { lo: number; hi: number } {
    const half = Math.max(0, size) / 2;
    return { lo: center - half + reference / 2, hi: reference / 2 - (center + half) };
  }

  private static readMargins(layout: Node2DLayoutConfig | null | undefined): Node2DLayoutMargins {
    const out: Node2DLayoutMargins = {};
    for (const side of NODE2D_MARGIN_SIDES) {
      const value = layout?.[side];
      if (typeof value === 'number' && Number.isFinite(value)) out[side] = value;
    }
    return out;
  }

  getAuthoredLayoutPosition(): Node2DLayoutPosition {
    return { x: this.authoredLayoutPosition.x, y: this.authoredLayoutPosition.y };
  }

  setAuthoredLayoutPosition(x: number, y: number): void {
    this.authoredLayoutPosition.set(x, y);
  }

  getAuthoredLayoutSize(): Node2DLayoutSize {
    this.ensureAuthoredLayoutSize();
    return {
      width: this.authoredLayoutSize.x,
      height: this.authoredLayoutSize.y,
    };
  }

  setAuthoredLayoutSize(width: number, height: number): void {
    this.authoredLayoutSize.set(Math.max(0, width), Math.max(0, height));
    this.hasAuthoredLayoutSize = true;
  }

  /**
   * The world position of the **primary** pointer (the oldest one still down; with nothing down,
   * the last hover position), or null without an input service.
   *
   * Deliberately left primary-derived when the rest of the engine switched to addressed pointers:
   * it has **no caller inside this repository** and exists purely as compatibility for user scripts
   * and consumer projects written against the single-pointer engine, where "the pointer" was
   * unambiguous. Nothing that has to follow *its own* finger may use it — resolve that finger's
   * coordinates with {@link screenPointToWorld} (see `UIControl2D`'s pointer ownership), or ask
   * `scene.getPointer2DWorldPosition(pointerId)` from a script.
   */
  protected getPointerWorldPosition(target: Vector2 = this.tmpPointerWorld): Vector2 | null {
    const input = this.input;
    if (!input) {
      return null;
    }
    return this.screenPointToWorld(input.pointerPosition.x, input.pointerPosition.y, target);
  }

  /**
   * Convert a point in **input/screen units** (the units of `InputService.pointerPosition` and of
   * every `PointerSnapshot`) into 2D world units, through the same projection
   * {@link getPointerWorldPosition} uses. Returns null without an input service, whose `width` /
   * `height` define the screen rect.
   *
   * This exists because multi-touch made "the pointer position" ambiguous: a control owning finger
   * #2 has to unproject #2's coordinates, not whatever the shared primary position happens to hold.
   */
  screenPointToWorld(
    screenX: number,
    screenY: number,
    target: Vector2 = this.tmpPointerWorld
  ): Vector2 | null {
    const input = this.input;
    if (!input) {
      return null;
    }

    const inputWidth = Math.max(1, input.width);
    const inputHeight = Math.max(1, input.height);

    // Unproject through the live 2D ortho camera so pointer→world stays correct
    // when a Camera2D pans / zooms the 2D pass (Joystick2D, drag hit-tests, etc.).
    // The camera's matrices reflect the previous frame's applied framing — a
    // sub-frame lag that is imperceptible for input. Falls back to the fixed
    // logical-size mapping when no UI camera is available (editor / no scene).
    //
    // Overlay-band nodes (under a CanvasLayer2D) are pinned by the identity
    // overlay camera, NOT the Camera2D-driven main camera — so they must use the
    // logical-size mapping (mathematically identical to the identity view) or
    // their hit-tests would drift by the camera pan. Skip the uiCamera branch.
    const uiCamera = this.scene?.getUICamera();
    if (uiCamera && !this.isInOverlayBand()) {
      const ndcX = (screenX / inputWidth) * 2 - 1;
      const ndcY = -((screenY / inputHeight) * 2 - 1);
      Node2D.scratchUnproject.set(ndcX, ndcY, 0).unproject(uiCamera);
      target.set(Node2D.scratchUnproject.x, Node2D.scratchUnproject.y);
      return target;
    }

    const logicalCameraSize = this.scene?.getLogicalCameraSize();
    const worldWidth =
      logicalCameraSize && Number.isFinite(logicalCameraSize.width) && logicalCameraSize.width > 0
        ? logicalCameraSize.width
        : inputWidth;
    const worldHeight =
      logicalCameraSize && Number.isFinite(logicalCameraSize.height) && logicalCameraSize.height > 0
        ? logicalCameraSize.height
        : inputHeight;

    target.set(
      (screenX / inputWidth) * worldWidth - worldWidth / 2,
      worldHeight / 2 - (screenY / inputHeight) * worldHeight
    );
    return target;
  }

  /**
   * Which of two nodes is drawn over the other, by overlay band and then z: above 0 this one, below
   * 0 the other. At 0 the tree decides: the later one, a child after its parent.
   */
  comparePaintOrder(other: Node2D): number {
    const bands = Number(this.isInOverlayBand()) - Number(other.isInOverlayBand());
    return bands || this.effectiveZIndex - other.effectiveZIndex;
  }

  /**
   * Whether this node's children show at a world point, by the rect it clips them to; null when it
   * clips none (a scroll viewport and a `Group2D` with `clipChildren` do).
   */
  showsChildrenAt(_worldPoint: Vector2): boolean | null {
    return null;
  }

  /** Whether an ancestor cuts this node away at a world point: the innermost clip, as it draws. */
  isClippedAt(worldPoint: Vector2): boolean {
    for (let above = this.parent; above; above = above.parent) {
      const shows = above instanceof Node2D ? above.showsChildrenAt(worldPoint) : null;
      if (shows !== null) return !shows;
    }
    return false;
  }

  /**
   * Whether this node is cut away at a world point for a press: by the innermost clip, and by every
   * list further up. A card with a clip of its own is drawn past the window of the list it stands
   * in, under a header perhaps, and the press there is the header's.
   */
  protected isCutAwayAt(worldPoint: Vector2): boolean {
    if (this.isClippedAt(worldPoint)) return true;
    for (let above = this.parent; above; above = above.parent) {
      if (!(above instanceof Node2D) || !above.isPressRegion) continue;
      if (above.showsChildrenAt(worldPoint) === false) return true;
    }
    return false;
  }

  /**
   * @internal A region that takes presses between the nodes that stand in it, and gives way to
   * those whatever their z (a `ScrollContainer2D` and its rows).
   */
  readonly isPressRegion: boolean = false;

  /** @internal Whether a press at this point (input units) lands on this node by its own test. */
  acceptsPressAt(_screenX: number, _screenY: number): boolean {
    return false;
  }

  /**
   * @internal The node a press at a point (input units) goes to: of those that accept it, the one
   * drawn on top (the overlay band, then z, then the tree). One walk of the visible tree.
   */
  static pressTargetIn(
    roots: readonly Object3D[],
    screenX: number,
    screenY: number
  ): Node2D | null {
    let best: PressCandidate | null = null;
    for (const root of roots) best = Node2D.pressCandidateIn(root, screenX, screenY, best);
    return best?.node ?? null;
  }

  /** The best of `best` and what stands in `object`. */
  private static pressCandidateIn(
    object: Object3D,
    screenX: number,
    screenY: number,
    best: PressCandidate | null
  ): PressCandidate | null {
    if (!object.visible) return best;
    const node =
      object instanceof Node2D && object.acceptsPressAt(screenX, screenY) ? object : null;
    const region = node?.isPressRegion ? node : null;
    // The rows of a list compete among themselves; the best stands at least as high as its list.
    let inner = region ? null : best;
    if (node && !region) inner = Node2D.upperCandidate(inner, { node, at: node });
    for (const child of object.children) {
      inner = Node2D.pressCandidateIn(child, screenX, screenY, inner);
    }
    if (!region) return inner;
    const at = inner && inner.at.comparePaintOrder(region) >= 0 ? inner.at : region;
    return Node2D.upperCandidate(best, { node: inner?.node ?? region, at });
  }

  private static upperCandidate(
    best: PressCandidate | null,
    later: PressCandidate
  ): PressCandidate {
    return best && later.at.comparePaintOrder(best.at) < 0 ? best : later;
  }

  /** @internal {@link pressTargetIn} over the scene; over this node's own tree without one. */
  pressTargetAt(screenX: number, screenY: number): Node2D | null {
    const roots = this.scene?.getRootNodes();
    if (roots?.length) return Node2D.pressTargetIn(roots, screenX, screenY);
    let root: Object3D = this;
    while (root.parent) root = root.parent;
    return Node2D.pressTargetIn([root], screenX, screenY);
  }

  /** @internal The press of a pointer, settled: what it began on and who may act on it. */
  protected uiPress(pointerId: number): UIPress | null {
    return this.input?.uiPress(pointerId, (x, y) => this.pressTargetAt(x, y)) ?? null;
  }

  /**
   * @internal Whether the press of a pointer this node follows is still its own. Not so when the node
   * was out of the tree, missed the end of its press, and the same id (a mouse's) is down again.
   */
  protected holdsPress(pointerId: number): boolean {
    const press = this.uiPress(pointerId);
    return !press || press.holder === this;
  }

  /** @internal The node on top under a pointer: one hit test per pointer position per frame. */
  protected hoverTargetAt(pointerId: number, screenX: number, screenY: number): object | null {
    return (
      this.input?.getUIHoverTarget(pointerId, screenX, screenY, (x, y) =>
        this.pressTargetAt(x, y)
      ) ?? null
    );
  }

  /**
   * A 2D world point in this node's own units, through its whole transform: what every press area
   * is measured in. Null while the node is drawn at no size (a scale of 0), where no point is its.
   */
  protected worldPointToOwn(
    worldPoint: { x: number; y: number },
    target: Vector2 = Node2D.scratchOwn
  ): Vector2 | null {
    this.updateWorldMatrix(true, false);
    const m = this.matrixWorld.elements;
    const determinant = m[0] * m[5] - m[1] * m[4];
    if (!(Math.abs(determinant) > 1e-10)) return null;
    const dx = worldPoint.x - m[12];
    const dy = worldPoint.y - m[13];
    return target.set((m[5] * dx - m[4] * dy) / determinant, (m[0] * dy - m[1] * dx) / determinant);
  }

  /** True when this node or an ancestor is a CanvasLayer2D (fixed overlay band). */
  protected isInOverlayBand(): boolean {
    let current: Node2D | null = this;
    while (current) {
      if (current.isCanvasLayer) {
        return true;
      }
      current = current.parent instanceof Node2D ? current.parent : null;
    }
    return false;
  }

  get flow(): ResolvedFlow {
    return this._flow;
  }

  /** Change the container's flow; pass `{ enabled: false }` to hand children back their positions. */
  setFlow(config: Node2DFlowConfig | null): void {
    this._flow = Node2D.normalizeFlow(config ?? undefined);
    if (this._flow.enabled) {
      this.applyFlowLayout();
    }
  }

  protected static normalizeFlow(config: Node2DFlowConfig | undefined): ResolvedFlow {
    return {
      enabled: config?.enabled === true,
      direction: config?.direction === 'horizontal' ? 'horizontal' : 'vertical',
      gap: Number.isFinite(config?.gap) ? Math.max(0, Number(config?.gap)) : 0,
      paddingX: Number.isFinite(config?.paddingX) ? Math.max(0, Number(config?.paddingX)) : 0,
      paddingY: Number.isFinite(config?.paddingY) ? Math.max(0, Number(config?.paddingY)) : 0,
      align: config?.align === 'center' || config?.align === 'end' ? config.align : 'start',
      autoSize: config?.autoSize === true,
    };
  }

  /**
   * Stack this container's visible 2D children along the flow axis, in TREE ORDER.
   *
   * Coordinates follow the engine's own convention: a child's position is its CENTRE, the origin
   * is the container's centre, and y points UP — so a vertical flow walks DOWNWARD from the top
   * padding, and "the next row" means a smaller y.
   *
   * A child's own anchor still decides the cross axis when it is enabled; the flow only claims
   * the main one. That split is what lets a settings row anchor its toggle to the right edge
   * while the column decides how far down the row sits.
   */
  applyFlowLayout(): void {
    if (!this._flow.enabled) return;
    const flow = this._flow;
    const size = this.getCurrentLayoutSize();
    const children = this.children.filter(
      (child): child is Node2D => child instanceof Node2D && child.visible
    );
    if (children.length === 0) return;

    const vertical = flow.direction === 'vertical';
    const crossSpan = vertical ? size.width : size.height;
    const crossPad = vertical ? flow.paddingX : flow.paddingY;
    let cursor = vertical ? flow.paddingY : flow.paddingX;
    for (const child of children) {
      const childSize = child.getCurrentLayoutSize();
      const main = vertical ? childSize.height : childSize.width;
      const cross = vertical ? childSize.width : childSize.height;

      // The cross axis belongs to the child's own anchor when it has one — the flow only claims
      // the main axis. `align` places a child that does not anchor itself.
      const anchored = child.layoutEnabled;
      let crossOffset: number;
      if (anchored) {
        crossOffset = vertical ? child.position.x : child.position.y;
      } else if (flow.align === 'center') {
        crossOffset = 0;
      } else if (flow.align === 'end') {
        crossOffset = crossSpan / 2 - crossPad - cross / 2;
      } else {
        crossOffset = -crossSpan / 2 + crossPad + cross / 2;
      }

      // Down the column / rightwards along the row, from the container's top-left corner.
      const mainOffset = vertical
        ? size.height / 2 - cursor - main / 2
        : -size.width / 2 + cursor + main / 2;

      // The authored position is what the child's anchor resolves from, so the main axis is
      // handed to it as authored; an anchored child keeps its own authored cross coordinate.
      const authored = child.getAuthoredLayoutPosition();
      if (vertical) {
        child.position.set(crossOffset, mainOffset, child.position.z);
        child.setAuthoredLayoutPosition(anchored ? authored.x : crossOffset, mainOffset);
      } else {
        child.position.set(mainOffset, crossOffset, child.position.z);
        child.setAuthoredLayoutPosition(mainOffset, anchored ? authored.y : crossOffset);
      }
      cursor += main + flow.gap;
    }

    if (flow.autoSize) {
      const used = cursor - flow.gap + (vertical ? flow.paddingY : flow.paddingX);
      const next = vertical
        ? { width: size.width, height: Math.max(used, 0) }
        : { width: Math.max(used, 0), height: size.height };
      this.setLayoutSizeIfPossible(next);
      // The children were placed against the OLD span; with a new one their offsets shift. Read
      // back: a node without a width and a height of its own (a plain Node2D) has none to change.
      const now = this.getCurrentLayoutSize();
      if (now.height !== size.height || now.width !== size.width) {
        this.applyFlowLayout();
      }
    }
  }

  /** Write back a size when the concrete node type has one; a plain group simply records it. */
  protected setLayoutSizeIfPossible(size: Node2DLayoutSize): void {
    const target = this as unknown as { width?: number; height?: number };
    if (typeof target.width === 'number' && typeof target.height === 'number') {
      // Every frame ends here for an `autoSize` flow: a setter rebuilds, so only for a new size.
      if (target.width !== size.width) target.width = size.width;
      if (target.height !== size.height) target.height = size.height;
    }
    this.authoredLayoutSize.set(size.width, size.height);
  }

  /**
   * The `flow:` block: `enabled` plus only the keys that differ from their defaults, so turning
   * the flow on or off in the inspector changes one line, not a whole block (plan §C.2, S12 §4.1).
   * A disabled flow with tuned parameters keeps them (`enabled: false`), so switching it back on
   * restores the column the author set up; a disabled one at defaults writes nothing.
   */
  serializeFlow(): Record<string, unknown> | undefined {
    const flow = this._flow;
    const tuned: Record<string, unknown> = {};
    if (flow.direction !== 'vertical') tuned.direction = flow.direction;
    if (flow.gap !== 0) tuned.gap = flow.gap;
    if (flow.paddingX !== 0) tuned.paddingX = flow.paddingX;
    if (flow.paddingY !== 0) tuned.paddingY = flow.paddingY;
    if (flow.align !== 'start') tuned.align = flow.align;
    if (flow.autoSize) tuned.autoSize = true;
    if (!flow.enabled && Object.keys(tuned).length === 0) return undefined;
    return { enabled: flow.enabled, ...tuned };
  }

  applyAnchoredLayoutRecursive(
    referenceCurrentSize: Node2DLayoutSize,
    referenceAuthoredSize?: Node2DLayoutSize,
    /** The screen's safe-area insets, when the reference is the whole screen (a root's, or the
     *  children's of a root stretched over it); otherwise undefined. */
    safeInsets?: Node2DSafeInsets
  ): void {
    const insets = this._layoutSafeArea && safeInsets && hasInsets(safeInsets) ? safeInsets : null;
    if (insets) {
      // The reference shrinks to the safe rect, whose centre moves by half the difference of the
      // opposite insets (Y up: a deeper top inset moves it down).
      const safeReference = {
        width: Math.max(1, referenceCurrentSize.width - insets.left - insets.right),
        height: Math.max(1, referenceCurrentSize.height - insets.top - insets.bottom),
      };
      const dx = (insets.left - insets.right) / 2;
      const dy = (insets.bottom - insets.top) / 2;
      if (this._layoutEnabled) {
        this.applyAnchoredLayout(safeReference, referenceAuthoredSize);
        this.position.set(this.position.x + dx, this.position.y + dy, this.position.z);
      } else {
        // Moved by the CHANGE of the offset, not set to authored + offset: a shake or a script
        // moving the node keeps its own displacement (an overwrite every frame ate a screen
        // shake of design-area on a phone with a notch).
        this.shiftBySafeOffset(dx, dy);
      }
    } else if (this._layoutEnabled) {
      this.applyAnchoredLayout(referenceCurrentSize, referenceAuthoredSize);
    } else {
      this.shiftBySafeOffset(0, 0);
    }
    // The container's own size is settled by now, so the column can be laid out — and it must
    // happen before the children recurse, or each child would anchor against a stale slot.
    this.applyFlowLayout();

    // The flow has already placed every child on the main axis; a child's anchor leaves that axis
    // alone (`flowOwnsAxis`), so the authored size can be handed down as it is.
    const nextCurrentSize = this.getCurrentLayoutSize();
    const nextAuthoredSize = this.getAuthoredLayoutSize();
    // The insets reach the children only through a node that is the whole screen: one not itself
    // moved into the safe area, stretched over its reference with zero margins.
    const childInsets = !insets && safeInsets && this.coversReference() ? safeInsets : undefined;
    for (const child of this.children) {
      if (child instanceof Node2D) {
        child.applyAnchoredLayoutRecursive(nextCurrentSize, nextAuthoredSize, childInsets);
      }
    }
  }

  /** The safe-area shift this unanchored node carries now (see {@link applyAnchoredLayoutRecursive}). */
  private readonly safeOffset = new Vector2();

  private shiftBySafeOffset(dx: number, dy: number): void {
    if (dx === this.safeOffset.x && dy === this.safeOffset.y) return;
    this.position.set(
      this.position.x + dx - this.safeOffset.x,
      this.position.y + dy - this.safeOffset.y,
      this.position.z
    );
    this.safeOffset.set(dx, dy);
  }

  /** Stretched over its reference on both axes with every margin 0: its rect is the reference's. */
  private coversReference(): boolean {
    if (!this._layoutEnabled) return false;
    if (this._horizontalAlign !== 'stretch' || this._verticalAlign !== 'stretch') return false;
    const margins = this.resolveLayoutMargins();
    return NODE2D_MARGIN_SIDES.every(side => (margins[side] ?? 0) === 0);
  }

  reflowAnchoredChildren(): void {
    const currentSize = this.getCurrentLayoutSize();
    const authoredSize = this.getAuthoredLayoutSize();
    for (const child of this.children) {
      if (child instanceof Node2D) {
        child.applyAnchoredLayoutRecursive(currentSize, authoredSize);
      }
    }
  }

  /**
   * Whether a point in **input/screen units** (`InputService.pointerPosition`, a `pointerEvents`
   * entry) lies inside this node's box: its current `width` × `height` centred on its origin,
   * through its whole transform, the overlay band or a Camera2D alike — the test a UI control
   * makes, for any 2D node (a tooltip's icon, a sprite you drag). False while hidden in the tree,
   * where a scroll viewport or a `clipChildren` group above cuts it away, or without a size.
   */
  containsScreenPoint(screenX: number, screenY: number): boolean {
    if (!this.isVisibleInTree()) return false;
    const { width, height } = this.getCurrentLayoutSize();
    if (!(width > 0) || !(height > 0)) return false;
    const point = this.screenPointToWorld(screenX, screenY, Node2D.scratchContains);
    if (!point || this.isClippedAt(point)) return false;
    const own = this.worldPointToOwn(point);
    return !!own && Math.abs(own.x) <= width / 2 && Math.abs(own.y) <= height / 2;
  }

  getCurrentLayoutSize(): Node2DLayoutSize {
    const currentSize = this.readCurrentLayoutSize();
    if (currentSize) {
      return currentSize;
    }

    if (this.hasAuthoredLayoutSize) {
      return { width: this.authoredLayoutSize.x, height: this.authoredLayoutSize.y };
    }

    return { width: 0, height: 0 };
  }

  /**
   * The `layout:` block, written like {@link serializeFlow}: `enabled` plus non-default keys, and
   * while enabled the margins of the anchored axes ({@link resolveLayoutMargins}).
   */
  serializeLayout(): Record<string, unknown> | undefined {
    const tuned: Record<string, unknown> = {};
    if (this._horizontalAlign !== 'center') tuned.horizontalAlign = this._horizontalAlign;
    if (this._verticalAlign !== 'center') tuned.verticalAlign = this._verticalAlign;
    if (this._layoutSafeArea) tuned.safeArea = true;
    if (this._layoutEnabled) {
      const margins = this.resolveLayoutMargins();
      for (const side of NODE2D_MARGIN_SIDES) {
        if (margins[side] !== undefined) tuned[side] = margins[side];
      }
    }
    if (!this._layoutEnabled && Object.keys(tuned).length === 0) return undefined;
    return { enabled: this._layoutEnabled, ...tuned };
  }

  /**
   * Hides this node with optional fade-out time in seconds.
   * When fade completes, the node visibility is set to false.
   */
  hide(fadeTime: number = 0, onComplete?: () => void): void {
    const duration = Node2D.toNonNegativeSeconds(fadeTime);
    if (this.opacity > 0) {
      this.visibleOpacity = this.opacity;
    }

    if (duration === 0) {
      this.visibilityFade = null;
      this.opacity = 0;
      this.setVisibleState(false);
      onComplete?.();
      return;
    }

    this.setVisibleState(true);
    this.visibilityFade = {
      from: this.opacity,
      to: 0,
      duration,
      elapsed: 0,
      hideAfterComplete: true,
      onComplete,
    };
  }

  /**
   * Shows this node with optional fade-in time in seconds.
   */
  show(fadeTime: number = 0, onComplete?: () => void): void {
    const duration = Node2D.toNonNegativeSeconds(fadeTime);
    const targetOpacity = this.visibleOpacity > 0 ? this.visibleOpacity : 1;

    this.setVisibleState(true);

    if (duration === 0) {
      this.visibilityFade = null;
      this.opacity = targetOpacity;
      onComplete?.();
      return;
    }

    this.visibilityFade = {
      from: this.opacity,
      to: targetOpacity,
      duration,
      elapsed: 0,
      hideAfterComplete: false,
      onComplete,
    };
  }

  override tick(dt: number): void {
    super.tick(dt);

    if (!this.visibilityFade) {
      return;
    }

    const fade = this.visibilityFade;
    fade.elapsed = Math.min(fade.duration, fade.elapsed + Math.max(0, dt));
    const t = fade.duration > 0 ? fade.elapsed / fade.duration : 1;
    const nextOpacity = fade.from + (fade.to - fade.from) * t;
    this.opacity = nextOpacity;

    if (fade.elapsed < fade.duration) {
      return;
    }

    this.opacity = fade.to;
    this.visibilityFade = null;
    if (fade.hideAfterComplete) {
      this.setVisibleState(false);
      fade.onComplete?.();
      return;
    }

    this.setVisibleState(true);
    fade.onComplete?.();
  }

  protected registerOpacityMaterial(material: Material, baseOpacity?: number): void {
    if (baseOpacity !== undefined) {
      material.userData.__pix3BaseOpacity = Node2D.clampOpacity(baseOpacity);
    } else if (typeof material.userData.__pix3BaseOpacity !== 'number') {
      material.userData.__pix3BaseOpacity = Node2D.clampOpacity(material.opacity);
    }

    if (material.userData.__pix3OriginalTransparent === undefined) {
      material.userData.__pix3OriginalTransparent = material.transparent;
    }

    this.opacityMaterials.add(material);
    applyBlendMode2DToMaterial(material, this._blendMode);
    this.applyOpacityToMaterial(material);
  }

  protected setOpacityMaterialBase(material: Material, baseOpacity: number): void {
    material.userData.__pix3BaseOpacity = Node2D.clampOpacity(baseOpacity);

    if (material.userData.__pix3OriginalTransparent === undefined) {
      material.userData.__pix3OriginalTransparent = material.transparent;
    }

    this.opacityMaterials.add(material);
    applyBlendMode2DToMaterial(material, this._blendMode);
    this.applyOpacityToMaterial(material);
  }

  private applyOpacityToMaterial(material: Material): void {
    const baseOpacityRaw = material.userData.__pix3BaseOpacity;
    const baseOpacity =
      typeof baseOpacityRaw === 'number'
        ? Node2D.clampOpacity(baseOpacityRaw)
        : Node2D.clampOpacity(material.opacity);
    material.opacity = baseOpacity * this._computedOpacity;

    const originalTransparent = material.userData.__pix3OriginalTransparent;
    // A non-normal blend needs `transparent`: three.js disables blending for an
    // opaque material, so an additive sprite at full opacity would draw normal.
    material.transparent =
      originalTransparent || material.opacity < 1 || this._blendMode !== 'normal';
    material.needsUpdate = true;
  }

  public refreshOpacity(): void {
    this.refreshComputedOpacityRecursive();
  }

  private getParentComputedOpacity(): number {
    return this.parent instanceof Node2D ? this.parent.computedOpacity : 1;
  }

  private refreshComputedOpacityRecursive(): void {
    this._computedOpacity = this._opacity * this.getParentComputedOpacity();

    for (const material of this.opacityMaterials) {
      this.applyOpacityToMaterial(material);
    }

    for (const child of this.children) {
      if (child instanceof Node2D) {
        child.refreshComputedOpacityRecursive();
      }
    }
  }

  private static clampOpacity(value: number): number {
    const safe = Number.isFinite(value) ? value : 1;
    return Math.max(0, Math.min(1, safe));
  }

  private static normalizeLayout(layout: Node2DLayoutConfig | null | undefined): {
    enabled: boolean;
    horizontalAlign: Node2DHorizontalAlign;
    verticalAlign: Node2DVerticalAlign;
    safeArea: boolean;
  } {
    return {
      enabled: Boolean(layout?.enabled),
      safeArea: layout?.safeArea === true,
      horizontalAlign: Node2D.normalizeHorizontalAlign(layout?.horizontalAlign),
      verticalAlign: Node2D.normalizeVerticalAlign(layout?.verticalAlign),
    };
  }

  private static normalizeHorizontalAlign(value: unknown): Node2DHorizontalAlign {
    switch (value) {
      case 'left':
      case 'right':
      case 'stretch':
        return value;
      default:
        return 'center';
    }
  }

  private static normalizeVerticalAlign(value: unknown): Node2DVerticalAlign {
    switch (value) {
      case 'top':
      case 'bottom':
      case 'stretch':
        return value;
      default:
        return 'center';
    }
  }

  private static readInitialLayoutSize(props: Node2DProps): Vector2 | null {
    const record = props as unknown as Record<string, unknown>;
    const width = Node2D.toFiniteNumber(record.width);
    const height = Node2D.toFiniteNumber(record.height);
    if (width !== undefined && height !== undefined) {
      return new Vector2(Math.max(0, width), Math.max(0, height));
    }

    const size = Node2D.toFiniteNumber(record.size);
    if (size !== undefined) {
      return new Vector2(Math.max(0, size), Math.max(0, size));
    }

    const radius = Node2D.toFiniteNumber(record.radius);
    if (radius !== undefined) {
      return new Vector2(Math.max(0, radius * 2), Math.max(0, radius * 2));
    }

    return null;
  }

  private static toFiniteNumber(value: unknown): number | undefined {
    return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
  }

  private static toNonNegativeSeconds(value: number): number {
    if (!Number.isFinite(value)) {
      return 0;
    }
    return Math.max(0, value);
  }

  private setVisibleState(value: boolean): void {
    this.visible = value;
    this.properties.visible = value;
  }

  private ensureAuthoredLayoutSize(): void {
    if (this.hasAuthoredLayoutSize) {
      return;
    }

    const currentSize = this.readCurrentLayoutSize();
    if (!currentSize) {
      return;
    }

    this.authoredLayoutSize.set(currentSize.width, currentSize.height);
    this.hasAuthoredLayoutSize = true;
  }

  private readCurrentLayoutSize(): Node2DLayoutSize | null {
    const record = this as unknown as Record<string, unknown>;
    const width = Node2D.toFiniteNumber(record.width);
    const height = Node2D.toFiniteNumber(record.height);
    if (width !== undefined && height !== undefined) {
      return { width: Math.max(0, width), height: Math.max(0, height) };
    }

    const size = Node2D.toFiniteNumber(record.size);
    if (size !== undefined) {
      const normalizedSize = Math.max(0, size);
      return { width: normalizedSize, height: normalizedSize };
    }

    const radius = Node2D.toFiniteNumber(record.radius);
    if (radius !== undefined) {
      const diameter = Math.max(0, radius * 2);
      return { width: diameter, height: diameter };
    }

    return null;
  }

  /**
   * The authored size of one axis, which the layout starts from. Undefined while it is not known: a
   * Sprite2D without a size takes its picture's, and one that a script made gets it only later.
   */
  private authoredAxisSize(axis: LayoutAxis): number | undefined {
    const key = axis === 'x' ? 'width' : 'height';
    if (!this.hasAuthoredLayoutSize && key in this) {
      return Node2D.toFiniteNumber((this as unknown as Record<string, unknown>)[key]);
    }
    return axis === 'x' ? this.authoredLayoutSize.x : this.authoredLayoutSize.y;
  }

  private applyAnchoredLayout(
    referenceCurrentSize: Node2DLayoutSize,
    referenceAuthoredSize?: Node2DLayoutSize
  ): void {
    this.ensureAuthoredLayoutSize();

    const authoredReference = this.normalizeReferenceSize(
      referenceAuthoredSize ?? referenceCurrentSize
    );
    const currentReference = this.normalizeReferenceSize(referenceCurrentSize);
    // A derived margin is kept only under a 2D parent: a root's reference is the viewport, which
    // the editor and the game pass differently (design size vs. screen), so a root keeps resolving
    // from its authored rect every pass, as it always did. A parent of unknown size gives no margin
    // worth keeping either.
    const parent = this.parent instanceof Node2D ? this.parent : null;
    const resolve = (axis: LayoutAxis, placedSize?: number) =>
      this.resolveAxisLayout(
        axis,
        axis === 'x' ? currentReference.width : currentReference.height,
        axis === 'x' ? authoredReference.width : authoredReference.height,
        axis === 'x' ? this.authoredLayoutPosition.x : this.authoredLayoutPosition.y,
        this.authoredAxisSize(axis),
        parent?.authoredAxisSize(axis) !== undefined,
        placedSize
      );

    // A square stretched on one axis takes its side from that axis's span and is placed on the
    // other with that side: its one size key is then wholly the margins', like `width` under
    // `stretch` (W21), instead of depending on its own previous side (which a parent resize in the
    // editor re-captured — a ratchet, and a write of the child's key).
    const square = this.squareSizeKey() !== null;
    const stretchX = square && this.stretchesAxis('x');
    const stretchY = square && this.stretchesAxis('y');
    let horizontal: { center: number; size: number | undefined };
    let vertical: { center: number; size: number | undefined };
    if (stretchX && !stretchY) {
      horizontal = resolve('x');
      vertical = resolve('y', horizontal.size);
    } else if (stretchY && !stretchX) {
      vertical = resolve('y');
      horizontal = resolve('x', vertical.size);
    } else {
      horizontal = resolve('x');
      vertical = resolve('y');
    }

    this.position.set(horizontal.center, vertical.center, this.position.z);
    const { size: width } = horizontal;
    const { size: height } = vertical;
    if (width !== undefined && height !== undefined) {
      this.applyCurrentLayoutSize(width, height);
      return;
    }
    // An axis still unknown is left alone: written now, its picture could not give it a size later.
    const own = this as unknown as { width?: number; height?: number };
    if (width !== undefined && own.width !== width) own.width = width;
    if (height !== undefined && own.height !== height) own.height = height;
  }

  private normalizeReferenceSize(size: Node2DLayoutSize): Node2DLayoutSize {
    return {
      width: Math.max(1, size.width || 0),
      height: Math.max(1, size.height || 0),
    };
  }

  /**
   * One axis of the anchor layout: the margins the alignment keeps (stored, else derived once from
   * the authored rect against the authored reference — a legacy file), resolved against the
   * current reference. A centred axis, and the main axis of a parent flow, keep the authored rect.
   * `placedSize` (a square's side, set by its stretched axis) places a non-stretched axis instead
   * of the authored size; a missing margin is still derived from the authored rect. An unknown
   * `authoredSize` counts as 0 for the place, stays unknown in the result unless the margins give
   * the size, and no margin derived from it is kept.
   */
  private resolveAxisLayout(
    axis: LayoutAxis,
    currentReference: number,
    authoredReference: number,
    authoredCenter: number,
    authoredSize: number | undefined,
    store: boolean,
    placedSize?: number
  ): { center: number; size: number | undefined } {
    const known = authoredSize !== undefined;
    const safeSize = Math.max(0, authoredSize ?? 0);
    const placed = placedSize === undefined ? safeSize : Math.max(0, placedSize);
    const size = known ? placed : undefined;
    const mode = this.layoutAxisMode(axis);
    if (mode === 'none' || this.flowOwnsAxis(axis)) return { center: authoredCenter, size };

    const [loSide, hiSide] = AXIS_SIDES[axis];
    let lo = this.layoutMargins[loSide];
    let hi = this.layoutMargins[hiSide];
    const derives = (mode !== 'hi' && lo === undefined) || (mode !== 'lo' && hi === undefined);
    if (derives) {
      const derived = Node2D.deriveMargins(authoredCenter, safeSize, authoredReference);
      if (mode !== 'hi' && lo === undefined) {
        lo = derived.lo;
        if (store && known) this.layoutMargins[loSide] = lo;
      }
      if (mode !== 'lo' && hi === undefined) {
        hi = derived.hi;
        if (store && known) this.layoutMargins[hiSide] = hi;
      }
    }

    switch (mode) {
      case 'lo': {
        const edge = -currentReference / 2 + (lo as number);
        return { center: edge + placed / 2, size };
      }
      case 'hi': {
        const edge = currentReference / 2 - (hi as number);
        return { center: edge - placed / 2, size };
      }
      default: {
        const loEdge = -currentReference / 2 + (lo as number);
        const hiEdge = currentReference / 2 - (hi as number);
        const span = Math.max(1, hiEdge - loEdge);
        return { center: (loEdge + hiEdge) / 2, size: known || !derives ? span : undefined };
      }
    }
  }

  /**
   * Give the node the size its layout came to, through the schema like an inspector edit. The pass
   * runs every frame and a size setter rebuilds geometry or repaints a caption, so a size the node
   * already has is not set again: a still screen must stay still for the paint policy's `onChange`.
   */
  private applyCurrentLayoutSize(width: number, height: number): void {
    const has = this as unknown as Record<string, unknown>;
    const square = this.squareSizeKey();
    if (
      square === 'size'
        ? has.size === Math.max(width, height)
        : square === 'radius'
          ? has.radius === Math.min(width, height) / 2
          : has.width === width && has.height === height
    ) {
      return;
    }

    const schema = getNodePropertySchema(this);
    const widthProp = getPropertyDefinition(schema, 'width');
    const heightProp = getPropertyDefinition(schema, 'height');

    if (widthProp && heightProp) {
      setNodePropertyValue(this, widthProp, width);
      setNodePropertyValue(this, heightProp, height);
      return;
    }

    const sizeProp = getPropertyDefinition(schema, 'size');
    if (sizeProp) {
      setNodePropertyValue(this, sizeProp, Math.max(width, height));
      return;
    }

    const radiusProp = getPropertyDefinition(schema, 'radius');
    if (radiusProp) {
      setNodePropertyValue(this, radiusProp, Math.min(width, height) / 2);
    }
  }

  private static clampZIndex(value: unknown): number {
    const numeric = typeof value === 'number' ? value : Number(value);
    if (!Number.isFinite(numeric)) {
      return 0;
    }
    return Math.max(-Z_INDEX_LIMIT, Math.min(Z_INDEX_LIMIT, Math.round(numeric)));
  }

  /**
   * Mirrors the z-order fields into `properties` so SceneSaver persists them for
   * free (it spreads `node.properties`). Defaults are deleted rather than written,
   * so scenes that never touch z-order serialize exactly as before.
   */
  private syncZOrderProperties(): void {
    if (this._zIndex !== 0) {
      this.properties.zIndex = this._zIndex;
    } else {
      delete this.properties.zIndex;
    }

    if (!this._zAsRelative) {
      this.properties.zAsRelative = false;
    } else {
      delete this.properties.zAsRelative;
    }
  }

  private syncLayoutProperties(): void {
    if (!this._layoutEnabled) {
      if (this._layoutSafeArea) this.properties.layout = { enabled: false, safeArea: true };
      else delete this.properties.layout;
      return;
    }

    this.properties.layout = {
      enabled: true,
      horizontalAlign: this._horizontalAlign,
      verticalAlign: this._verticalAlign,
      ...(this._layoutSafeArea ? { safeArea: true } : {}),
      ...this.layoutMargins,
    };
  }

  /**
   * Override add to ensure all children of a Node2D inherit the 2D layer.
   */
  add(...object: import('three').Object3D[]): this {
    super.add(...object);

    // Enforce layer on all added objects and their descendants
    for (const obj of object) {
      obj.traverse(child => {
        child.layers.set(LAYER_2D);
      });

      if (obj instanceof Node2D) {
        obj.refreshComputedOpacityRecursive();
      }
    }

    return this;
  }

  /** The schema name of a margin: `layoutLeft`, `layoutRight`, `layoutTop`, `layoutBottom`. */
  static marginPropertyName(side: Node2DMarginSide): string {
    return `layout${side[0].toUpperCase()}${side.slice(1)}`;
  }

  /**
   * One margin as an inspector property (group Anchors): read-only unless the alignment keeps
   * that side ({@link usesLayoutMargin}); its value is the stored margin, else the one the file
   * would get ({@link resolveLayoutMargins}).
   */
  private static marginPropertyDefinition(side: Node2DMarginSide): PropertyDefinition {
    const label = side[0].toUpperCase() + side.slice(1);
    return {
      name: Node2D.marginPropertyName(side),
      type: 'number',
      ui: {
        label,
        description: `Distance from the parent's ${side} edge to this node's ${side} edge`,
        group: 'Anchors',
        step: 1,
        precision: 2,
        readOnly: target => !(target instanceof Node2D) || !target.usesLayoutMargin(side),
      },
      getValue: (node: unknown) => {
        const target = node as Node2D;
        return target.getLayoutMargin(side) ?? target.resolveLayoutMargins()[side] ?? 0;
      },
      setValue: (node: unknown, value: unknown) => {
        (node as Node2D).setLayoutMargin(side, Number(value));
      },
    };
  }

  /**
   * Get the property schema for Node2D.
   * Extends NodeBase schema with 2D-specific transform properties.
   */
  static getPropertySchema(): PropertySchema {
    const baseSchema = NodeBase.getPropertySchema();

    return {
      nodeType: 'Node2D',
      extends: 'NodeBase',
      properties: [
        ...baseSchema.properties,
        {
          name: 'position',
          type: 'vector2',
          ui: {
            label: 'Position',
            group: 'Transform',
            step: 0.01,
            precision: 2,
          },
          getValue: (node: unknown) => {
            const n = node as Node2D;
            return { x: n.position.x, y: n.position.y };
          },
          setValue: (node: unknown, value: unknown) => {
            const n = node as Node2D;
            const v = value as { x: number; y: number };
            n.position.x = v.x;
            n.position.y = v.y;
            n.setAuthoredLayoutPosition(v.x, v.y);
          },
        },
        {
          name: 'rotation',
          type: 'number',
          ui: {
            label: 'Rotation',
            description: 'Z-axis rotation',
            group: 'Transform',
            step: 0.1,
            precision: 1,
            unit: '°',
          },
          getValue: (node: unknown) => {
            const n = node as Node2D;
            return n.rotation.z * (180 / Math.PI); // Convert radians to degrees
          },
          setValue: (node: unknown, value: unknown) => {
            const n = node as Node2D;
            n.rotation.z = Number(value) * (Math.PI / 180); // Convert degrees to radians
          },
        },
        {
          name: 'scale',
          type: 'vector2',
          ui: {
            label: 'Scale',
            group: 'Transform',
            step: 0.01,
            precision: 2,
            min: 0,
          },
          getValue: (node: unknown) => {
            const n = node as Node2D;
            return { x: n.scale.x, y: n.scale.y };
          },
          setValue: (node: unknown, value: unknown) => {
            const n = node as Node2D;
            const v = value as { x: number; y: number };
            n.scale.x = v.x;
            n.scale.y = v.y;
          },
        },
        {
          name: 'opacity',
          type: 'number',
          ui: {
            label: 'Opacity',
            description: 'Local opacity multiplier inherited by child 2D nodes',
            group: 'Style',
            step: 0.01,
            precision: 2,
            min: 0,
            max: 1,
          },
          getValue: (node: unknown) => (node as Node2D).opacity,
          setValue: (node: unknown, value: unknown) => {
            (node as Node2D).opacity = Number(value);
          },
        },
        {
          name: 'blendMode',
          type: 'select',
          ui: {
            label: 'Blend Mode',
            description:
              "How this node's own visuals combine with what is behind them. " +
              'Not inherited by child nodes; a non-normal mode opts the node out of 2D batching',
            group: 'Style',
            options: BLEND_MODE_2D_OPTIONS,
          },
          getValue: (node: unknown) => (node as Node2D).blendMode,
          setValue: (node: unknown, value: unknown) => {
            (node as Node2D).blendMode = normalizeBlendMode2D(value);
          },
        },
        {
          name: 'zIndex',
          type: 'number',
          ui: {
            label: 'Z Index',
            description:
              'Draw-order override for the 2D pass. Higher draws on top; ties keep scene-tree order',
            group: 'Ordering',
            step: 1,
            precision: 0,
            min: -Z_INDEX_LIMIT,
            max: Z_INDEX_LIMIT,
          },
          getValue: (node: unknown) => (node as Node2D).zIndex,
          setValue: (node: unknown, value: unknown) => {
            (node as Node2D).zIndex = Number(value);
          },
        },
        {
          name: 'zAsRelative',
          type: 'boolean',
          ui: {
            label: 'Z Relative',
            description: "Add Z Index to the parent's effective z instead of using it as absolute",
            group: 'Ordering',
          },
          getValue: (node: unknown) => (node as Node2D).zAsRelative,
          setValue: (node: unknown, value: unknown) => {
            (node as Node2D).zAsRelative = Boolean(value);
          },
        },
        {
          name: 'flowEnabled',
          type: 'boolean',
          ui: {
            label: 'Flow',
            description:
              'Stack this container’s children in tree order. Anchors place ONE node against ' +
              'its parent; a flow decides where each child in a column or a row begins.',
            group: 'Flow',
          },
          getValue: node => (node as Node2D).flow.enabled,
          setValue: (node, value) => {
            const target = node as Node2D;
            target.setFlow({ ...target.flow, enabled: Boolean(value) });
          },
        },
        {
          name: 'flowDirection',
          type: 'select',
          ui: { label: 'Direction', group: 'Flow', options: ['vertical', 'horizontal'] },
          getValue: node => (node as Node2D).flow.direction,
          setValue: (node, value) => {
            const target = node as Node2D;
            const next = value === 'horizontal' ? 'horizontal' : 'vertical';
            target.setFlow({ ...target.flow, direction: next });
          },
        },
        {
          name: 'flowGap',
          type: 'number',
          ui: { label: 'Gap', group: 'Flow', min: 0, max: 400, step: 1 },
          getValue: node => (node as Node2D).flow.gap,
          setValue: (node, value) => {
            const target = node as Node2D;
            target.setFlow({ ...target.flow, gap: Number(value) });
          },
        },
        {
          name: 'flowPaddingX',
          type: 'number',
          ui: { label: 'Padding X', group: 'Flow', min: 0, max: 400, step: 1 },
          getValue: node => (node as Node2D).flow.paddingX,
          setValue: (node, value) => {
            const target = node as Node2D;
            target.setFlow({ ...target.flow, paddingX: Number(value) });
          },
        },
        {
          name: 'flowPaddingY',
          type: 'number',
          ui: { label: 'Padding Y', group: 'Flow', min: 0, max: 400, step: 1 },
          getValue: node => (node as Node2D).flow.paddingY,
          setValue: (node, value) => {
            const target = node as Node2D;
            target.setFlow({ ...target.flow, paddingY: Number(value) });
          },
        },
        {
          name: 'flowAlign',
          type: 'select',
          ui: {
            label: 'Cross Axis',
            group: 'Flow',
            options: ['start', 'center', 'end'],
            description: 'Where each child sits on the axis the flow does NOT own',
          },
          getValue: node => (node as Node2D).flow.align,
          setValue: (node, value) => {
            const target = node as Node2D;
            const next = value === 'center' || value === 'end' ? value : 'start';
            target.setFlow({ ...target.flow, align: next });
          },
        },
        {
          name: 'flowAutoSize',
          type: 'boolean',
          ui: {
            label: 'Auto Size',
            group: 'Flow',
            description: 'Grow the container along the flow axis so the last child fits',
          },
          getValue: node => (node as Node2D).flow.autoSize,
          setValue: (node, value) => {
            const target = node as Node2D;
            target.setFlow({ ...target.flow, autoSize: Boolean(value) });
          },
        },
        {
          name: 'layoutEnabled',
          type: 'boolean',
          ui: {
            label: 'Anchors',
            description: 'Enable anchor-based layout for this 2D node',
            group: 'Anchors',
          },
          getValue: (node: unknown) => (node as Node2D).layoutEnabled,
          setValue: (node: unknown, value: unknown) => {
            (node as Node2D).layoutEnabled = Boolean(value);
          },
        },
        {
          name: 'horizontalAlign',
          type: 'select',
          ui: {
            label: 'Horizontal',
            description: 'Horizontal anchor mode',
            group: 'Anchors',
            options: ['left', 'center', 'right', 'stretch'],
            readOnly: target => !(target instanceof Node2D) || !target.layoutEnabled,
          },
          getValue: (node: unknown) => (node as Node2D).horizontalAlign,
          setValue: (node: unknown, value: unknown) => {
            (node as Node2D).horizontalAlign = value as Node2DHorizontalAlign;
          },
        },
        {
          name: 'verticalAlign',
          type: 'select',
          ui: {
            label: 'Vertical',
            description: 'Vertical anchor mode',
            group: 'Anchors',
            options: ['top', 'center', 'bottom', 'stretch'],
            readOnly: target => !(target instanceof Node2D) || !target.layoutEnabled,
          },
          getValue: (node: unknown) => (node as Node2D).verticalAlign,
          setValue: (node: unknown, value: unknown) => {
            (node as Node2D).verticalAlign = value as Node2DVerticalAlign;
          },
        },
        ...NODE2D_MARGIN_SIDES.map(side => Node2D.marginPropertyDefinition(side)),
        {
          name: 'layoutSafeArea',
          type: 'boolean',
          ui: {
            label: 'Safe Area',
            description:
              'Lay out inside the screen safe area (notch, home indicator) — on a child of a full-screen root',
            group: 'Anchors',
          },
          getValue: (node: unknown) => (node as Node2D).layoutSafeArea,
          setValue: (node: unknown, value: unknown) => {
            (node as Node2D).layoutSafeArea = Boolean(value);
          },
        },
      ],
      groups: {
        ...baseSchema.groups,
        Transform: {
          label: 'Transform',
          description: '2D position, rotation, and scale',
          expanded: true,
        },
        Style: {
          label: 'Style',
          description: '2D visual styling properties',
          expanded: false,
        },
        Ordering: {
          label: 'Ordering',
          description: 'Draw order within the 2D pass',
          expanded: false,
        },
        Anchors: {
          label: 'Anchors',
          description: 'Anchor-based layout relative to the containing frame',
          expanded: false,
        },
        Flow: {
          label: 'Flow',
          description: 'Stack this container’s children along one axis, in tree order',
          expanded: false,
        },
      },
    };
  }
}

const hasInsets = (insets: Node2DSafeInsets): boolean =>
  insets.top > 0 || insets.right > 0 || insets.bottom > 0 || insets.left > 0;
