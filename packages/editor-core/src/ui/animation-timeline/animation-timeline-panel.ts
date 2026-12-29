/**
 * Animation timeline panel (Godot-style bottom dock).
 *
 * Binds to the `core:AnimationPlayer` component of the selected node (or its
 * nearest ancestor) and edits its keyframe clips: tracks on the left, a
 * scrollable ruler/keyframe surface on the right, transport + clip management
 * in the toolbar. All persistent edits flow through
 * `UpdateAnimationPlayerClipsOperation`; scrub/playback preview goes through
 * `AnimationTimelinePreviewService` and never dirties the scene.
 *
 * Panel-local shortcuts use a local keydown listener instead of global
 * keybindings: Space = play/pause, Delete =
 * delete selected keys, arrows = nudge selection, Home/End = playhead.
 */

import { ComponentBase, customElement, html, inject, state, subscribe } from '@/fw';
import { svg } from 'lit';
import { appState } from '@/state';
import { setGestureInProgress } from '@/state/gesture';
import {
  AssetLoader,
  findKeyframeClip,
  fromSchemaValue,
  getActiveLocalization,
  getNodePropertySchema,
  normalizeKeyframeAnimationSet,
  resolveTrackTarget,
  SceneManager,
  VirtualCamera3D,
  type AudioTrack,
  type ClipTrack,
  type DialogueTrack,
  type EventTrack,
  type KeyAnchor,
  type KeyframeAnimationSet,
  type KeyframeClip,
  type KeyframeEasing,
  type KeyframeValue,
  type NodeBase,
  type PropertyDefinition,
  type PropertyKeyframe,
  type PropertyTrack,
  type ScriptComponent,
  type ShotTrack,
  type TrackValueType,
} from '@pix3/runtime';
import { OperationService, type OperationEvent } from '@/services/core/OperationService';
import { CommandDispatcher } from '@/services/core/CommandDispatcher';
import { IconService } from '@/services/editor/IconService';
import { UpdateLocaleEntryCommand } from '@/features/localization/UpdateLocaleEntryCommand';
import { PlayCutsceneCommand } from '@/features/scripts/PlayCommands';
import { HostService } from '@/host/HostService';
import { LocalizationEditorService } from '@/services/localization/LocalizationEditorService';
import { FlushService } from '@/services/project/FlushService';
import { AnimationTimelinePreviewService } from '@/services/animation/AnimationTimelinePreviewService';
import {
  ANIMATION_PLAYER_COMPONENT_TYPE,
  UPDATE_ANIMATION_CLIPS_OPERATION_ID,
  UpdateAnimationPlayerClipsOperation,
} from '@/features/animation-timeline/UpdateAnimationPlayerClipsOperation';
import { AddAnimationPlayerToSelectionCommand } from '@/features/animation-timeline/AddAnimationPlayerToSelectionCommand';
import {
  addAudioTrack,
  addClip,
  addDialogueTrack,
  addEventTrack,
  addPropertyTrack,
  addShotTrack,
  deleteClip,
  deleteKeys,
  duplicateClip,
  editAsPlayed,
  findTrack,
  followNearestLine,
  insertKey,
  keyAt,
  linesToFollow,
  moveKeys,
  newLineName,
  removeTrack,
  renameClip,
  renameLine,
  secondsOf,
  setClipDuration,
  setClipLoop,
  setKeyEasing,
  setKeyValue,
  setTrackEnabled,
  timelineOf,
  upsertAudioKey,
  upsertEventKey,
  upsertKey,
  KEY_TIME_EPSILON,
} from '@/features/animation-timeline/clip-edit-utils';
import {
  BASE_PX_PER_SECOND,
  clampZoom,
  formatTime,
  getRulerTicks,
  pxPerSecond,
  snapTime,
  timeToX,
  xToTime,
} from './timeline-geometry';
import { easingLabel } from './easing-curve';
import { buildLanePreview, keyLabel, PREVIEW_PAD } from './timeline-preview';
import { Waveforms, waveformPath } from './waveform';
import { DropdownPortal } from '@/ui/shared/dropdown-portal';
import { getDroppedAssetResourcePath, hasAssetDragData } from '@/ui/shared/asset-drag-drop';
import { renderEasingGrid } from '@/ui/shared/pix3-easing-picker';
import '@/ui/shared/pix3-panel';
import '@/ui/shared/pix3-toolbar';
import '@/ui/shared/pix3-toolbar-button';
import './animation-timeline-panel.ts.css';

const TRACK_LABEL_WIDTH = 260;
/** Fixed lane content height used by the preview SVG coordinate space (px). */
const LANE_PREVIEW_HEIGHT = 28;
const SUPPORTED_TRACK_TYPES: Record<string, TrackValueType> = {
  number: 'number',
  boolean: 'boolean',
  string: 'string',
  vector2: 'vector2',
  vector3: 'vector3',
  euler: 'euler',
  color: 'color',
};
const EXCLUDED_PROPERTIES = new Set(['id', 'name', 'type', 'groups', 'locked', 'initiallyVisible']);
const SNAP_STEPS = [0.01, 0.05, 0.1, 0.25, 0.5];
const TRACK_ICONS: Partial<Record<ClipTrack['kind'], string>> = {
  audio: 'volume-2',
  event: 'zap',
  dialogue: 'message-square',
  shot: 'video',
};
const AUDIO_EXTENSIONS = ['.mp3', '.ogg', '.wav'];

interface BoundPlayer {
  nodeId: string;
  nodeName: string;
  componentId: string;
}

interface KeyRef {
  trackId: string;
  time: number;
}

interface ClipboardKey {
  trackId: string;
  kind: ClipTrack['kind'];
  key: ClipTrack['keys'][number];
}

interface KeyClipboard {
  minTime: number;
  items: ClipboardKey[];
}

/** Rubber-band selection rectangle, in viewport (client) coordinates. */
interface MarqueeState {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  /** Shift/Ctrl held at press — add to the prior selection. */
  additive: boolean;
  base: KeyRef[];
  moved: boolean;
}

type OpenMenu =
  | { kind: 'key'; x: number; y: number; trackId: string; keyTime: number }
  | { kind: 'clip-actions'; anchorId: string }
  | { kind: 'add-track'; anchorId: string; stage: 'nodes' | 'props'; targetPath: string };

interface KeysDragState {
  pointerId: number;
  startClientX: number;
  previousSet: KeyframeAnimationSet;
  coalesceKey: string;
  /** Original key refs grouped by track, in selection order. */
  selection: KeyRef[];
  /** Time of the grabbed key (snapping anchor). */
  anchorTime: number;
  lastDelta: number;
  /** The write under way. */
  commit: Promise<void> | null;
  moved: boolean;
  /** The key was already the sole selection before this press (re-click). */
  reopenPopover: boolean;
  popoverTrackId: string;
  popoverKeyTime: number;
}

const timesByTrack = (selection: readonly KeyRef[]): Map<string, number[]> => {
  const byTrack = new Map<string, number[]>();
  for (const { trackId, time } of selection) {
    byTrack.set(trackId, [...(byTrack.get(trackId) ?? []), time]);
  }
  return byTrack;
};

let dragSessionCounter = 0;

/** Value-equality for keyframe values, tolerant of float noise on numbers/vectors. */
function keyframeValuesDiffer(a: KeyframeValue, b: KeyframeValue): boolean {
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) {
      return true;
    }
    return a.some((v, i) => Math.abs(Number(v) - Number(b[i])) > 1e-4);
  }
  if (typeof a === 'number' && typeof b === 'number') {
    return Math.abs(a - b) > 1e-4;
  }
  return a !== b;
}

@customElement('pix3-animation-timeline-panel')
export class AnimationTimelinePanel extends ComponentBase {
  @inject(SceneManager)
  private readonly sceneManager!: SceneManager;

  @inject(OperationService)
  private readonly operations!: OperationService;

  @inject(CommandDispatcher)
  private readonly commandDispatcher!: CommandDispatcher;

  @inject(IconService)
  private readonly iconService!: IconService;

  @inject(AnimationTimelinePreviewService)
  private readonly preview!: AnimationTimelinePreviewService;

  @inject(AssetLoader)
  private readonly assetLoader!: AssetLoader;

  @inject(LocalizationEditorService)
  private readonly localization!: LocalizationEditorService;

  @inject(HostService)
  private readonly host!: HostService;

  @inject(FlushService)
  private readonly flush!: FlushService;

  @state() private bound: BoundPlayer | null = null;
  @state() private animationSet: KeyframeAnimationSet | null = null;
  @state() private activeClipName: string | null = null;
  @state() private playhead = 0;
  @state() private zoom = 1;
  @state() private snapEnabled = true;
  @state() private snapStep = 0.1;
  @state() private selectedKeys: KeyRef[] = [];
  @state() private openMenu: OpenMenu | null = null;
  @state() private renameValue: string | null = null;
  @state() private previewPlaying = false;
  @state() private previewActive = false;
  @state() private hasSelection = false;
  @state() private hasScene = false;
  @state() private recording = false;
  @state() private marquee: MarqueeState | null = null;

  private readonly waveforms = new Waveforms(
    path => this.assetLoader.loadAudio(path),
    () => this.requestUpdate()
  );
  private readonly portal = new DropdownPortal({ minWidth: '14rem' });
  private keysDrag: KeysDragState | null = null;
  private keyClipboard: KeyClipboard | null = null;
  private scrubPointerId: number | null = null;
  private disposers: Array<() => void> = [];
  /** Last-known live value per property track, for autokey diffing. */
  private recordBaseline = new Map<string, KeyframeValue>();
  private autokeyInFlight = false;

  private readonly onWindowPointerDown = (event: PointerEvent): void => {
    if (!this.openMenu) {
      return;
    }
    // Let trigger buttons toggle the menu from their own click handler.
    const target = event.target as Element;
    if (this.portal.contains(target) || target.closest?.('[data-atl-menu-trigger]')) {
      return;
    }
    this.openMenu = null;
  };

  private readonly onWindowKeyDown = (event: KeyboardEvent): void => {
    if (event.key === 'Escape' && this.openMenu) {
      this.openMenu = null;
    }
  };

  connectedCallback(): void {
    super.connectedCallback();
    this.sync();
    this.disposers.push(subscribe(appState.selection, () => this.sync()));
    this.disposers.push(subscribe(appState.scenes, () => this.sync()));
    // The tables arrive after the scene, and a language or a recording changes when things happen.
    this.disposers.push(
      subscribe(appState.localization, () => {
        this.preview.refreshSession();
        this.waveforms.clear();
        this.requestUpdate();
      })
    );
    this.disposers.push(
      this.preview.subscribe(() => {
        this.previewPlaying = this.preview.isPlaying;
        this.previewActive = this.preview.isActive;
        if (this.preview.isActive) {
          this.playhead = this.preview.time;
        }
      })
    );
    this.disposers.push(this.operations.addListener(this.onAutokeyOperation));
    document.addEventListener('pointerdown', this.onWindowPointerDown, { capture: true });
    window.addEventListener('keydown', this.onWindowKeyDown);
  }

  disconnectedCallback(): void {
    for (const dispose of this.disposers) {
      dispose();
    }
    this.disposers = [];
    document.removeEventListener('pointerdown', this.onWindowPointerDown, { capture: true });
    window.removeEventListener('keydown', this.onWindowKeyDown);
    window.removeEventListener('pointermove', this.onMarqueePointerMove);
    window.removeEventListener('pointerup', this.onMarqueePointerUp);
    window.removeEventListener('pointercancel', this.onMarqueePointerUp);
    this.portal.close();
    this.preview.stopAndRestore();
    super.disconnectedCallback();
  }

  protected updated(changed: Map<string, unknown>): void {
    super.updated(changed);
    if (!changed.has('openMenu')) {
      return;
    }
    // The menu element is a single stable node rendered (hidden) inside the
    // panel; the portal moves it to document.body while a menu is open and
    // restores it on close. Lit keeps updating the same node in place, so
    // close + reopen on every menu change is safe.
    if (this.portal.isOpen()) {
      this.portal.close();
    }
    const menu = this.openMenu;
    if (!menu) {
      return;
    }
    const menuElement = this.querySelector('.atl-menu') as HTMLElement | null;
    if (!menuElement) {
      return;
    }
    if (menu.kind === 'key') {
      this.portal.openAt(menu.x, menu.y, menuElement);
    } else {
      const anchor = this.querySelector(`#${menu.anchorId}`) as HTMLElement | null;
      if (anchor) {
        this.portal.open(anchor, menuElement);
      } else {
        this.openMenu = null;
      }
    }
  }

