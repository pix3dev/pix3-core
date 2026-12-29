/**
 * AnimationTimelinePreviewService — design-time preview for keyframe clips.
 *
 * Applies sampled clip values directly to live scene nodes for scrubbing and
 * editor playback WITHOUT dirtying the scene, touching undo history, or
 * bumping `nodeDataChangeSignal`. Original property values are snapshotted
 * when a preview session starts and restored when it ends (mirroring the
 * play-mode capture/restore in ScriptExecutionService, generalized to any
 * schema property).
 *
 * Guards (via OperationService events, which fire synchronously around each
 * operation):
 * - scene saves (`scene.save*`): preview values are restored before the
 *   operation serializes the graph and re-applied afterwards.
 * - our own clips operation: the session refreshes its bindings/snapshot so
 *   editing keys while parked on the playhead keeps the preview alive.
 * - any other mutating operation, undo, or redo: the session ends and the
 *   authored state is restored.
 */

import { inject, injectable } from '@/fw/di';
import {
  applyClipAtTime,
  collectAudioKeysInRange,
  collectEventKeysInRange,
  createClipBindings,
  getActiveLocalization,
  fireEventKey,
  findKeyframeClip,
  normalizeKeyframeAnimationSet,
  AssetLoader,
  AudioService,
  Node2D,
  SceneManager,
  type AudioPlayback,
  type ClipTimeline,
  type ClipBinding,
  type KeyframeClip,
  type NodeBase,
  type PropertyDefinition,
  type ScriptComponent,
  type TimedLine,
} from '@pix3/runtime';
import { ViewportRendererService } from '@/services/viewport/ViewportRenderService';
import { OperationService, type OperationEvent } from '@/services/core/OperationService';
import { FlushService } from '@/services/project/FlushService';
import { timelineOf } from '@/features/animation-timeline/clip-edit-utils';
import { ShotLens } from './shot-lens';
import { UPDATE_ANIMATION_CLIPS_OPERATION_ID } from '@/features/animation-timeline/UpdateAnimationPlayerClipsOperation';

const ALLOWED_OPERATION_IDS = new Set([UPDATE_ANIMATION_CLIPS_OPERATION_ID, 'scene.select-object']);
const REFLOW_2D_PROPERTIES = new Set([
  'layoutEnabled',
  'horizontalAlign',
  'verticalAlign',
  'width',
  'height',
  'size',
  'radius',
  'resolutionPreset',
]);

interface SnapshotEntry {
  node: NodeBase;
  propDef: PropertyDefinition;
  property: string;
  value: unknown;
}

interface PreviewSession {
  nodeId: string;
  componentId: string;
  clipName: string;
  host: NodeBase;
  component: ScriptComponent;
  binding: ClipBinding;
  lines: readonly TimedLine[];
  /** Keyed by `${node.nodeId}:${property}`. */
  snapshot: Map<string, SnapshotEntry>;
  time: number;
}

/** A sound of the preview; `trackId` is the dialogue track that says it, null for an audio key. */
interface PreviewSound {
  readonly trackId: string | null;
  playback: AudioPlayback | null;
}

export type AnimationPreviewListener = () => void;

@injectable()
export class AnimationTimelinePreviewService {
  @inject(SceneManager)
  private readonly sceneManager!: SceneManager;

  @inject(ViewportRendererService)
  private readonly viewport!: ViewportRendererService;

  @inject(AssetLoader)
  private readonly assetLoader!: AssetLoader;

  @inject(AudioService)
  private readonly audioService!: AudioService;

  @inject(OperationService)
  private readonly operations!: OperationService;

  @inject(FlushService)
  private readonly flush!: FlushService;

  private session: PreviewSession | null = null;
  private playing = false;
  private rafHandle: number | null = null;
  private lastFrameTs: number | null = null;
  private readonly listeners = new Set<AnimationPreviewListener>();
  private readonly sounds = new Set<PreviewSound>();
  private readonly lens = new ShotLens();
  private disposeOperationListener: (() => void) | null = null;
  private disposeAuthoredGuard: (() => void) | null = null;

  get isActive(): boolean {
    return this.session !== null;
  }

  get isPlaying(): boolean {
    return this.playing;
  }

  get time(): number {
    return this.session?.time ?? 0;
  }

  get missingTargets(): string[] {
    return this.session?.binding.missingTargets ?? [];
  }