  // ---------------------------------------------------------------------
  // Data binding
  // ---------------------------------------------------------------------

  /**
   * The clip as it plays: keys anchored to a line stand at the times they come to. On the tracks
   * that can be edited here (`isReadOnlyTrack` says which cannot) these are the authored times.
   */
  private get activeClip(): KeyframeClip | null {
    if (!this.animationSet || !this.activeClipName) {
      return null;
    }
    const clip = findKeyframeClip(this.animationSet, this.activeClipName);
    return clip && timelineOf(clip).clip;
  }

  private get hostNode(): NodeBase | null {
    if (!this.bound) {
      return null;
    }
    return this.sceneManager.getActiveSceneGraph()?.nodeMap.get(this.bound.nodeId) ?? null;
  }

  private sync(): void {
    const graph = this.sceneManager.getActiveSceneGraph();
    this.hasScene = Boolean(graph);
    const primaryId = appState.selection.primaryNodeId;
    this.hasSelection = Boolean(primaryId);

    let nextBound: BoundPlayer | null = null;
    if (graph && primaryId) {
      let node: NodeBase | null = graph.nodeMap.get(primaryId) ?? null;
      while (node) {
        const component = node.components?.find(c => c.type === ANIMATION_PLAYER_COMPONENT_TYPE) as
          | ScriptComponent
          | undefined;
        if (component) {
          nextBound = { nodeId: node.nodeId, nodeName: node.name, componentId: component.id };
          break;
        }
        node = node.parentNode;
      }
    }

    const boundChanged = nextBound?.componentId !== this.bound?.componentId;
    if (boundChanged && this.preview.isActive) {
      this.preview.stopAndRestore();
    }
    // Keep the panel bound to the last player when the selection moves away
    // from any player-owning subtree; rebinding happens as soon as another
    // player is selected. Losing the node entirely (deleted) clears below.
    if (nextBound) {
      this.bound = nextBound;
    } else if (this.bound && graph) {
      const stillExists = graph.nodeMap
        .get(this.bound.nodeId)
        ?.components?.some(c => c.id === this.bound?.componentId);
      if (!stillExists) {
        this.bound = null;
        this.preview.stopAndRestore();
      }
    } else if (!graph) {
      this.bound = null;
    }

    this.refreshAnimationSet();
  }

  private refreshAnimationSet(): void {
    const component = this.resolveComponent();
    if (!component) {
      this.animationSet = null;
      this.activeClipName = null;
      this.selectedKeys = [];
      return;
    }

    const set = normalizeKeyframeAnimationSet(component.config.animations);
    this.animationSet = set;

    if (!this.activeClipName || !findKeyframeClip(set, this.activeClipName)) {
      this.activeClipName = set.clips[0]?.name ?? null;
    }

    // Drop selection entries whose keys vanished.
    const clip = this.activeClip;
    if (clip) {
      this.selectedKeys = this.selectedKeys.filter(ref => {
        const track = findTrack(clip, ref.trackId);
        if (!track) {
          return false;
        }
        return (track.keys as Array<{ time: number }>).some(
          key => Math.abs(key.time - ref.time) < KEY_TIME_EPSILON
        );
      });
    } else {
      this.selectedKeys = [];
    }

    this.syncRecordBaseline(clip);
  }

  /**
   * Keep the autokey baseline in step with the clip's track set: seed newly
   * added tracks (never overwrite an existing baseline, so a pending edit still
   * diffs) and drop removed ones.
   */
  private syncRecordBaseline(clip: KeyframeClip | null): void {
    if (!this.recording) {
      return;
    }
    if (!clip) {
      this.recordBaseline.clear();
      return;
    }
    const liveIds = new Set<string>();
    for (const track of clip.tracks) {
      if (track.kind !== 'property') {
        continue;
      }
      liveIds.add(track.id);
      if (!this.recordBaseline.has(track.id)) {
        const value = this.captureTrackValue(track);
        if (value !== null) {
          this.recordBaseline.set(track.id, value);
        }
      }
    }
    for (const id of [...this.recordBaseline.keys()]) {
      if (!liveIds.has(id)) {
        this.recordBaseline.delete(id);
      }
    }
  }

  private resolveComponent(): ScriptComponent | null {
    const host = this.hostNode;
    if (!host || !this.bound) {
      return null;
    }
    return host.components.find(c => c.id === this.bound?.componentId) ?? null;
  }

  private async mutateClips(
    label: string,
    updater: (draft: KeyframeAnimationSet) => KeyframeAnimationSet | void,
    options?: { coalesceKey?: string; previousSet?: KeyframeAnimationSet }
  ): Promise<void> {
    const bound = this.bound;
    if (!bound) {
      return;
    }
    await this.operations.invokeAndPush(
      new UpdateAnimationPlayerClipsOperation({
        nodeId: bound.nodeId,
        componentId: bound.componentId,
        label,
        updater,
        previousSet: options?.previousSet,
      }),
      options?.coalesceKey ? { coalesceKey: options.coalesceKey } : {}
    );
  }

  /**
   * Edit the active clip by the times it is shown at ({@link editAsPlayed}). With `previousSet` the
   * edit starts from that set again (a drag: every step is one move from where it began).
   */
  private async editClip(
    label: string,
    edit: (clip: KeyframeClip) => void,
    options?: { coalesceKey?: string; previousSet?: KeyframeAnimationSet }
  ): Promise<void> {
    const clipName = this.activeClipName;
    if (!clipName) {
      return;
    }
    await this.mutateClips(
      label,
      draft => {
        const set = options?.previousSet ? structuredClone(options.previousSet) : draft;
        const clip = findKeyframeClip(set, clipName);
        if (clip) {
          editAsPlayed(clip, edit);
        }
        return set;
      },
      options
    );
  }

  /** How far a key may be moved: a clip that ends with a line has no end of its own. */
  private get lastKeyTime(): number {
    const clip = this.activeClip;
    return clip && !clip.end ? clip.duration : Number.POSITIVE_INFINITY;
  }

  // ---------------------------------------------------------------------
  // Preview / transport
  // ---------------------------------------------------------------------

  private ensurePreview(): boolean {
    const bound = this.bound;
    if (!bound || !this.activeClipName) {
      return false;
    }
    return this.preview.begin(bound.nodeId, bound.componentId, this.activeClipName);
  }

  private setPlayhead(time: number): void {
    const clip = this.activeClip;
    const clamped = Math.min(Math.max(0, time), clip?.duration ?? 0);
    this.playhead = clamped;
    if (this.ensurePreview()) {
      this.preview.setTime(clamped);
    }
  }

  private togglePlayback(): void {
    if (this.previewPlaying) {
      this.preview.pause();
      return;
    }
    if (this.ensurePreview()) {
      this.preview.setTime(this.playhead);
      this.preview.play();
    }
  }

  /** The clip as the game shows it: its own page, with everything before the playhead done. */
  private onPlayInGame(): void {
    const { bound, activeClipName: clip } = this;
    if (!bound || !clip) {
      return;
    }
    this.preview.stopAndRestore();
    void this.commandDispatcher.execute(
      new PlayCutsceneCommand(
        { host: this.host, flush: this.flush },
        { node: bound.nodeId, clip, from: Number(this.playhead.toFixed(3)) }
      )
    );
  }

  private stopPlayback(): void {
    this.preview.stopAndRestore();
  }

  // ---------------------------------------------------------------------
  // Toolbar actions
  // ---------------------------------------------------------------------

  private onClipSelectChange(event: Event): void {
    const value = (event.target as HTMLSelectElement).value;
    if (this.preview.isActive) {
      this.preview.stopAndRestore();
    }
    this.activeClipName = value;
    this.selectedKeys = [];
    this.playhead = 0;
  }

  private async onCreateClip(): Promise<void> {
    let createdName = '';
    await this.mutateClips('Create animation clip', draft => {
      createdName = addClip(draft).name;
    });
    if (createdName) {
      this.activeClipName = createdName;
    }
    this.openMenu = null;
  }

  private async onDuplicateClip(): Promise<void> {
    const name = this.activeClipName;
    if (!name) {
      return;
    }
    let createdName = '';
    await this.mutateClips('Duplicate animation clip', draft => {
      createdName = duplicateClip(draft, name)?.name ?? '';
    });
    if (createdName) {
      this.activeClipName = createdName;
    }
    this.openMenu = null;
  }

  private async onDeleteClip(): Promise<void> {
    const name = this.activeClipName;
    if (!name) {
      return;
    }
    if (this.preview.isActive) {
      this.preview.stopAndRestore();
    }
    await this.mutateClips(`Delete animation clip ${name}`, draft => {
      deleteClip(draft, name);
    });
    this.openMenu = null;
  }

  private onStartRename(): void {
    this.renameValue = this.activeClipName ?? '';
    this.openMenu = null;
  }

  private async onCommitRename(): Promise<void> {
    const oldName = this.activeClipName;
    const newName = this.renameValue?.trim() ?? '';
    this.renameValue = null;
    if (!oldName || newName.length === 0 || newName === oldName) {
      return;
    }
    let renamed = false;
    await this.mutateClips(`Rename animation clip to ${newName}`, draft => {
      renamed = renameClip(draft, oldName, newName);
    });
    if (renamed) {
      this.activeClipName = newName;
    }
  }

  private async onDurationChange(event: Event): Promise<void> {
    const value = Number((event.target as HTMLInputElement).value);
    const clipName = this.activeClipName;
    if (!clipName || !Number.isFinite(value)) {
      return;
    }
    await this.editClip('Set clip duration', clip => {
      setClipDuration(clip, value);
    });
  }

  private async onToggleLoop(): Promise<void> {
    const clipName = this.activeClipName;
    const clip = this.activeClip;
    if (!clipName || !clip) {
      return;
    }
    const nextLoop = !clip.loop;
    await this.editClip(nextLoop ? 'Enable clip loop' : 'Disable clip loop', draft =>
      setClipLoop(draft, nextLoop)
    );
  }

  private onZoom(delta: number): void {
    this.zoom = clampZoom(delta === 0 ? 1 : this.zoom * (delta > 0 ? 1.25 : 0.8));
  }

  /** Fit the whole clip into the visible lane area. */
  private onFitToView(): void {
    const clip = this.activeClip;
    if (!clip) {
      return;
    }
    const scroll = this.querySelector('.atl-scroll') as HTMLElement | null;
    const available = (scroll?.clientWidth ?? 0) - TRACK_LABEL_WIDTH - 48;
    if (available <= 0) {
      return;
    }
    this.zoom = clampZoom(available / (clip.duration * BASE_PX_PER_SECOND));
    if (scroll) {
      scroll.scrollLeft = 0;
    }
  }

  /** Snap the playhead to the previous/next keyframe across all tracks (dir: -1 | 1). */
  private onJumpToKeyframe(dir: -1 | 1): void {
    const clip = this.activeClip;
    if (!clip) {
      return;
    }
    const times = new Set<number>([0, clip.duration]);
    for (const track of clip.tracks) {
      for (const key of track.keys as Array<{ time: number }>) {
        times.add(key.time);
      }
    }
    const sorted = [...times].sort((a, b) => a - b);
    const current = this.playhead;
    const target =
      dir < 0
        ? [...sorted].reverse().find(t => t < current - KEY_TIME_EPSILON)
        : sorted.find(t => t > current + KEY_TIME_EPSILON);
    if (target !== undefined) {
      this.setPlayhead(target);
    }
  }

  private async onAddKeyAtPlayhead(): Promise<void> {
    const clip = this.activeClip;
    const clipName = this.activeClipName;
    if (!clip || !clipName) {
      return;
    }
    // Honor the first selected PROPERTY track (audio keys can be first in the
    // selection via box-select); otherwise fall back to the first property track.
    const selectedPropertyTrackId = this.selectedKeys
      .map(ref => findTrack(clip, ref.trackId))
      .find(track => track?.kind === 'property')?.id;
    const trackId = selectedPropertyTrackId ?? this.firstPropertyTrackId(clip);
    if (!trackId) {
      return;
    }
    const track = findTrack(clip, trackId);
    if (!track || track.kind !== 'property') {
      return;
    }
    const time = snapTime(this.playhead, this.snapStep, this.snapEnabled);
    const value = this.captureTrackValue(track);
    if (value === null) {
      return;
    }
    await this.editClip('Add keyframe', draft => {
      const draftTrack = findTrack(draft, trackId);
      if (draftTrack?.kind === 'property') {
        upsertKey(draftTrack, time, value);
      }
    });
    this.selectedKeys = [{ trackId, time }];
  }

  private async onDeleteSelectedKeys(): Promise<void> {
    const clipName = this.activeClipName;
    if (!clipName || this.selectedKeys.length === 0) {
      return;
    }
    const selection = [...this.selectedKeys];
    await this.editClip('Delete keyframes', clip => {
      for (const [trackId, times] of timesByTrack(selection)) {
        const track = findTrack(clip, trackId);
        if (track) {
          deleteKeys(track, times);
        }
      }
    });
    this.selectedKeys = [];
  }

  /**
   * The easing shared by the current property-key selection, or null when the
   * selection is empty or mixed (the picker then shows its placeholder).
   */
  private get selectionEasing(): KeyframeEasing | null {
    const clip = this.activeClip;
    if (!clip) {
      return null;
    }
    let result: KeyframeEasing | null = null;
    for (const ref of this.selectedKeys) {
      const track = findTrack(clip, ref.trackId);
      if (!track || track.kind !== 'property') {
        continue;
      }
      const key = track.keys.find(k => Math.abs(k.time - ref.time) < KEY_TIME_EPSILON);
      if (!key) {
        continue;
      }
      if (result === null) {
        result = key.easing;
      } else if (result !== key.easing) {
        return null;
      }
    }
    return result;
  }

  private async applyEasingToSelection(easing: KeyframeEasing): Promise<void> {
    const clipName = this.activeClipName;
    if (!clipName || this.selectedKeys.length === 0) {
      return;
    }
    const selection = [...this.selectedKeys];
    await this.editClip('Set keyframe easing', clip => {
      for (const ref of selection) {
        const track = findTrack(clip, ref.trackId);
        if (track && track.kind === 'property') {
          setKeyEasing(track, ref.time, easing);
        }
      }
    });
  }

  private async onAddPlayerClick(): Promise<void> {
    await this.commandDispatcher.execute(new AddAnimationPlayerToSelectionCommand());
  }

  private onAddTrackClick(): void {
    this.openMenu =
      this.openMenu?.kind === 'add-track'
        ? null
        : {
            kind: 'add-track',
            anchorId: 'atl-add-track-trigger',
            stage: 'nodes',
            targetPath: '',
          };
  }

  // ---------------------------------------------------------------------
  // Autokey (record) — Godot-style: pose the node, get a keyframe
  // ---------------------------------------------------------------------

  private onToggleRecording(): void {
    this.recording = !this.recording;
    if (this.recording) {
      // Park on the current pose so only real edits register as changes, then
      // snapshot the authored baseline to diff future edits against.
      if (this.preview.isActive) {
        this.preview.stopAndRestore();
      }
      this.captureRecordBaseline();
    } else {
      this.recordBaseline.clear();
    }
  }

  /** Snapshot each property track's current live value as the diff baseline. */
  private captureRecordBaseline(): void {
    this.recordBaseline.clear();
    const clip = this.activeClip;
    if (!clip) {
      return;
    }
    for (const track of clip.tracks) {
      if (track.kind !== 'property') {
        continue;
      }
      const value = this.captureTrackValue(track);
      if (value !== null) {
        this.recordBaseline.set(track.id, value);
      }
    }
  }

  private readonly onAutokeyOperation = (event: OperationEvent): void => {
    if (!this.recording || this.autokeyInFlight || !this.bound) {
      return;
    }
    if (event.type !== 'operation:completed' || !event.didMutate) {
      return;
    }
    // Ignore our own clip edits (they update the baseline directly) and pure
    // selection changes; every other mutation may have re-posed a tracked node.
    if (
      event.metadata.id === UPDATE_ANIMATION_CLIPS_OPERATION_ID ||
      event.metadata.id === 'scene.select-object'
    ) {
      return;
    }
    void this.recordChangedTracks();
  };

  /**
   * Compare each property track's live value against the baseline; insert a
   * keyframe at the playhead for every track the user actually changed. The
   * preview restores authored values before any edit performs (see
   * AnimationTimelinePreviewService), so untouched tracks stay equal to their
   * baseline and only the edited ones key.
   */
  private async recordChangedTracks(): Promise<void> {
    const clip = this.activeClip;
    const clipName = this.activeClipName;
    if (!clip || !clipName) {
      return;
    }
    const time = snapTime(this.playhead, this.snapStep, this.snapEnabled);
    const changes: Array<{ trackId: string; value: KeyframeValue }> = [];
    for (const track of clip.tracks) {
      if (track.kind !== 'property') {
        continue;
      }
      const live = this.captureTrackValue(track);
      if (live === null) {
        continue;
      }
      const baseline = this.recordBaseline.get(track.id);
      if (baseline === undefined) {
        // Track added after recording started: seed the baseline, don't key.
        this.recordBaseline.set(track.id, live);
        continue;
      }
      if (!keyframeValuesDiffer(live, baseline)) {
        continue;
      }
      changes.push({ trackId: track.id, value: live });
      this.recordBaseline.set(track.id, live);
    }
    if (changes.length === 0) {
      return;
    }
    this.autokeyInFlight = true;
    try {
      await this.editClip(
        'Record keyframe',
        draft => {
          for (const change of changes) {
            const track = findTrack(draft, change.trackId);
            if (track && track.kind === 'property') {
              upsertKey(track, time, change.value);
            }
          }
        },
        { coalesceKey: `animtl:autokey:${this.bound?.componentId}:${clipName}:${time.toFixed(4)}` }
      );
    } finally {
      this.autokeyInFlight = false;
    }
    this.selectedKeys = changes.map(c => ({ trackId: c.trackId, time }));
  }

  /**
   * The node's current live value for the track's property — a real "record"
   * capture. Adding a keyframe stores wherever the user posed the node (via the
   * gizmo/inspector), NOT the value the existing curve would interpolate to, so
   * "pose the node → add key" records the new pose. While scrubbing, the live
   * value already equals the sampled pose, so keying on the curve still works.
   */
  private captureTrackValue(track: PropertyTrack): KeyframeValue | null {
    const host = this.hostNode;
    if (!host) {
      return null;
    }
    const target = resolveTrackTarget(host, track.targetPath);
    if (!target) {
      return null;
    }
    const propDef = getNodePropertySchema(target).properties.find(p => p.name === track.property);
    if (!propDef) {
      return null;
    }
    return fromSchemaValue(track.valueType, propDef.getValue(target));
  }

  private firstPropertyTrackId(clip: KeyframeClip): string | null {
    return clip.tracks.find(track => track.kind === 'property')?.id ?? null;
  }

  // ---------------------------------------------------------------------
  // Ruler scrub + keyframe drag
  // ---------------------------------------------------------------------

  private laneTimeFromClientX(clientX: number, lane: HTMLElement): number {
    const rect = lane.getBoundingClientRect();
    return xToTime(clientX - rect.left, this.zoom);
  }

  /** setPointerCapture throws for inactive pointer ids (e.g. synthetic events). */
  private capturePointer(element: HTMLElement, pointerId: number): void {
    try {
      element.setPointerCapture(pointerId);
    } catch {
      // Dragging still works while the pointer stays over the element.
    }
  }

  private onRulerPointerDown(event: PointerEvent): void {
    const ruler = event.currentTarget as HTMLElement;
    this.capturePointer(ruler, event.pointerId);
    this.scrubPointerId = event.pointerId;
    this.setPlayhead(
      snapTime(this.laneTimeFromClientX(event.clientX, ruler), this.snapStep, this.snapEnabled)
    );
  }

  private onRulerPointerMove(event: PointerEvent): void {
    if (this.scrubPointerId !== event.pointerId) {
      return;
    }
    const ruler = event.currentTarget as HTMLElement;
    this.setPlayhead(
      snapTime(this.laneTimeFromClientX(event.clientX, ruler), this.snapStep, this.snapEnabled)
    );
  }

  private onRulerPointerUp(event: PointerEvent): void {
    if (this.scrubPointerId === event.pointerId) {
      this.scrubPointerId = null;
    }
  }

  private onKeyPointerDown(event: PointerEvent, track: ClipTrack, keyTime: number): void {
    event.stopPropagation();
    if (event.button !== 0) {
      return;
    }

    const ref: KeyRef = { trackId: track.id, time: keyTime };
    const isSelected = this.isKeySelected(ref);
    // Re-clicking the sole selected key opens its property popover on pointerup
    // (unless it turns into a drag) — a fast check/tweak affordance.
    const reopenPopover = isSelected && !event.shiftKey && this.selectedKeys.length === 1;
    if (event.shiftKey) {
      this.selectedKeys = isSelected
        ? this.selectedKeys.filter(k => !this.sameKey(k, ref))
        : [...this.selectedKeys, ref];
    } else if (!isSelected) {
      this.selectedKeys = [ref];
    }

    if (!this.animationSet || !this.activeClipName || this.selectedKeys.length === 0) {
      return;
    }

    dragSessionCounter += 1;
    const element = event.currentTarget as HTMLElement;
    this.capturePointer(element, event.pointerId);
    this.keysDrag = {
      pointerId: event.pointerId,
      startClientX: event.clientX,
      previousSet: structuredClone(this.animationSet),
      coalesceKey: `animtl:${this.bound?.componentId}:${this.activeClipName}:drag-${dragSessionCounter}`,
      selection: this.selectedKeys.map(k => ({ ...k })),
      anchorTime: keyTime,
      lastDelta: 0,
      commit: null,
      moved: false,
      reopenPopover,
      popoverTrackId: track.id,
      popoverKeyTime: keyTime,
    };
    // Every move commits a coalesced operation: the idle flush waits for the release.
    setGestureInProgress(true);
  }

  private onKeyPointerMove(event: PointerEvent): void {
    const drag = this.keysDrag;
    if (!drag || drag.pointerId !== event.pointerId) {
      return;
    }
    const rawDelta = (event.clientX - drag.startClientX) / pxPerSecond(this.zoom);
    // Snap the grabbed key's destination, apply the same delta to the rest.
    const snappedAnchor = snapTime(drag.anchorTime + rawDelta, this.snapStep, this.snapEnabled);
    const delta = snappedAnchor - drag.anchorTime;
    if (Math.abs(delta - drag.lastDelta) < KEY_TIME_EPSILON) {
      return;
    }
    drag.moved = true;
    drag.lastDelta = delta;
    void this.commitKeysDrag(drag);
  }

  private onKeyPointerUp(event: PointerEvent): void {
    const drag = this.keysDrag;
    if (!drag || drag.pointerId !== event.pointerId) {
      return;
    }
    this.keysDrag = null;
    setGestureInProgress(false);
    if (drag.moved) {
      // Selection follows the moved keys — clamp to the clip like moveKeys does,
      // so an over-drag past the clip end doesn't desync (and drop) the selection.
      const maxTime = this.lastKeyTime;
      this.selectedKeys = drag.selection.map(ref => ({
        trackId: ref.trackId,
        time: Math.min(Math.max(0, ref.time + drag.lastDelta), maxTime),
      }));
      if (event.altKey) {
        const dropped = this.selectedKeys;
        void (drag.commit ?? Promise.resolve()).then(() => {
          this.selectedKeys = dropped;
          return this.followNearest();
        });
      }
      return;
    }
    if (drag.reopenPopover) {
      this.openMenu = {
        kind: 'key',
        x: event.clientX,
        y: event.clientY,
        trackId: drag.popoverTrackId,
        keyTime: drag.popoverKeyTime,
      };
    }
  }