  subscribe(listener: AnimationPreviewListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /**
   * Start (or retarget) a preview session for the given player component and
   * clip. Returns false when the component or clip cannot be resolved.
   */
  begin(nodeId: string, componentId: string, clipName: string): boolean {
    if (
      this.session &&
      this.session.nodeId === nodeId &&
      this.session.componentId === componentId &&
      this.session.clipName === clipName
    ) {
      return true;
    }

    const resolved = this.resolve(nodeId, componentId, clipName);
    if (!resolved) {
      return false;
    }

    const previousTime = this.stopAndRestoreInternal();
    const snapshot = new Map<string, SnapshotEntry>();
    this.captureSnapshot(resolved.binding, snapshot);

    this.session = {
      nodeId,
      componentId,
      clipName,
      host: resolved.host,
      component: resolved.component,
      binding: resolved.binding,
      lines: resolved.lines,
      snapshot,
      time: Math.min(previousTime ?? 0, resolved.binding.clip.duration),
    };
    this.ensureOperationListener();
    this.warmUpAudio(resolved.binding.clip, resolved.lines);
    this.emit();
    return true;
  }

  /** Move the playhead and apply the sampled pose to the live nodes. */
  setTime(time: number): void {
    const session = this.session;
    if (!session) {
      return;
    }
    session.time = Math.min(Math.max(0, time), session.binding.clip.duration);
    this.applyAtCurrentTime();
    if (this.playing) {
      this.stopAudioPlayback();
      this.soundFromPlayhead(true);
    }
    this.emit();
  }

  play(): void {
    const session = this.session;
    if (!session || this.playing) {
      return;
    }
    if (session.time >= session.binding.clip.duration) {
      session.time = 0;
    }
    this.playing = true;
    this.lastFrameTs = null;
    this.soundFromPlayhead();
    this.fireTimeWindow(session.time, session.time, true);
    this.rafHandle = requestAnimationFrame(this.onAnimationFrame);
    this.emit();
  }

  pause(): void {
    if (!this.playing) {
      return;
    }
    this.playing = false;
    this.cancelFrame();
    this.stopAudioPlayback();
    this.emit();
  }

  /** End the session and restore all snapshotted property values. */
  stopAndRestore(): void {
    if (!this.session) {
      return;
    }
    this.stopAndRestoreInternal();
    this.emit();
  }

  /**
   * Re-resolve bindings against the current component config (after clip
   * edits or structural scene changes) and re-apply the current time.
   * Ends the session when the component or clip no longer exists.
   */
  refreshSession(): void {
    const session = this.session;
    if (!session) {
      return;
    }

    const resolved = this.resolve(session.nodeId, session.componentId, session.clipName);
    if (!resolved) {
      this.stopAndRestore();
      return;
    }

    session.host = resolved.host;
    session.component = resolved.component;
    session.binding = resolved.binding;
    session.lines = resolved.lines;
    session.time = Math.min(session.time, resolved.binding.clip.duration);
    // Snapshot properties that were not part of the session yet (new tracks).
    this.captureSnapshot(resolved.binding, session.snapshot);
    this.applyAtCurrentTime();
    this.emit();
  }

  dispose(): void {
    this.stopAndRestoreInternal();
    this.disposeOperationListener?.();
    this.disposeOperationListener = null;
    this.disposeAuthoredGuard?.();
    this.disposeAuthoredGuard = null;
    this.listeners.clear();
  }

  private resolve(
    nodeId: string,
    componentId: string,
    clipName: string
  ): (Pick<ClipTimeline, 'lines'> & Pick<PreviewSession, 'host' | 'component' | 'binding'>) | null {
    const graph = this.sceneManager.getActiveSceneGraph();
    const host = graph?.nodeMap.get(nodeId);
    if (!host) {
      return null;
    }
    const component = host.components.find(c => c.id === componentId);
    if (!component) {
      return null;
    }
    const set = normalizeKeyframeAnimationSet(component.config.animations);
    const clip = findKeyframeClip(set, clipName);
    if (!clip) {
      return null;
    }
    const timeline = timelineOf(clip);
    const binding = createClipBindings(host, timeline.clip);
    return { host, component, binding, lines: timeline.lines };
  }

  private captureSnapshot(binding: ClipBinding, snapshot: Map<string, SnapshotEntry>): void {
    for (const entry of binding.entries) {
      const key = `${entry.node.nodeId}:${entry.track.property}`;
      if (snapshot.has(key)) {
        continue;
      }
      snapshot.set(key, {
        node: entry.node,
        propDef: entry.propDef,
        property: entry.track.property,
        value: structuredClone(entry.propDef.getValue(entry.node)),
      });
    }
  }

  /** Returns the session time before it was cleared (for retargeting). */
  private stopAndRestoreInternal(): number | null {
    const session = this.session;
    if (!session) {
      return null;
    }
    this.playing = false;
    this.cancelFrame();
    this.stopAudioPlayback();
    this.restoreSnapshotValues();
    this.session = null;
    return session.time;
  }

  private restoreSnapshotValues(): void {
    const session = this.session;
    if (!session) {
      return;
    }
    for (const entry of session.snapshot.values()) {
      try {
        entry.propDef.setValue(entry.node, structuredClone(entry.value));
      } catch (error) {
        console.warn('[AnimationTimelinePreview] Failed to restore property', {
          nodeId: entry.node.nodeId,
          property: entry.property,
          error,
        });
      }
    }
    this.viewport.setShotCamera(null);
    this.refreshViewport(session);
  }

  private applyAtCurrentTime(): void {
    const session = this.session;
    if (!session) {
      return;
    }
    applyClipAtTime(session.binding, session.time);
    const roots = this.sceneManager.getActiveSceneGraph()?.rootNodes ?? [];
    this.viewport.setShotCamera(this.lens.at(session.binding, session.time, roots));
    this.refreshViewport(session);
  }

  private refreshViewport(session: PreviewSession): void {
    try {
      let needsReflow = false;
      const touchedNodes = new Set<NodeBase>();
      for (const entry of session.binding.entries) {
        touchedNodes.add(entry.node);
        if (REFLOW_2D_PROPERTIES.has(entry.track.property) && entry.node instanceof Node2D) {
          needsReflow = true;
        }
      }
      // Include snapshotted nodes so restore refreshes removed tracks too.
      for (const entry of session.snapshot.values()) {
        touchedNodes.add(entry.node);
      }

      if (needsReflow) {
        this.viewport.reflow2DLayout();
      }
      for (const node of touchedNodes) {
        this.viewport.updateNodeTransform(node);
      }
      this.viewport.requestRender();
    } catch {
      // Viewport may not be initialized in headless contexts.
    }
  }

  private readonly onAnimationFrame = (ts: number): void => {
    if (!this.playing || !this.session) {
      return;
    }

    const session = this.session;
    const clip = session.binding.clip;
    const dt = this.lastFrameTs === null ? 0 : (ts - this.lastFrameTs) / 1000;
    this.lastFrameTs = ts;

    const speed = this.getComponentSpeed(session.component);
    const prev = session.time;
    let next = prev + dt * speed;

    if (next >= clip.duration) {
      if (clip.loop && clip.duration > 0) {
        next = next % clip.duration;
        this.fireTimeWindow(prev, clip.duration, false);
        this.fireTimeWindow(0, next, true);
      } else {
        next = clip.duration;
        this.fireTimeWindow(prev, next, false);
        session.time = next;
        this.applyAtCurrentTime();
        this.playing = false;
        this.cancelFrame();
        this.emit();
        return;
      }
    } else {
      this.fireTimeWindow(prev, next, false);
    }

    session.time = next;
    this.applyAtCurrentTime();
    this.emit();
    this.rafHandle = requestAnimationFrame(this.onAnimationFrame);
  };

  private getComponentSpeed(component: ScriptComponent): number {
    const value = component.config.speed;
    const num = typeof value === 'number' ? value : Number(value);
    return Number.isFinite(num) && num >= 0 ? num : 1;
  }

  /**
   * Fire time-window keys (audio + events) crossed while scrubbing/playing the
   * preview from `from` to `to`. Event signals are emitted on the resolved
   * nodes; during design-time preview no game scripts are connected, so this is
   * typically a no-op, but it keeps preview timing WYSIWYG with play mode.
   */
  private fireTimeWindow(from: number, to: number, includeStart: boolean): void {
    const session = this.session;
    if (!session) {
      return;
    }
    for (const track of session.binding.audioTracks) {
      const keys = collectAudioKeysInRange(track, from, to, {
        wrapDuration: session.binding.clip.duration,
        includeStart,
      });
      for (const key of keys) {
        void this.playSound(key.audioPath, { volume: key.volume });
      }
    }
    for (const line of session.lines) {
      const begins = includeStart
        ? line.start >= from && line.start <= to
        : line.start > from && line.start <= to;
      if (begins) this.speak(line);
    }
    for (const entry of session.binding.eventEntries) {
      const keys = collectEventKeysInRange(entry.track, from, to, {
        wrapDuration: session.binding.clip.duration,
        includeStart,
      });
      for (const key of keys) {
        try {
          fireEventKey(entry.node, key);
        } catch (error) {
          console.warn('[AnimationTimelinePreview] Event listener failed', {
            signal: key.signal,
            error,
          });
        }
      }
    }
  }

  /** What sounds at the playhead, from its middle; `startingHere`: also what begins right here. */
  private soundFromPlayhead(startingHere = false): void {
    const { session } = this;
    if (!session) return;
    const { time, binding, lines } = session;
    const begun = (start: number): boolean => start < time || (startingHere && start === time);
    // The last line begun on a track is the one it says.
    const said = new Map<string, TimedLine>();
    for (const line of lines) if (begun(line.start)) said.set(line.trackId, line);
    for (const line of said.values()) if (line.end > time) this.speak(line, time - line.start);
    for (const { enabled, keys } of binding.audioTracks) {
      if (!enabled) continue;
      const speed = this.getComponentSpeed(session.component) || 1;
      for (const { time: start, audioPath, volume } of keys) {
        const offset = (time - start) / speed;
        if (begun(start)) void this.playSound(audioPath, { volume, offset });
      }
    }
  }

  /** Say a line in place of what its track said before. */
  private speak({ line, trackId }: TimedLine, offset = 0): void {
    this.stopAudioPlayback(sound => sound.trackId === trackId);
    const file = getActiveLocalization()?.trVoice(line)?.file;
    if (file) void this.playSound(file, { trackId, offset });
  }

  private async playSound(
    path: string,
    {
      volume,
      offset = 0,
      trackId = null,
    }: { volume?: number; offset?: number; trackId?: string | null }
  ): Promise<void> {
    const sound: PreviewSound = { trackId, playback: null };
    this.sounds.add(sound);
    try {
      const buffer = await this.assetLoader.loadAudio(path);
      // Silenced while it loaded, or over by the playhead.
      if (!this.sounds.has(sound) || offset >= buffer.duration) {
        this.sounds.delete(sound);
        return;
      }
      const speed = this.session ? this.getComponentSpeed(this.session.component) || 1 : 1;
      sound.playback = this.audioService.play(buffer, {
        resourcePath: path,
        volume,
        offset,
        // A line is said as fast as its clip goes, as in the game.
        ...(trackId === null ? {} : { bus: 'voice', playbackRate: speed }),
      });
      void sound.playback.ended.finally(() => this.sounds.delete(sound));
    } catch (error) {
      this.sounds.delete(sound);
      console.warn(`[AnimationTimelinePreview] Failed to play audio "${path}":`, error);
    }
  }

  private stopAudioPlayback(which: (sound: PreviewSound) => boolean = () => true): void {
    for (const sound of [...this.sounds]) {
      if (!which(sound)) continue;
      this.sounds.delete(sound);
      try {
        sound.playback?.stop();
      } catch {
        // ignore
      }
    }
  }

  private warmUpAudio(clip: KeyframeClip, lines: readonly TimedLine[]): void {
    const localization = getActiveLocalization();
    const files = [
      ...clip.tracks.flatMap(track =>
        track.kind === 'audio' ? track.keys.map(key => key.audioPath) : []
      ),
      ...lines.map(({ line }) => localization?.trVoice(line)?.file ?? ''),
    ];
    for (const file of new Set(files.filter(Boolean))) {
      void this.assetLoader.loadAudio(file).catch(() => undefined);
    }
  }

  private cancelFrame(): void {
    if (this.rafHandle !== null) {
      cancelAnimationFrame(this.rafHandle);
      this.rafHandle = null;
    }
    this.lastFrameTs = null;
  }

  private ensureOperationListener(): void {
    if (this.disposeOperationListener) {
      return;
    }
    this.disposeOperationListener = this.operations.addListener(this.onOperationEvent);
    this.disposeAuthoredGuard = this.flush.guardAuthored(this.readAuthored);
  }

  /**
   * The pose is a preview, not an edit: whatever reads the graph to write it (a flush, a draft, a
   * merge) reads the authored values, and the pose is put back right after.
   */
  private readonly readAuthored = <T>(read: () => T): T => {
    if (!this.session) return read();
    this.restoreSnapshotValues();
    try {
      return read();
    } finally {
      this.applyAtCurrentTime();
    }
  };

  private readonly onOperationEvent = (event: OperationEvent): void => {
    if (!this.session) {
      return;
    }

    // React on `invoked` (which fires BEFORE the operation performs) rather
    // than `completed` for user mutations. Restoring the authored pose before
    // the edit runs means a manual change (e.g. moving the node with the gizmo)
    // lands on the authored baseline instead of being clobbered by a late
    // restore — and its undo records the authored value, not the preview
    // sample. Our own clip edits and selection keep the session alive.
    if (event.type === 'operation:invoked') {
      if (
        event.metadata.id === UPDATE_ANIMATION_CLIPS_OPERATION_ID ||
        ALLOWED_OPERATION_IDS.has(event.metadata.id)
      ) {
        return;
      }
      // Any other mutation (including play-mode start) invalidates the preview.
      this.stopAndRestore();
      return;
    }

    if (event.type === 'operation:completed') {
      // Re-resolve bindings after our own clip edits so scrubbing stays live
      // while keys are added/moved (including autokey recording).
      if (event.didMutate && event.metadata.id === UPDATE_ANIMATION_CLIPS_OPERATION_ID) {
        this.refreshSession();
      }
      return;
    }

    if (event.type === 'operation:undone' || event.type === 'operation:redone') {
      this.stopAndRestore();
    }
  };

  private emit(): void {
    for (const listener of this.listeners) {
      try {
        listener();
      } catch (error) {
        console.error('[AnimationTimelinePreview] Listener failed', error);
      }
    }
  }
}