  /** Bring the clip to the drag's last position; while a step is being written, one more follows it. */
  private commitKeysDrag(drag: KeysDragState): Promise<void> {
    const step = async (): Promise<void> => {
      const lastTime = this.lastKeyTime;
      const { componentId } = this.bound ?? {};
      const clipName = this.activeClipName;
      for (let delta = Number.NaN; delta !== drag.lastDelta; ) {
        // Another clip was picked while the last step was being written.
        if (this.bound?.componentId !== componentId || this.activeClipName !== clipName) return;
        delta = drag.lastDelta;
        await this.editClip(
          'Move keyframes',
          clip => {
            for (const [trackId, times] of timesByTrack(drag.selection)) {
              const track = findTrack(clip, trackId);
              if (track) {
                moveKeys(track, times, delta, lastTime);
              }
            }
          },
          { coalesceKey: drag.coalesceKey, previousSet: drag.previousSet }
        );
      }
    };
    drag.commit ??= step().finally(() => {
      drag.commit = null;
    });
    return drag.commit;
  }

  /** Let the selected keys go along with the nearest line, from where they are. */
  private async followNearest(): Promise<void> {
    const selection = [...this.selectedKeys];
    await this.editClip('Follow a line', clip => {
      for (const ref of selection) {
        const track = findTrack(clip, ref.trackId);
        const key = track && keyAt(track, ref.time);
        if (key) {
          followNearestLine(clip, key);
        }
      }
    });
  }

  private onLaneDoubleClick(event: MouseEvent, track: ClipTrack): void {
    const lane = event.currentTarget as HTMLElement;
    void this.insertKeyAtLane(track, event.clientX, lane);
  }

  /** Godot-style: right-click an empty spot on a property/event lane to insert a key. */
  private onLaneContextMenu(event: MouseEvent, track: ClipTrack): void {
    if (track.kind === 'audio') {
      return;
    }
    event.preventDefault();
    const lane = event.currentTarget as HTMLElement;
    void this.insertKeyAtLane(track, event.clientX, lane);
  }

  private async insertKeyAtLane(
    track: ClipTrack,
    clientX: number,
    lane: HTMLElement
  ): Promise<void> {
    const clipName = this.activeClipName;
    if (!clipName) {
      return;
    }
    const time = snapTime(this.laneTimeFromClientX(clientX, lane), this.snapStep, this.snapEnabled);

    if (track.kind === 'event') {
      await this.editClip('Add event keyframe', clip => {
        const draftTrack = findTrack(clip, track.id);
        if (draftTrack && draftTrack.kind === 'event') {
          upsertEventKey(draftTrack, time, 'event');
        }
      });
      this.selectedKeys = [{ trackId: track.id, time }];
      return;
    }

    if (track.kind === 'dialogue' || track.kind === 'shot') {
      await this.insertStoryKey(track, time, clientX, lane);
      return;
    }

    if (track.kind !== 'property') {
      return;
    }
    const value = this.captureTrackValue(track);
    if (value === null) {
      return;
    }
    await this.editClip('Add keyframe', clip => {
      const draftTrack = findTrack(clip, track.id);
      if (draftTrack && draftTrack.kind === 'property') {
        upsertKey(draftTrack, time, value);
      }
    });
    this.selectedKeys = [{ trackId: track.id, time }];
  }

  /**
   * A new line or shot goes along with the nearest line from the start, and its menu opens: what is
   * said, or which camera looks, is still to be chosen.
   */
  private async insertStoryKey(
    track: DialogueTrack | ShotTrack,
    time: number,
    clientX: number,
    lane: HTMLElement
  ): Promise<void> {
    const cameras = this.collectCameraPaths();
    const shown = track.kind === 'shot' ? track.keys.filter(key => key.time <= time).at(-1) : null;
    const camera = cameras.find(path => path !== shown?.camera);
    if (track.kind === 'shot' && !camera) {
      return;
    }
    const written = this.localization.getAllKeys();
    await this.editClip(track.kind === 'shot' ? 'Add shot' : 'Add line', clip => {
      const draft = findTrack(clip, track.id);
      const key =
        draft?.kind === 'shot'
          ? { time, camera: camera ?? '', blend: 0 }
          : { time, line: newLineName(clip, line => written.includes(line)), speaker: '' };
      if (draft) {
        insertKey(draft, key as (typeof draft)['keys'][number]);
        followNearestLine(clip, key);
      }
    });
    this.selectedKeys = [{ trackId: track.id, time }];
    const y = lane.getBoundingClientRect().bottom;
    this.openMenu = { kind: 'key', x: clientX, y, trackId: track.id, keyTime: time };
  }

  /** Paths of the virtual cameras below the player: what a shot can look through. */
  private collectCameraPaths(): string[] {
    const host = this.hostNode;
    return host
      ? this.collectTargetEntries(host)
          .filter(({ path }) => resolveTrackTarget(host, path) instanceof VirtualCamera3D)
          .map(({ path }) => path)
      : [];
  }

  // ---------------------------------------------------------------------
  // Rubber-band (box) selection
  // ---------------------------------------------------------------------

  private onLanePointerDown(event: PointerEvent): void {
    // Keys stop propagation on their own pointerdown, so reaching here means an
    // empty spot on the lane — start a marquee (and scrub-select).
    if (event.button !== 0) {
      return;
    }
    const additive = event.shiftKey || event.ctrlKey || event.metaKey;
    this.marquee = {
      x0: event.clientX,
      y0: event.clientY,
      x1: event.clientX,
      y1: event.clientY,
      additive,
      base: additive ? [...this.selectedKeys] : [],
      moved: false,
    };
    if (!additive) {
      this.selectedKeys = [];
    }
    window.addEventListener('pointermove', this.onMarqueePointerMove);
    window.addEventListener('pointerup', this.onMarqueePointerUp);
    window.addEventListener('pointercancel', this.onMarqueePointerUp);
  }

  private readonly onMarqueePointerMove = (event: PointerEvent): void => {
    const marquee = this.marquee;
    if (!marquee) {
      return;
    }
    // Self-heal: a button-less move means we missed the pointerup (released
    // outside the window, or a native drag started). End the marquee rather
    // than silently rewriting the selection on plain hover.
    if (event.buttons === 0) {
      this.endMarquee();
      return;
    }
    this.marquee = { ...marquee, x1: event.clientX, y1: event.clientY, moved: true };
    this.updateMarqueeSelection();
  };

  private readonly onMarqueePointerUp = (): void => {
    this.endMarquee();
  };

  private endMarquee(): void {
    window.removeEventListener('pointermove', this.onMarqueePointerMove);
    window.removeEventListener('pointerup', this.onMarqueePointerUp);
    window.removeEventListener('pointercancel', this.onMarqueePointerUp);
    this.marquee = null;
  }

  private updateMarqueeSelection(): void {
    const marquee = this.marquee;
    if (!marquee) {
      return;
    }
    const left = Math.min(marquee.x0, marquee.x1);
    const right = Math.max(marquee.x0, marquee.x1);
    const top = Math.min(marquee.y0, marquee.y1);
    const bottom = Math.max(marquee.y0, marquee.y1);
    const hits: KeyRef[] = [];
    this.querySelectorAll('.atl-key').forEach(element => {
      const rect = element.getBoundingClientRect();
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      if (cx < left || cx > right || cy < top || cy > bottom) {
        return;
      }
      const el = element as HTMLElement;
      const trackId = el.dataset.trackId;
      const time = Number(el.dataset.keyTime);
      if (trackId && Number.isFinite(time)) {
        hits.push({ trackId, time });
      }
    });
    const merged = [...marquee.base];
    for (const hit of hits) {
      if (!merged.some(ref => this.sameKey(ref, hit))) {
        merged.push(hit);
      }
    }
    this.selectedKeys = merged;
  }

  // ---------------------------------------------------------------------
  // Keyframe clipboard (copy / cut / paste / duplicate)
  // ---------------------------------------------------------------------

  private collectSelectedKeyData(): KeyClipboard | null {
    const clip = this.activeClip;
    if (!clip || this.selectedKeys.length === 0) {
      return null;
    }
    const items: ClipboardKey[] = [];
    for (const { trackId, time } of this.selectedKeys) {
      const track = findTrack(clip, trackId);
      const key = track && keyAt(track, time);
      if (key) {
        items.push({ trackId, kind: track.kind, key: structuredClone(key) });
      }
    }
    return items.length > 0
      ? { minTime: Math.min(...items.map(item => item.key.time)), items }
      : null;
  }

  /** The copies stand at their own times, whatever the originals went along with. */
  private async pasteKeyData(data: KeyClipboard, targetTime: number): Promise<void> {
    const pasted: KeyRef[] = [];
    await this.editClip('Paste keyframes', clip => {
      for (const { trackId, kind, key } of data.items) {
        const track = findTrack(clip, trackId);
        if (track?.kind !== kind) {
          continue;
        }
        const { anchor: _anchor, ...copy } = structuredClone(key);
        const time = Math.max(0, key.time + targetTime - data.minTime);
        insertKey(track, { ...copy, time } as typeof key);
        pasted.push({ trackId, time });
      }
    });
    if (pasted.length > 0) {
      this.selectedKeys = pasted;
    }
  }

  private onCopyKeys(): void {
    const data = this.collectSelectedKeyData();
    if (data) {
      this.keyClipboard = data;
    }
  }

  private onCutKeys(): void {
    const data = this.collectSelectedKeyData();
    if (data) {
      this.keyClipboard = data;
      void this.onDeleteSelectedKeys();
    }
  }

  private onPasteKeys(): void {
    if (this.keyClipboard) {
      void this.pasteKeyData(
        this.keyClipboard,
        snapTime(this.playhead, this.snapStep, this.snapEnabled)
      );
    }
  }

  private onDuplicateKeys(): void {
    const data = this.collectSelectedKeyData();
    if (data) {
      void this.pasteKeyData(data, snapTime(this.playhead, this.snapStep, this.snapEnabled));
    }
  }

  private onKeyContextMenu(event: MouseEvent, track: ClipTrack, keyTime: number): void {
    event.preventDefault();
    event.stopPropagation();
    const ref: KeyRef = { trackId: track.id, time: keyTime };
    if (!this.isKeySelected(ref)) {
      this.selectedKeys = [ref];
    }
    this.openMenu = { kind: 'key', x: event.clientX, y: event.clientY, trackId: track.id, keyTime };
  }

  // ---------------------------------------------------------------------
  // Audio drag & drop
  // ---------------------------------------------------------------------

  private onLaneDragOver(event: DragEvent, track: ClipTrack): void {
    if (track.kind !== 'audio' || !event.dataTransfer || !hasAssetDragData(event.dataTransfer)) {
      return;
    }
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
  }

  private async onLaneDrop(event: DragEvent, track: ClipTrack): Promise<void> {
    if (track.kind !== 'audio' || !event.dataTransfer) {
      return;
    }
    const resourcePath = getDroppedAssetResourcePath(event.dataTransfer);
    if (!resourcePath || !AUDIO_EXTENSIONS.some(ext => resourcePath.toLowerCase().endsWith(ext))) {
      return;
    }
    event.preventDefault();
    const lane = event.currentTarget as HTMLElement;
    const time = snapTime(
      this.laneTimeFromClientX(event.clientX, lane),
      this.snapStep,
      this.snapEnabled
    );
    const clipName = this.activeClipName;
    if (!clipName) {
      return;
    }
    await this.editClip('Add audio keyframe', clip => {
      const draftTrack = findTrack(clip, track.id);
      if (draftTrack && draftTrack.kind === 'audio') {
        upsertAudioKey(draftTrack, time, resourcePath);
      }
    });
  }

  // ---------------------------------------------------------------------
  // Track management
  // ---------------------------------------------------------------------

  private async onToggleTrackEnabled(track: ClipTrack, event: Event): Promise<void> {
    const enabled = (event.target as HTMLInputElement).checked;
    const clipName = this.activeClipName;
    if (!clipName) {
      return;
    }
    await this.editClip(enabled ? 'Enable track' : 'Mute track', clip => {
      setTrackEnabled(clip, track.id, enabled);
    });
  }

  private async onRemoveTrack(track: ClipTrack): Promise<void> {
    const clipName = this.activeClipName;
    if (!clipName) {
      return;
    }
    await this.editClip('Remove track', clip => {
      removeTrack(clip, track.id);
    });
  }

  private async onAddPropertyTrack(targetPath: string, propDef: PropertyDefinition): Promise<void> {
    const clipName = this.activeClipName;
    const host = this.hostNode;
    if (!clipName || !host) {
      return;
    }
    const valueType = SUPPORTED_TRACK_TYPES[propDef.type];
    if (!valueType) {
      return;
    }
    const target = resolveTrackTarget(host, targetPath);
    const initialValue = target
      ? (fromSchemaValue(valueType, propDef.getValue(target)) ?? undefined)
      : undefined;

    await this.editClip(`Add track ${propDef.name}`, clip => {
      addPropertyTrack(clip, { targetPath, property: propDef.name, valueType, initialValue });
    });
    this.openMenu = null;
  }

  private async onAddTrack(name: string, add: (clip: KeyframeClip) => ClipTrack): Promise<void> {
    await this.editClip(`Add ${name} track`, clip => {
      add(clip);
    });
    this.openMenu = null;
  }

  // ---------------------------------------------------------------------
  // Key context menu actions
  // ---------------------------------------------------------------------

  private contextKey(): { track: ClipTrack; time: number } | null {
    const menu = this.openMenu;
    const clip = this.activeClip;
    if (!menu || menu.kind !== 'key' || !clip) {
      return null;
    }
    const track = findTrack(clip, menu.trackId);
    if (!track) {
      return null;
    }
    return { track, time: menu.keyTime };
  }

  private async onContextSetEasing(easing: KeyframeEasing): Promise<void> {
    const ctx = this.contextKey();
    const clipName = this.activeClipName;
    if (!ctx || !clipName || ctx.track.kind !== 'property') {
      return;
    }
    await this.editClip('Set keyframe easing', clip => {
      const track = findTrack(clip, ctx.track.id);
      if (track && track.kind === 'property') {
        setKeyEasing(track, ctx.time, easing);
      }
    });
    // Keep the menu open so the value editor stays reachable after picking.
  }

  private async onContextSetValue(value: KeyframeValue): Promise<void> {
    const ctx = this.contextKey();
    const clipName = this.activeClipName;
    if (!ctx || !clipName || ctx.track.kind !== 'property') {
      return;
    }
    await this.editClip('Set keyframe value', clip => {
      const track = findTrack(clip, ctx.track.id);
      if (track && track.kind === 'property') {
        setKeyValue(track, ctx.time, value);
      }
    });
  }

  private async onContextSetAudio(pathOrVolume: { path?: string; volume?: number }): Promise<void> {
    const ctx = this.contextKey();
    const clipName = this.activeClipName;
    if (!ctx || !clipName || ctx.track.kind !== 'audio') {
      return;
    }
    const existing = ctx.track.keys.find(k => Math.abs(k.time - ctx.time) < KEY_TIME_EPSILON);
    if (!existing) {
      return;
    }
    const path = pathOrVolume.path ?? existing.audioPath;
    const volume = pathOrVolume.volume ?? existing.volume;
    await this.editClip('Edit audio keyframe', clip => {
      const track = findTrack(clip, ctx.track.id);
      if (track && track.kind === 'audio') {
        upsertAudioKey(track, ctx.time, path, volume);
      }
    });
  }

  private async onContextSetEvent(patch: { signal?: string; args?: string }): Promise<void> {
    const ctx = this.contextKey();
    const clipName = this.activeClipName;
    if (!ctx || !clipName || ctx.track.kind !== 'event') {
      return;
    }
    const existing = ctx.track.keys.find(k => Math.abs(k.time - ctx.time) < KEY_TIME_EPSILON);
    if (!existing) {
      return;
    }
    const signal = patch.signal ?? existing.signal;
    const args = patch.args ?? existing.args;
    await this.editClip('Edit event keyframe', clip => {
      const track = findTrack(clip, ctx.track.id);
      if (track && track.kind === 'event') {
        upsertEventKey(track, ctx.time, signal, args);
      }
    });
  }

  /** Edit the key the menu is open on; the menu follows it to another time. */
  private async editContextKey(
    label: string,
    edit: (key: ClipTrack['keys'][number], clip: KeyframeClip) => void
  ): Promise<void> {
    const ctx = this.contextKey();
    if (!ctx) {
      return;
    }
    let time = ctx.time;
    await this.editClip(label, clip => {
      const track = findTrack(clip, ctx.track.id);
      const key = track && keyAt(track, ctx.time);
      if (key) {
        edit(key, clip);
        time = key.time;
      }
    });
    if (time !== ctx.time && this.openMenu?.kind === 'key') {
      this.openMenu = { ...this.openMenu, keyTime: time };
      this.selectedKeys = [{ trackId: ctx.track.id, time }];
    }
  }

  /** `edge:line` of the select, or '' for a time of its own. */
  private onContextFollow(value: string): void {
    const at = value.indexOf(':');
    void this.editContextKey(value ? 'Follow a line' : 'Unfollow the line', key => {
      if (value) {
        const edge = value.slice(0, at) as KeyAnchor['edge'];
        key.anchor = { line: value.slice(at + 1), edge, offset: 0 };
      } else {
        delete key.anchor;
      }
    });
  }

  private onContextOffset(offset: number): void {
    if (!Number.isFinite(offset)) {
      return;
    }
    void this.editContextKey('Move keyframe', key => {
      key.time = Math.max(0, key.time + offset - (key.anchor?.offset ?? 0));
    });
  }

  /** Another line key: what goes along with the line stays with it, at the same offset. */
  private async onContextLine(to: string): Promise<void> {
    const clipName = this.activeClipName;
    const ctx = this.contextKey();
    const line = to.trim();
    if (!clipName || !ctx || !line) {
      return;
    }
    await this.mutateClips('Change line', draft => {
      const clip = findKeyframeClip(draft, clipName);
      if (clip) {
        renameLine(clip, ctx.track.id, ctx.time, line);
      }
    });
  }

  private onContextText(line: string, value: string): void {
    const locale = this.localization.getPreviewLocale();
    void this.commandDispatcher.execute(new UpdateLocaleEntryCommand({ locale, key: line, value }));
  }

  private onContextDuplicateAtPlayhead(): void {
    const ctx = this.contextKey();
    if (!ctx) {
      return;
    }
    this.selectedKeys = [{ trackId: ctx.track.id, time: ctx.time }];
    this.onDuplicateKeys();
    this.openMenu = null;
  }

  private async onContextDeleteKey(): Promise<void> {
    const ctx = this.contextKey();
    const clipName = this.activeClipName;
    if (!ctx || !clipName) {
      return;
    }
    await this.editClip('Delete keyframe', clip => {
      const track = findTrack(clip, ctx.track.id);
      if (track) {
        deleteKeys(track, [ctx.time]);
      }
    });
    this.openMenu = null;
  }

  // ---------------------------------------------------------------------
  // Panel-local keyboard shortcuts
  // ---------------------------------------------------------------------

  private onPanelKeyDown(event: KeyboardEvent): void {
    const target = event.target as HTMLElement;
    if (
      target instanceof HTMLInputElement ||
      target instanceof HTMLSelectElement ||
      target instanceof HTMLTextAreaElement ||
      target.isContentEditable
    ) {
      return;
    }

    // Clipboard shortcuts — handle before the plain-key switch. Unhandled
    // Ctrl/Cmd combos (undo/redo…) bubble to the global keybindings.
    if (event.ctrlKey || event.metaKey) {
      switch (event.key.toLowerCase()) {
        case 'c':
          event.preventDefault();
          event.stopPropagation();
          this.onCopyKeys();
          break;
        case 'x':
          event.preventDefault();
          event.stopPropagation();
          this.onCutKeys();
          break;
        case 'v':
          event.preventDefault();
          event.stopPropagation();
          this.onPasteKeys();
          break;
        case 'd':
          event.preventDefault();
          event.stopPropagation();
          this.onDuplicateKeys();
          break;
      }
      return;
    }

    switch (event.key) {
      case ' ':
        event.preventDefault();
        this.togglePlayback();
        break;
      case 'k':
      case 'K':
        event.preventDefault();
        void this.onAddKeyAtPlayhead();
        break;
      case 'Delete':
      case 'Backspace':
        event.preventDefault();
        void this.onDeleteSelectedKeys();
        break;
      case 'ArrowLeft':
      case 'ArrowRight': {
        event.preventDefault();
        // Alt+Arrow leaps the playhead between keyframes.
        if (event.altKey) {
          this.onJumpToKeyframe(event.key === 'ArrowLeft' ? -1 : 1);
          break;
        }
        const step = this.snapStep * (event.shiftKey ? 5 : 1);
        const delta = event.key === 'ArrowLeft' ? -step : step;
        if (this.selectedKeys.length > 0) {
          void this.nudgeSelectedKeys(delta);
        } else {
          this.setPlayhead(this.playhead + delta);
        }
        break;
      }
      case 'Home':
        event.preventDefault();
        this.setPlayhead(0);
        break;
      case 'End':
        event.preventDefault();
        this.setPlayhead(this.activeClip?.duration ?? 0);
        break;
    }
  }

  private async nudgeSelectedKeys(delta: number): Promise<void> {
    const clipName = this.activeClipName;
    if (!clipName || this.selectedKeys.length === 0) {
      return;
    }
    const lastTime = this.lastKeyTime;
    const selection = [...this.selectedKeys];
    await this.editClip('Nudge keyframes', clip => {
      for (const [trackId, times] of timesByTrack(selection)) {
        const track = findTrack(clip, trackId);
        if (track) {
          moveKeys(track, times, delta, lastTime);
        }
      }
    });
    this.selectedKeys = selection.map(ref => ({
      trackId: ref.trackId,
      time: Math.min(Math.max(0, ref.time + delta), lastTime),
    }));
  }

  private isKeySelected(ref: KeyRef): boolean {
    return this.selectedKeys.some(k => this.sameKey(k, ref));
  }

  private sameKey(a: KeyRef, b: KeyRef): boolean {
    return a.trackId === b.trackId && Math.abs(a.time - b.time) < KEY_TIME_EPSILON;
  }

  // ---------------------------------------------------------------------
  // Rendering
  // ---------------------------------------------------------------------

  protected render() {
    return html`
      <pix3-panel
        panel-description="Animate node properties with keyframes, tweens, and sounds."
        actions-label="Animation timeline controls"
      >
        ${this.bound ? html`<span slot="subtitle">${this.bound.nodeName}</span>` : null}
        ${this.renderToolbar()}
        <div class="atl-root" tabindex="0" @keydown=${this.onPanelKeyDown}>
          ${this.renderBody()}${this.renderMenu()}${this.renderMarquee()}
        </div>
      </pix3-panel>
    `;
  }

  private renderMarquee() {
    const marquee = this.marquee;
    if (!marquee || !marquee.moved) {
      return null;
    }
    const left = Math.min(marquee.x0, marquee.x1);
    const top = Math.min(marquee.y0, marquee.y1);
    const width = Math.abs(marquee.x1 - marquee.x0);
    const height = Math.abs(marquee.y1 - marquee.y0);
    return html`<div
      class="atl-marquee"
      style="left: ${left}px; top: ${top}px; width: ${width}px; height: ${height}px;"
    ></div>`;
  }

  private renderToolbar() {
    const clip = this.activeClip;
    const set = this.animationSet;
    const hasClip = Boolean(clip);
    const selectionHasPropertyKeys = this.selectedKeysOnPropertyTracks().length > 0;

    return html`
      <pix3-toolbar slot="toolbar" variant="panel" label="Animation timeline controls">
        ${this.renameValue !== null
          ? html`
              <input
                class="atl-input atl-input--rename"
                .value=${this.renameValue}
                aria-label="Clip name"
                @input=${(e: Event) => {
                  this.renameValue = (e.target as HTMLInputElement).value;
                }}
                @keydown=${(e: KeyboardEvent) => {
                  if (e.key === 'Enter') {
                    void this.onCommitRename();
                  } else if (e.key === 'Escape') {
                    this.renameValue = null;
                  }
                }}
                @blur=${() => void this.onCommitRename()}
              />
            `
          : html`
              <select
                class="atl-select atl-select--clip"
                aria-label="Animation clip"
                ?disabled=${!set || set.clips.length === 0}
                @change=${this.onClipSelectChange}
              >
                ${(set?.clips ?? []).map(
                  c =>
                    html`<option value=${c.name} ?selected=${c.name === this.activeClipName}>
                      ${c.name}
                    </option>`
                )}
              </select>
            `}
        <pix3-toolbar-button
          id="atl-clip-actions-trigger"
          data-atl-menu-trigger
          icon="more-vertical"
          iconOnly
          aria-label="Clip actions"
          tooltip="Clip actions — new, rename, duplicate, delete"
          ?disabled=${!this.bound}
          @click=${() => {
            this.openMenu =
              this.openMenu?.kind === 'clip-actions'
                ? null
                : { kind: 'clip-actions', anchorId: 'atl-clip-actions-trigger' };
          }}
        ></pix3-toolbar-button>
        <span class="atl-toolbar-separator"></span>
        <pix3-toolbar-button
          icon="key-prev"
          iconOnly
          aria-label="Previous keyframe"
          tooltip="Previous keyframe (Alt+Left)"
          ?disabled=${!hasClip}
          @click=${() => this.onJumpToKeyframe(-1)}
        ></pix3-toolbar-button>
        <pix3-toolbar-button
          icon=${this.previewPlaying ? 'pause' : 'play'}
          iconOnly
          aria-label=${this.previewPlaying ? 'Pause preview' : 'Play preview'}
          tooltip=${this.previewPlaying ? 'Pause (Space)' : 'Play from playhead (Space)'}
          ?disabled=${!hasClip}
          @click=${() => this.togglePlayback()}
        ></pix3-toolbar-button>
        <pix3-toolbar-button
          icon="key-next"
          iconOnly
          aria-label="Next keyframe"
          tooltip="Next keyframe (Alt+Right)"
          ?disabled=${!hasClip}
          @click=${() => this.onJumpToKeyframe(1)}
        ></pix3-toolbar-button>
        <pix3-toolbar-button
          icon="stop"
          iconOnly
          aria-label="Stop preview and restore scene"
          tooltip="Stop and reset to the authored pose"
          ?disabled=${!this.previewActive}
          @click=${() => this.stopPlayback()}
        ></pix3-toolbar-button>
        <pix3-toolbar-button
          icon="external-link"
          iconOnly
          aria-label="Play in the game from the playhead"
          tooltip="Play in the game from the playhead"
          ?disabled=${!hasClip}
          @click=${() => this.onPlayInGame()}
        ></pix3-toolbar-button>
        <pix3-toolbar-button
          class="atl-record"
          icon="circle"
          iconOnly
          aria-label=${this.recording
            ? 'Autokey on: moving the node records keyframes'
            : 'Autokey off: enable to record keyframes as you pose the node'}
          tooltip=${this.recording
            ? 'Auto-key ON — posing the node records keyframes'
            : 'Auto-key — record keyframes as you pose the node'}
          ?toggled=${this.recording}
          ?disabled=${!hasClip}
          @click=${() => this.onToggleRecording()}
        ></pix3-toolbar-button>
        <span class="atl-time-readout" title="Playhead time">${formatTime(this.playhead)}</span>
        <span class="atl-toolbar-separator"></span>
        <label class="atl-field">
          <span>Length</span>
          <input
            class="atl-input atl-input--duration"
            type="number"
            min="0.01"
            step="0.1"
            .value=${clip ? String(Number(clip.duration.toFixed(3))) : ''}
            ?disabled=${!hasClip}
            aria-label="Clip duration in seconds"
            title=${clip?.end
              ? `The clip ends with its line "${clip.end.line}"; another length is another pause after it`
              : 'Clip length in seconds'}
            @change=${this.onDurationChange}
          />
        </label>
        <pix3-toolbar-button
          icon="repeat"
          iconOnly
          aria-label="Loop clip"
          tooltip="Loop clip playback"
          ?toggled=${clip?.loop ?? false}
          ?disabled=${!hasClip}
          @click=${() => void this.onToggleLoop()}
        ></pix3-toolbar-button>
        <span class="atl-toolbar-separator"></span>
        <pix3-toolbar-button
          icon="snap"
          iconOnly
          aria-label="Snap keys to grid"
          tooltip="Snap keyframes & playhead to the step"
          ?toggled=${this.snapEnabled}
          @click=${() => {
            this.snapEnabled = !this.snapEnabled;
          }}
        ></pix3-toolbar-button>
        <select
          class="atl-select atl-select--snap"
          aria-label="Snap step in seconds"
          title="Snap step (seconds)"
          ?disabled=${!this.snapEnabled}
          @change=${(e: Event) => {
            this.snapStep = Number((e.target as HTMLSelectElement).value);
          }}
        >
          ${SNAP_STEPS.map(
            step =>
              html`<option value=${String(step)} ?selected=${step === this.snapStep}>
                ${step}s
              </option>`
          )}
        </select>
        <span class="atl-toolbar-separator"></span>
        <pix3-toolbar-button
          icon="zoom-out"
          iconOnly
          aria-label="Zoom out"
          tooltip="Zoom out"
          @click=${() => this.onZoom(-1)}
        ></pix3-toolbar-button>
        <pix3-toolbar-button
          icon="zoom-default"
          iconOnly
          aria-label="Reset zoom"
          tooltip="Reset zoom to 100%"
          @click=${() => this.onZoom(0)}
        ></pix3-toolbar-button>
        <pix3-toolbar-button
          icon="maximize-2"
          iconOnly
          aria-label="Fit clip to view"
          tooltip="Fit clip to view"
          ?disabled=${!hasClip}
          @click=${() => this.onFitToView()}
        ></pix3-toolbar-button>
        <pix3-toolbar-button
          icon="zoom-in"
          iconOnly
          aria-label="Zoom in"
          tooltip="Zoom in"
          @click=${() => this.onZoom(1)}
        ></pix3-toolbar-button>
        <span class="atl-toolbar-separator"></span>
        <pix3-toolbar-button
          icon="key-add"
          iconOnly
          aria-label="Add keyframe at playhead"
          tooltip="Add keyframe at playhead (K)"
          ?disabled=${!hasClip}
          @click=${() => void this.onAddKeyAtPlayhead()}
        ></pix3-toolbar-button>
        <pix3-toolbar-button
          icon="trash-2"
          iconOnly
          aria-label="Delete selected keyframes"
          tooltip="Delete selected keyframes (Del)"
          ?disabled=${this.selectedKeys.length === 0}
          @click=${() => void this.onDeleteSelectedKeys()}
        ></pix3-toolbar-button>
        <pix3-easing-picker
          class="atl-easing-picker"
          .value=${this.selectionEasing}
          ?disabled=${!selectionHasPropertyKeys}
          placeholder="Easing…"
          tooltip="Easing of the segment to the next key"
          @easing-change=${(e: CustomEvent<{ easing: KeyframeEasing }>) =>
            void this.applyEasingToSelection(e.detail.easing)}
        ></pix3-easing-picker>
      </pix3-toolbar>
    `;
  }

  private selectedKeysOnPropertyTracks(): KeyRef[] {
    const clip = this.activeClip;
    if (!clip) {
      return [];
    }
    return this.selectedKeys.filter(ref => {
      const track = findTrack(clip, ref.trackId);
      return track?.kind === 'property';
    });
  }

  private renderBody() {
    if (!this.hasScene) {
      return html`<p class="atl-placeholder">Open a scene to edit animations.</p>`;
    }
    if (!this.bound) {
      if (!this.hasSelection) {
        return html`<p class="atl-placeholder">
          Select a node to animate. The timeline binds to the node's AnimationPlayer component.
        </p>`;
      }
      return html`
        <div class="atl-placeholder">
          <p>The selected node has no AnimationPlayer component.</p>
          <button
            type="button"
            class="atl-primary-button"
            @click=${() => void this.onAddPlayerClick()}
          >
            Add AnimationPlayer
          </button>
        </div>
      `;
    }

    const clip = this.activeClip;
    if (!clip) {
      return html`
        <div class="atl-placeholder">
          <p>No animation clips yet.</p>
          <button type="button" class="atl-primary-button" @click=${() => void this.onCreateClip()}>
            Create clip
          </button>
        </div>
      `;
    }

    return this.renderTimeline(clip);
  }

  private renderTimeline(clip: KeyframeClip) {
    const lastKeyTime = clip.tracks.reduce((max, track) => {
      const keys = track.keys as Array<{ time: number }>;
      return keys.length > 0 ? Math.max(max, keys[keys.length - 1].time) : max;
    }, 0);
    const endTime = Math.max(clip.duration, lastKeyTime) + 0.25;
    const laneWidth = timeToX(endTime, this.zoom) + 40;
    const ticks = getRulerTicks(endTime, this.zoom);
    const playheadX = timeToX(this.playhead, this.zoom);
    const durationX = timeToX(clip.duration, this.zoom);
    const host = this.hostNode;

    return html`
      <div class="atl-scroll">
        <div class="atl-grid" style="grid-template-columns: ${TRACK_LABEL_WIDTH}px ${laneWidth}px;">
          <div class="atl-corner">
            <button
              type="button"
              id="atl-add-track-trigger"
              class="atl-add-track"
              data-atl-menu-trigger
              aria-haspopup="menu"
              aria-expanded=${this.openMenu?.kind === 'add-track' ? 'true' : 'false'}
              @click=${() => this.onAddTrackClick()}
            >
              <span class="atl-add-track-icon">${this.iconService.getIcon('plus', 14)}</span>
              <span>Add Track</span>
            </button>
          </div>
          <div
            class="atl-ruler"
            style="width: ${laneWidth}px;"
            @pointerdown=${this.onRulerPointerDown}
            @pointermove=${this.onRulerPointerMove}
            @pointerup=${this.onRulerPointerUp}
            @pointercancel=${this.onRulerPointerUp}
          >
            <div class="atl-ruler-overflow" style="left: ${durationX}px;"></div>
            ${ticks.map(
              tick => html`
                <span
                  class="atl-tick ${tick.major ? 'atl-tick--major' : ''}"
                  style="left: ${timeToX(tick.time, this.zoom)}px;"
                ></span>
                ${tick.label !== null
                  ? html`<span
                      class="atl-tick-label"
                      style="left: ${timeToX(tick.time, this.zoom) + 3}px;"
                      >${tick.label}</span
                    >`
                  : null}
              `
            )}
            <span class="atl-duration-marker" style="left: ${durationX}px;" title="Clip end"></span>
            <span class="atl-playhead-handle" style="left: ${playheadX}px;"></span>
          </div>
          ${clip.tracks.map(track => this.renderTrackRow(track, clip, laneWidth, endTime, host))}
          ${clip.tracks.length === 0
            ? html`
                <div class="atl-track-label atl-track-label--empty">No tracks</div>
                <div class="atl-lane atl-lane--empty" style="width: ${laneWidth}px;">
                  <span class="atl-lane-hint">Use “Add Track” to animate a property.</span>
                </div>
              `
            : null}
          <div class="atl-playhead" style="left: ${TRACK_LABEL_WIDTH + playheadX}px;"></div>
        </div>
      </div>
    `;
  }

  private renderTrackRow(
    track: ClipTrack,
    clip: KeyframeClip,
    laneWidth: number,
    endTime: number,
    host: NodeBase | null
  ) {
    const isAudio = track.kind === 'audio';
    const isEvent = track.kind === 'event';
    const label =
      track.kind === 'property'
        ? `${track.targetPath || '(self)'} · ${track.property}`
        : track.name;
    const icon = TRACK_ICONS[track.kind];
    const missingTarget =
      host && (track.kind === 'property' || track.kind === 'event')
        ? resolveTrackTarget(host, track.targetPath) === null
        : false;

    return html`
      <div class="atl-track-label ${track.enabled ? '' : 'atl-track-label--muted'}">
        <input
          type="checkbox"
          class="atl-track-toggle"
          .checked=${track.enabled}
          aria-label="Track enabled"
          title="Enable / mute track"
          @change=${(e: Event) => void this.onToggleTrackEnabled(track, e)}
        />
        ${icon
          ? html`<span class="atl-track-icon">${this.iconService.getIcon(icon, 14)}</span>`
          : null}
        <span class="atl-track-name" title=${label}>${label}</span>
        ${missingTarget
          ? html`<span class="atl-track-warning" title="Target node not found">
              ${this.iconService.getIcon('alert-triangle', 14)}
            </span>`
          : null}
        <button
          type="button"
          class="atl-track-remove"
          aria-label="Remove track"
          title="Remove track"
          @click=${() => void this.onRemoveTrack(track)}
        >
          ${this.iconService.getIcon('x', 14)}
        </button>
      </div>
      <div
        class="atl-lane ${isAudio ? 'atl-lane--audio' : ''} ${isEvent ? 'atl-lane--event' : ''}"
        style="width: ${laneWidth}px;"
        @pointerdown=${(e: PointerEvent) => this.onLanePointerDown(e)}
        @dblclick=${(e: MouseEvent) => this.onLaneDoubleClick(e, track)}
        @contextmenu=${(e: MouseEvent) => this.onLaneContextMenu(e, track)}
        @dragover=${(e: DragEvent) => this.onLaneDragOver(e, track)}
        @drop=${(e: DragEvent) => void this.onLaneDrop(e, track)}
      >
        ${this.renderSounds(track, laneWidth)}${this.renderLanePreview(track, laneWidth, endTime)}
        <span
          class="atl-lane-overflow"
          style="left: ${timeToX(clip.duration, this.zoom)}px;"
        ></span>
        ${(track.keys as Array<{ time: number }>).map(key => this.renderKey(track, key))}
      </div>
    `;
  }

  /** How long the lines and the sounds of a track last, and the shape of their recordings. */
  private renderSounds(track: ClipTrack, laneWidth: number) {
    if (track.kind !== 'dialogue' && track.kind !== 'audio') {
      return null;
    }
    const sounds = (track.keys as (DialogueTrack | AudioTrack)['keys'][number][]).map(key => {
      const file = 'line' in key ? getActiveLocalization()?.trVoice(key.line)?.file : key.audioPath;
      const wave = file ? this.waveforms.get(file) : null;
      return { key, wave, seconds: 'line' in key ? secondsOf(key.line) : (wave?.seconds ?? 0) };
    });
    return html`<svg
      class="atl-lane-preview"
      width=${laneWidth}
      height=${LANE_PREVIEW_HEIGHT}
      viewBox="0 0 ${laneWidth} ${LANE_PREVIEW_HEIGHT}"
    >
      ${sounds.map(({ key, wave, seconds }) => {
        const x = timeToX(key.time, this.zoom);
        return svg`<g class="atl-sound" transform="translate(${x} 0)">
          <rect width=${seconds * pxPerSecond(this.zoom)} height=${LANE_PREVIEW_HEIGHT} rx="3"></rect>
          ${
            wave
              ? svg`<path d=${waveformPath(wave, wave.seconds * pxPerSecond(this.zoom), LANE_PREVIEW_HEIGHT)}></path>`
              : null
          }
        </g>`;
      })}
    </svg>`;
  }

  /**
   * The in-lane preview drawn behind the keys: value curves (number / vector /
   * boolean), a color ramp, or text chips (string / audio filename). Uses the
   * same `timeToX` mapping as the keys so it lines up exactly.
   */
  private renderLanePreview(track: ClipTrack, laneWidth: number, endTime: number) {
    const preview = buildLanePreview(track, this.zoom, LANE_PREVIEW_HEIGHT, endTime);
    if (preview.kind === 'none') {
      return null;
    }
    if (preview.kind === 'text') {
      return html`<div class="atl-lane-text" style="width: ${laneWidth}px;">
        ${preview.segments.map(
          seg =>
            html`<span
              class="atl-lane-text__chip"
              style="left: ${seg.x}px; max-width: ${Math.max(24, seg.width - 6)}px;"
              >${seg.text}</span
            >`
        )}
      </div>`;
    }

    const inner = LANE_PREVIEW_HEIGHT - 2 * PREVIEW_PAD;
    return html`<svg
      class="atl-lane-preview"
      width=${laneWidth}
      height=${LANE_PREVIEW_HEIGHT}
      viewBox="0 0 ${laneWidth} ${LANE_PREVIEW_HEIGHT}"
    >
      ${preview.kind === 'color'
        ? svg`
            <defs>
              ${preview.segments.map(
                seg => svg`<linearGradient id=${seg.id} x1="0" y1="0" x2="1" y2="0">
                  ${seg.stops.map(
                    stop => svg`<stop offset=${stop.offset} stop-color=${stop.color}></stop>`
                  )}
                </linearGradient>`
              )}
            </defs>
            ${preview.segments.map(
              seg => svg`<rect
                x=${seg.x0}
                y=${PREVIEW_PAD}
                width=${Math.max(0, seg.x1 - seg.x0)}
                height=${inner}
                rx="2"
                fill=${`url(#${seg.id})`}
              ></rect>`
            )}`
        : preview.paths.map(
            path => svg`<polyline
              points=${path.points}
              fill="none"
              stroke=${path.color}
              stroke-width=${path.width}
              stroke-linejoin="round"
              stroke-linecap="round"
              vector-effect="non-scaling-stroke"
              opacity="0.85"
            ></polyline>`
          )}
    </svg>`;
  }

  private renderKey(track: ClipTrack, key: { time: number; anchor?: KeyAnchor }) {
    const isAudio = track.kind === 'audio';
    const isEvent = track.kind === 'event';
    const selected = this.isKeySelected({ trackId: track.id, time: key.time });
    const easing = track.kind === 'property' ? (key as PropertyKeyframe).easing : null;
    // Encode interpolation in the glyph (After Effects idiom): filled diamond =
    // eased, hollow diamond = linear, square = step.
    const easingClass =
      easing === 'step' ? 'atl-key--step' : easing === 'linear' ? 'atl-key--linear' : '';
    const follows = key.anchor
      ? ` · ${key.anchor.offset} s after the ${key.anchor.edge} of “${key.anchor.line}”`
      : '';
    const title = `${formatTime(key.time)} · ${easing ? easingLabel(easing) : keyLabel(track, key)}${follows}`;

    return html`
      <button
        type="button"
        class="atl-key ${isAudio ? 'atl-key--audio' : ''} ${isEvent
          ? 'atl-key--event'
          : ''} ${key.anchor ? 'atl-key--follows' : ''} ${easingClass} ${selected
          ? 'atl-key--selected'
          : ''}"
        style="left: ${timeToX(key.time, this.zoom)}px;"
        data-track-id=${track.id}
        data-key-time=${key.time}
        title=${title}
        aria-label=${title}
        @pointerdown=${(e: PointerEvent) => this.onKeyPointerDown(e, track, key.time)}
        @pointermove=${this.onKeyPointerMove}
        @pointerup=${this.onKeyPointerUp}
        @pointercancel=${this.onKeyPointerUp}
        @contextmenu=${(e: MouseEvent) => this.onKeyContextMenu(e, track, key.time)}
        @dblclick=${(e: Event) => e.stopPropagation()}
      ></button>
    `;
  }

  // ---------------------------------------------------------------------
  // Menus (portal-rendered)
  // ---------------------------------------------------------------------

  /**
   * Always renders the same (single, stable) `.atl-menu` element so the
   * dropdown portal can move it to document.body and back without fighting
   * Lit over node ownership. It stays hidden while inline in the panel;
   * portal CSS makes it visible.
   */
  private renderMenu() {
    const menu = this.openMenu;
    let content: unknown = null;
    if (menu) {
      if (menu.kind === 'clip-actions') {
        content = this.renderClipActionsMenu();
      } else if (menu.kind === 'add-track') {
        content = this.renderAddTrackMenu(menu);
      } else {
        content = this.renderKeyContextMenu();
      }
    }
    return html`
      <div class="atl-menu" role="menu" @click=${(e: Event) => e.stopPropagation()}>${content}</div>
    `;
  }

  private renderClipActionsMenu() {
    return html`
      <button type="button" role="menuitem" @click=${() => void this.onCreateClip()}>
        New Clip
      </button>
      <button
        type="button"
        role="menuitem"
        ?disabled=${!this.activeClipName}
        @click=${() => this.onStartRename()}
      >
        Rename Clip
      </button>
      <button
        type="button"
        role="menuitem"
        ?disabled=${!this.activeClipName}
        @click=${() => void this.onDuplicateClip()}
      >
        Duplicate Clip
      </button>
      <button
        type="button"
        role="menuitem"
        class="atl-menu-danger"
        ?disabled=${!this.activeClipName}
        @click=${() => void this.onDeleteClip()}
      >
        Delete Clip
      </button>
    `;
  }

  private renderAddTrackMenu(menu: Extract<OpenMenu, { kind: 'add-track' }>) {
    const host = this.hostNode;
    if (!host) {
      return null;
    }

    if (menu.stage === 'nodes') {
      const entries = this.collectTargetEntries(host);
      return html`
        ${(
          [
            ['Dialogue', 'message-square', addDialogueTrack],
            ['Shot', 'video', addShotTrack],
            ['Audio', 'volume-2', addAudioTrack],
            ['Event', 'zap', addEventTrack],
          ] as const
        ).map(
          ([name, icon, add]) => html`
            <button
              type="button"
              role="menuitem"
              @click=${() => void this.onAddTrack(name.toLowerCase(), clip => add(clip))}
            >
              ${this.iconService.getIcon(icon, 14)} ${name} Track
            </button>
          `
        )}
        <div class="atl-menu-separator"></div>
        <div class="atl-menu-heading">Animate node property…</div>
        ${entries.map(
          entry => html`
            <button
              type="button"
              role="menuitem"
              style="padding-left: ${0.75 + entry.depth * 0.9}rem;"
              @click=${() => {
                this.openMenu = { ...menu, stage: 'props', targetPath: entry.path };
              }}
            >
              ${entry.label}
              ${entry.ambiguous
                ? html`<span
                    class="atl-track-warning"
                    title="Duplicate sibling name — path resolves to the first match"
                  >
                    ${this.iconService.getIcon('alert-triangle', 12)}
                  </span>`
                : null}
            </button>
          `
        )}
      `;
    }

    const target = resolveTrackTarget(host, menu.targetPath);
    const clip = this.activeClip;
    if (!target || !clip) {
      return null;
    }
    const props = this.collectAnimatableProperties(target, menu.targetPath, clip);
    return html`
      <button
        type="button"
        role="menuitem"
        class="atl-menu-back"
        @click=${() => {
          this.openMenu = { ...menu, stage: 'nodes', targetPath: '' };
        }}
      >
        ← ${menu.targetPath || '(self)'}
      </button>
      <div class="atl-menu-separator"></div>
      ${props.length > 0
        ? props.map(
            prop => html`
              <button
                type="button"
                role="menuitem"
                @click=${() => void this.onAddPropertyTrack(menu.targetPath, prop)}
              >
                ${prop.ui?.label ?? prop.name}
                <span class="atl-menu-hint">${prop.type}</span>
              </button>
            `
          )
        : html`<div class="atl-menu-heading">No animatable properties left</div>`}
    `;
  }

  private renderKeyContextMenu() {
    const ctx = this.contextKey();
    if (!ctx) {
      return null;
    }
    const isProperty = ctx.track.kind === 'property';
    const isEvent = ctx.track.kind === 'event';
    const propertyKey = isProperty
      ? (ctx.track as PropertyTrack).keys.find(k => Math.abs(k.time - ctx.time) < KEY_TIME_EPSILON)
      : undefined;
    const eventKey = isEvent
      ? (ctx.track as EventTrack).keys.find(k => Math.abs(k.time - ctx.time) < KEY_TIME_EPSILON)
      : undefined;
    const key = keyAt(ctx.track, ctx.time);
    const audioKey =
      ctx.track.kind === 'audio'
        ? (ctx.track as AudioTrack).keys.find(k => Math.abs(k.time - ctx.time) < KEY_TIME_EPSILON)
        : undefined;

    return html`
      ${isProperty && propertyKey
        ? html`
            <div class="atl-menu-heading">Easing (segment to next key)</div>
            <div class="atl-menu-easing">
              ${renderEasingGrid({
                value: propertyKey.easing,
                onSelect: easing => void this.onContextSetEasing(easing),
              })}
            </div>
            <div class="atl-menu-heading">Value</div>
            ${this.renderKeyValueEditor(ctx.track as PropertyTrack, propertyKey)}
            <div class="atl-menu-separator"></div>
          `
        : null}
      ${audioKey
        ? html`
            <div class="atl-menu-heading">Volume</div>
            <input
              class="atl-input atl-menu-input"
              type="number"
              min="0"
              max="1"
              step="0.05"
              .value=${String(audioKey.volume)}
              aria-label="Audio key volume"
              @change=${(e: Event) =>
                void this.onContextSetAudio({
                  volume: Number((e.target as HTMLInputElement).value),
                })}
            />
            <div class="atl-menu-separator"></div>
          `
        : null}
      ${eventKey
        ? html`
            <div class="atl-menu-heading">Signal</div>
            <input
              class="atl-input atl-menu-input"
              type="text"
              placeholder="signal name"
              .value=${eventKey.signal}
              aria-label="Event signal name"
              @change=${(e: Event) =>
                void this.onContextSetEvent({ signal: (e.target as HTMLInputElement).value })}
            />
            <div class="atl-menu-heading">Args (JSON)</div>
            <input
              class="atl-input atl-menu-input"
              type="text"
              placeholder='e.g. 42 or ["a", 1]'
              .value=${eventKey.args}
              aria-label="Event arguments"
              @change=${(e: Event) =>
                void this.onContextSetEvent({ args: (e.target as HTMLInputElement).value })}
            />
            <div class="atl-menu-separator"></div>
          `
        : null}
      ${ctx.track.kind === 'dialogue' && key
        ? this.renderLineEditor(key as DialogueTrack['keys'][number])
        : null}
      ${ctx.track.kind === 'shot' && key
        ? this.renderShotEditor(key as ShotTrack['keys'][number])
        : null}
      ${key ? this.renderFollowEditor(key) : null}
      ${ctx.track.kind === 'dialogue'
        ? null
        : html`<button
            type="button"
            role="menuitem"
            @click=${() => this.onContextDuplicateAtPlayhead()}
          >
            Duplicate at Playhead
          </button>`}
      <button
        type="button"
        role="menuitem"
        class="atl-menu-danger"
        @click=${() => void this.onContextDeleteKey()}
      >
        Delete Keyframe
      </button>
    `;
  }

  private renderLineEditor({ line, speaker }: DialogueTrack['keys'][number]) {
    const localized = this.localization.isActive();
    const locale = this.localization.getPreviewLocale();
    const voice = getActiveLocalization()?.trVoice(line);
    const speakers = this.localization
      .getAllKeys()
      .filter(key => key.startsWith('cast.'))
      .map(key => key.slice('cast.'.length));
    return html`
      ${localized
        ? html`
            <div class="atl-menu-heading">Text (${locale})</div>
            <textarea
              class="atl-input atl-menu-input"
              rows="2"
              .value=${this.localization.getEntry(locale, line)}
              aria-label="What is said"
              @change=${(e: Event) =>
                this.onContextText(line, (e.target as HTMLTextAreaElement).value)}
            ></textarea>
          `
        : null}
      <div class="atl-menu-heading">${localized ? 'Line key' : 'Text'}</div>
      <input
        class="atl-input atl-menu-input"
        type="text"
        .value=${line}
        aria-label=${localized ? 'Line key' : 'What is said'}
        @change=${(e: Event) => void this.onContextLine((e.target as HTMLInputElement).value)}
      />
      <div class="atl-menu-heading">Speaker</div>
      <input
        class="atl-input atl-menu-input"
        type="text"
        list="atl-speakers"
        placeholder="nobody (a narrator)"
        .value=${speaker}
        aria-label="Speaker"
        @change=${(e: Event) => {
          const value = (e.target as HTMLInputElement).value.trim();
          void this.editContextKey('Change speaker', key => Object.assign(key, { speaker: value }));
        }}
      />
      <datalist id="atl-speakers">
        ${speakers.map(name => html`<option value=${name}></option>`)}
      </datalist>
      <div class="atl-menu-heading">
        ${voice
          ? `Recording ${voice.seconds.toFixed(2)} s`
          : `No recording: ${secondsOf(line).toFixed(1)} s to read`}
      </div>
      <div class="atl-menu-separator"></div>
    `;
  }

  private renderShotEditor({ camera, blend }: ShotTrack['keys'][number]) {
    const cameras = this.collectCameraPaths();
    return html`
      <div class="atl-menu-heading">Camera</div>
      <select
        class="atl-select atl-menu-input"
        aria-label="Camera of the shot"
        @change=${(e: Event) => {
          const value = (e.target as HTMLSelectElement).value;
          void this.editContextKey('Change camera', key => Object.assign(key, { camera: value }));
        }}
      >
        ${[...new Set([camera, ...cameras])].map(
          path =>
            html`<option value=${path} ?selected=${path === camera}>
              ${path}${cameras.includes(path) ? '' : ' (not found)'}
            </option>`
        )}
      </select>
      <div class="atl-menu-heading">Move there, seconds (0 is a cut)</div>
      <input
        class="atl-input atl-menu-input"
        type="number"
        min="0"
        step="0.1"
        .value=${String(blend)}
        aria-label="Seconds of the move to the camera"
        @change=${(e: Event) => {
          const value = Math.max(0, Number((e.target as HTMLInputElement).value) || 0);
          void this.editContextKey('Change shot move', key => Object.assign(key, { blend: value }));
        }}
      />
      <div class="atl-menu-separator"></div>
    `;
  }

  /** Which moment of a line the key goes along with, and how long after it. */
  private renderFollowEditor(key: ClipTrack['keys'][number]) {
    const clip = this.activeClip;
    const lines = clip ? linesToFollow(clip, key) : [];
    const { anchor } = key;
    if (lines.length === 0 && !anchor) {
      return null;
    }
    const chosen = anchor ? `${anchor.edge}:${anchor.line}` : '';
    const moments = lines.flatMap(line => [`start:${line}`, `end:${line}`]);
    const textOf = (value: string): string => {
      const at = value.indexOf(':');
      const text = getActiveLocalization()?.tr(value.slice(at + 1)) ?? value.slice(at + 1);
      return `${value.slice(0, at)} of “${text.length > 32 ? `${text.slice(0, 31)}…` : text}”`;
    };
    return html`
      <div class="atl-menu-heading">Goes along with</div>
      <select
        class="atl-select atl-menu-input"
        aria-label="Line the key goes along with"
        @change=${(e: Event) => this.onContextFollow((e.target as HTMLSelectElement).value)}
      >
        <option value="" ?selected=${!chosen}>nothing: stays at its second</option>
        ${[...new Set(chosen ? [chosen, ...moments] : moments)].map(
          value =>
            html`<option value=${value} ?selected=${value === chosen}>${textOf(value)}</option>`
        )}
      </select>
      ${anchor
        ? html`
            <div class="atl-menu-heading">Seconds after it</div>
            <input
              class="atl-input atl-menu-input"
              type="number"
              step="0.05"
              .value=${String(anchor.offset)}
              aria-label="Seconds after the moment of the line"
              @change=${(e: Event) =>
                this.onContextOffset(Number((e.target as HTMLInputElement).value))}
            />
          `
        : null}
      <div class="atl-menu-separator"></div>
    `;
  }

  private renderKeyValueEditor(track: PropertyTrack, key: PropertyTrack['keys'][number]) {
    switch (track.valueType) {
      case 'number':
        return html`<input
          class="atl-input atl-menu-input"
          type="number"
          step="any"
          .value=${String(key.value)}
          aria-label="Keyframe value"
          @change=${(e: Event) =>
            void this.onContextSetValue(Number((e.target as HTMLInputElement).value))}
        />`;
      case 'boolean':
        return html`<label class="atl-menu-checkbox">
          <input
            type="checkbox"
            .checked=${key.value === true}
            aria-label="Keyframe value"
            @change=${(e: Event) =>
              void this.onContextSetValue((e.target as HTMLInputElement).checked)}
          />
          <span>Value</span>
        </label>`;
      case 'color':
        return html`<input
          class="atl-menu-color"
          type="color"
          .value=${typeof key.value === 'string' ? key.value : '#ffffff'}
          aria-label="Keyframe color"
          @change=${(e: Event) => void this.onContextSetValue((e.target as HTMLInputElement).value)}
        />`;
      case 'string':
        return html`<input
          class="atl-input atl-menu-input"
          type="text"
          .value=${String(key.value ?? '')}
          aria-label="Keyframe value"
          @change=${(e: Event) => void this.onContextSetValue((e.target as HTMLInputElement).value)}
        />`;
      case 'vector2':
      case 'vector3':
      case 'euler': {
        const parts = Array.isArray(key.value) ? key.value : [0, 0, 0];
        const size = track.valueType === 'vector2' ? 2 : 3;
        const labels = ['X', 'Y', 'Z'];
        return html`<div class="atl-menu-vector">
          ${Array.from({ length: size }, (_, index) => {
            return html`<label>
              <span>${labels[index]}</span>
              <input
                class="atl-input"
                type="number"
                step="any"
                .value=${String(parts[index] ?? 0)}
                aria-label="Keyframe component ${labels[index]}"
                @change=${(e: Event) => {
                  const next = [...parts] as number[];
                  next[index] = Number((e.target as HTMLInputElement).value);
                  void this.onContextSetValue(
                    (size === 2 ? [next[0], next[1]] : [next[0], next[1], next[2]]) as KeyframeValue
                  );
                }}
              />
            </label>`;
          })}
        </div>`;
      }
    }
  }

  // ---------------------------------------------------------------------
  // Add-track data collection
  // ---------------------------------------------------------------------

  private collectTargetEntries(
    host: NodeBase
  ): Array<{ path: string; label: string; depth: number; ambiguous: boolean }> {
    const entries: Array<{ path: string; label: string; depth: number; ambiguous: boolean }> = [
      { path: '', label: `(self) ${host.name}`, depth: 0, ambiguous: false },
    ];

    const visit = (node: NodeBase, parentPath: string, depth: number): void => {
      for (const child of node.children) {
        if (!(child instanceof Object) || !('nodeId' in child)) {
          continue;
        }
        const childNode = child as NodeBase;
        const path = parentPath.length > 0 ? `${parentPath}/${childNode.name}` : childNode.name;
        const ambiguous = resolveTrackTarget(host, path) !== childNode;
        entries.push({ path, label: childNode.name, depth, ambiguous });
        visit(childNode, path, depth + 1);
      }
    };
    visit(host, '', 1);
    return entries;
  }

  private collectAnimatableProperties(
    target: NodeBase,
    targetPath: string,
    clip: KeyframeClip
  ): PropertyDefinition[] {
    const normalizedPath = targetPath.trim() === '.' ? '' : targetPath.trim();
    const tracked = new Set(
      clip.tracks
        .filter((t): t is PropertyTrack => t.kind === 'property')
        .filter(t => t.targetPath === normalizedPath)
        .map(t => t.property)
    );

    return getNodePropertySchema(target).properties.filter(prop => {
      if (!SUPPORTED_TRACK_TYPES[prop.type]) {
        return false;
      }
      if (EXCLUDED_PROPERTIES.has(prop.name) || tracked.has(prop.name)) {
        return false;
      }
      if (prop.ui?.hidden) {
        return false;
      }
      const readOnly = prop.ui?.readOnly;
      if (readOnly === true) {
        return false;
      }
      if (typeof readOnly === 'function') {
        try {
          if ((readOnly as (node: unknown) => boolean)(target)) {
            return false;
          }
        } catch {
          return false;
        }
      }
      return true;
    });
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'pix3-animation-timeline-panel': AnimationTimelinePanel;
  }
}
