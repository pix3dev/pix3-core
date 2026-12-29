import { Vector2, Vector3 } from 'three';
import { Camera3D } from '../nodes/3D/Camera3D';
import type { Camera2D } from '../nodes/2D/Camera2D';
import { NodeBase } from '../nodes/NodeBase';
import { LAYER_3D } from '../constants';
import { Collision2DService } from './Collision2DService';
import { Physics2DService } from './Physics2DService';
import { NetworkService } from '../net/NetworkService';
import { NetworkNodeBinder } from './NetworkNodeBinder';
import { GameTime } from './GameTime';
import { SeededRandom } from './seeded-random';
import { GameCommandRegistry } from './GameCommands';
import { JuiceApi } from './JuiceApi';
import { TweenApi, type TweenEndReason } from './TweenApi';
import { AudioApi } from './AudioApi';
import { CutsceneApi } from './CutsceneApi';
import { DialogueApi } from './DialogueApi';
import { AppApi } from './AppApi';
import { HapticsApi } from './HapticsApi';
import { GameStorage, type StorageOpenOptions } from './GameStorage';
import { AnalyticsApi, type AnalyticsRunReport } from './AnalyticsApi';
import type { InputService } from './InputService';
import type { AudioService } from './AudioService';
import type { AssetLoader } from './AssetLoader';
import type { ECSService } from './ECSService';
import type { ResourceManager } from './ResourceManager';
import type { SceneRaycastHit } from './raycast';
import type { AutoloadHost } from './autoloads';
import type { ScriptComponent } from './ScriptComponent';
import { LocalizationService } from './localization/LocalizationService';
import { SubtitlesApi } from './SubtitlesApi';
import { getActiveLocalization } from './localization/active-localization';

/** Options for {@link SceneService.flash}. */
export interface FlashOptions {
  /** CSS color of the flash overlay (default `#ffffff`). */
  color?: string;
  /** Peak opacity 0..1 the overlay snaps to before fading (default `1`). */
  intensity?: number;
  /** Fade-out duration in seconds (default `0.2`). */
  durationSec?: number;
}

export type ViewportOrientation = 'portrait' | 'landscape';

/** The game's screen, in CSS pixels. */
export interface ViewportInfo {
  width: number;
  height: number;
  orientation: ViewportOrientation;
  aspect: number;
}

export type ViewportChangeListener = (info: ViewportInfo) => void;

export interface FrameProfilerActivity {
  readonly label: string;
  readonly selfTimeMs: number;
  readonly totalTimeMs?: number;
}

/**
 * Delegate interface implemented by SceneRunner to expose scene internals
 * without creating circular dependencies.
 */
export interface SceneServiceDelegate {
  getActiveCameraNode(): Camera3D | null;
  getActiveCamera2DNode(): Camera2D | null;
  getInputService(): InputService;
  getUICamera(): import('three').Camera | null;
  getLogicalCameraSize(): { width: number; height: number };
  setDesignFit?(fit: { orientation?: 'fixed' | 'adaptive'; minScale?: number }): void;
  setActiveCameraNode(camera: Camera3D | null): void;
  findNodeById(id: string): NodeBase | null;
  getRootNodes(): NodeBase[];
  getAudioService(): AudioService;
  getLocalizationService?(): LocalizationService | null;
  getAssetLoader(): AssetLoader;
  getResourceManager(): ResourceManager;
  getECSService(): ECSService | null;
  getGameTime(): GameTime;
  /** The run's seeded random stream (`scene.random`). Optional for test stubs. */
  getRandom?(): SeededRandom;
  /**
   * The runner's current frame number, used to stamp the command journal
   * ({@link SceneService.commands}). Optional so a delegate stub in a test can
   * skip it; the registry then stamps `0`.
   */
  getFrameNumber?(): number;
  /** `commands.dispatchExternal` was called (a run recording keeps it as input). Optional. */
  noteExternalCommand?(name: string, args?: Record<string, unknown>): void;
  /**
   * False while frames are stepped by hand (`pix3 smoke`, `pix3_game_run`, a headless test) —
   * then wall-clock overlays such as `changeScene`'s fade would outlast the run. Optional: a
   * delegate that does not say is a realtime one.
   */
  isRealtime?(): boolean;
  raycastViewport(normalizedX: number, normalizedY: number): SceneRaycastHit | null;
  reportFrameProfilerActivities(activities: readonly FrameProfilerActivity[]): void;
  /**
   * Keep the WebGL programs of `materials` (driven by meshes under `node`) alive for the run,
   * compiling them now when they are new (the runner's `ProgramKeeper`). Optional: a delegate
   * without a GL context does nothing.
   */
  holdShaderPrograms?(node: NodeBase, materials: Iterable<import('three').Material>): void;
  /** See {@link SceneService.prepareShaders}. Optional: a delegate without a GL context has nothing to link. */
  prepareShaders?(objects: Iterable<import('three').Object3D>): Promise<void>;
  /**
   * Read a `.pix3scene` by res:// path, parse it, and swap the running scene to
   * it. Resolves once the new scene's loop is ticking. Must NOT register the
   * graph in the shared SceneManager — the runner owns it exclusively.
   */
  loadAndStartScene(path: string): Promise<void>;
  /**
   * Spawn a prefab scene into the running graph (see SceneService.instantiate).
   *
   * `instanceId` overrides the runner's own `spawn:<n>` counter. Replication needs it: passing
   * `net:<netId>` makes every client derive identical child ids for the same entity, which is what
   * lets a spawned child be addressed as `(rootNetId, childPath)` (plan decision D6).
   */
  instantiatePrefab?(
    path: string,
    parent?: NodeBase | null,
    instanceId?: string
  ): Promise<NodeBase>;
}

/** Options for {@link SceneService.changeScene}. */
export interface ChangeSceneOptions {
  /** Visual transition. Default `'fade'`. */
  transition?: 'fade' | 'none';
  /** Fade-out and fade-in duration, EACH, in seconds. Default `0.3`. Ignored for `'none'`. */
  durationSec?: number;
  /** Fired at full black, after the new scene's loop has started, before the fade-in. */
  onLoaded?: () => void;
}

/** @internal The virtual camera a clip shows the scene through. */
export interface SceneShot {
  readonly camera: NodeBase;
  /** Seconds of the move to it. */
  readonly blend: number;
}

/**
 * SceneService - Provides runtime scene control APIs to game scripts.
 *
 * Injected into nodes and scripts by SceneRunner. Scripts access it via
 * `this.node?.scene` or the `scene` property on the Script base class.
 *
 * Example usage in a script:
 *
 * ```ts
 * // Switch active camera immediately
 * this.scene?.setActiveCamera('camera-node-id');
 *
 * // Switch with fade transition
 * this.scene?.switchCameraWithFade('camera-b-id', 0.5, 0.5, () => {
 *   console.log('Camera switch complete');
 * });
 *
 * // Manual fade control
 * this.scene?.fadeToBlack(0.5, () => {
 *   // do stuff at black screen
 *   this.scene?.fadeFromBlack(0.5);
 * });
 *
 * // Switch to another scene file with a fade transition
 * await this.scene?.changeScene('res://src/assets/scenes/main.pix3scene', {
 *   transition: 'fade',
 *   durationSec: 0.3,
 * });
 * ```
 */
export class SceneService {
  private delegate: SceneServiceDelegate | null = null;
  private fadeOverlay: HTMLDivElement | null = null;
  private fadeAnimationId: number | null = null;
  private flashOverlay: HTMLDivElement | null = null;
  private flashAnimationId: number | null = null;
  private juiceApi: JuiceApi | null = null;
  private tweenApi: TweenApi | null = null;
  private audioApi: AudioApi | null = null;
  private inertLocalization: LocalizationService | null = null;
  private cutsceneApi: CutsceneApi | null = null;
  private subtitlesApi: SubtitlesApi | null = null;
  private dialogueApi: DialogueApi | null = null;
  /** By the clip player that shows it, the last one set at the end. */
  private readonly shots = new Map<object, SceneShot>();
  private gameStorage: GameStorage | null = null;
  private analyticsApi: AnalyticsApi | null = null;
  private collision2dService: Collision2DService | null = null;
  private physics2dService: Physics2DService | null = null;
  /** Scene-scoped named intents; see {@link commands}. Cleared by the runner on stop. */
  private commandRegistry: GameCommandRegistry | null = null;
  /**
   * The multiplayer session. Owned by the SceneRunner **host** (see plan decision D5), installed via
   * {@link setNetworkService}, and deliberately not tied to the scene: it must survive `changeScene`.
   * Lazily replaced by an offline no-op instance when no host installed one.
   */
  private networkService: NetworkService | null = null;
  /** The runner's autoload singletons (session-scoped, like the network); see {@link getAutoload}. */
  private autoloads: AutoloadHost | null = null;
  /** Scene-scoped entity↔node bindings; see {@link netNodes}. Recreated per scene, unlike the session. */
  private networkNodeBinder: NetworkNodeBinder | null = null;
  /** True between {@link handleSceneStarted} and the delegate going away; gates remote spawning. */
  private sceneRunning = false;
  private readonly scratchPointerUnproject = new Vector3();
  /** Non-null while a {@link changeScene} transition is in flight (re-entrancy guard). */
  private changeScenePromise: Promise<void> | null = null;
  /** Inert fallback used when no scene is running (editor previews, etc.). */
  private fallbackGameTime: GameTime | null = null;
  private canvas: HTMLCanvasElement | null = null;
  private viewportWidth = 0;
  private viewportHeight = 0;
  /** What the listeners were last told: the screen's size and the logical camera's. */
  private announcedViewport = '';
  private readonly viewportListeners = new Set<ViewportChangeListener>();

  /**
   * Called by SceneRunner to provide access to scene internals.
   */
  setDelegate(delegate: SceneServiceDelegate | null): void {
    this.delegate = delegate;
    if (!delegate) {
      this.sceneRunning = false;
      // The graph this binder's nodes live in is being torn down. The *entities* survive (the
      // session outlives the scene), so remote ones go back on its pending list and are
      // re-instantiated into whatever scene runs next.
      this.networkNodeBinder?.handleSceneStopped();
    }
  }

  /**
   * Called by SceneRunner once the new scene is running and every component has had its `onStart`.
   * The counterpart of the teardown branch in {@link setDelegate}: a snapshot that landed while the
   * scene was still loading left its entities on the binder's pending list, and this is the moment
   * they can finally be instantiated. Without it, a peer's avatar only appears on the next entity
   * change — or never, in a scene that has no networked node of its own to trigger a reconcile.
   */
  handleSceneStarted(): void {
    this.sceneRunning = true;
    this.networkNodeBinder?.reconcile();
  }

  /**
   * Called by SceneRunner to associate the canvas (used for fade overlay positioning).
   */
  attachCanvas(canvas: HTMLCanvasElement): void {
    this.canvas = canvas;
  }

  /**
   * Clean up the overlay and cancel any in-progress fade.
   */
  dispose(): void {
    this.cancelFade();
    this.cancelFlash();
    this.changeScenePromise = null;
    this.cutsceneApi?.dispose();
    this.cutsceneApi = null;
    this.closeStorage();
    this.analyticsApi?.dispose();
    this.analyticsApi = null;
    this.clearTweens();
    this.collision2dService = null;
    this.commandRegistry?.clear();
    // Scene state, unlike the session below: its bindings point at nodes that are going away.
    this.networkNodeBinder?.dispose();
    this.networkNodeBinder = null;
    // `networkService` is deliberately left alone: the host owns its lifetime (D5) and the session
    // must outlive scene teardown. Dropping the reference here would silently hand scripts an
    // offline stub while a real room membership is still live.
    this.fadeOverlay?.remove();
    this.fadeOverlay = null;
    this.flashOverlay?.remove();
    this.flashOverlay = null;
    this.canvas = null;
    this.delegate = null;
    this.viewportListeners.clear();
  }

  // ── Time scale & juice ────────────────────────────────────────────────────

  /**
   * The app's lifecycle and back button: `state` (`'active' | 'background'`),
   * `onBackground(this, cb)` / `onForeground(this, ({ awayMs }) => …)` — save, show a pause
   * screen — and `pushBack(this, () => handled)` → `pop()` for popups. Subscriptions die with their
   * owner (a detached script, a disposed autoload). Inert in Node and in tests.
   */
  readonly app = new AppApi();

  /**
   * Touch feedback: `play(kind)` (`'selection' | 'light' | 'medium' | 'heavy' | 'success' |
   * 'warning' | 'error'`, throttled), raw `vibrate(ms | [on, off, on…])` / `stop()`,
   * `setEnabled(on)`, `available`. `navigator.vibrate` unless the shell set `setHapticsAdapter`;
   * quiet false where nothing buzzes (iOS Safari, Node, a hidden tab); never throws. Every call is
   * recorded with its frame and result for the run report (`pix3 play / smoke --json`).
   */
  readonly haptics = new HapticsApi(() => this.frame);

  /**
   * The game's save: `get(key, fallback)` (a copy), `set` / `remove` / `clear`, `await flush()`,
   * `export()` / `import(json)`, `persistent`, `version` + `migrate(from, to, fn)` (register in an
   * autoload's `onAttach`). Read before the first `onStart`, written a moment after each change and
   * when the app goes to the background. Constructed on first touch, so a project that never says
   * the word ships without it (`strippable-runtime-modules.ts`).
   */
  get storage(): GameStorage {
    return (this.gameStorage ??= new GameStorage());
  }

  /**
   * The game's analytics: `track(name, props?)`, `setUserProps(props)`, `addSink(sink)` (a vendor
   * SDK, the game's backend), `defineEvents([...])`. Events before the first sink wait in a
   * 500-event buffer; sinks are flushed when the app goes to the background; a throwing sink is
   * reported once and never breaks the game. Constructed on first touch, so a project that never
   * says the word ships without it (`strippable-runtime-modules.ts`).
   */
  get analytics(): AnalyticsApi {
    return (this.analyticsApi ??= new AnalyticsApi(() => this.frame));
  }

  /** What the run tracked (`pix3 play --json`, `pix3 smoke --json`); null when nothing touched analytics. */
  analyticsRunReport(): AnalyticsRunReport | null {
    return this.analyticsApi?.runReport() ?? null;
  }

  /** The runner, before the first `onStart`: read the save (see {@link GameStorage.open}). */
  openStorage(options: StorageOpenOptions): Promise<void> {
    return this.storage.open(options);
  }

  /** The runner, at session end: write what is pending, without constructing a store. */
  closeStorage(): void {
    void this.gameStorage?.close();
  }

  /** The runner, before the game leaves the page: the same, awaited, and the store stays open. */
  async flushStorage(): Promise<void> {
    await this.gameStorage?.flush();
  }

  /**
   * The game's random numbers (`next`, `int`, `range`, `pick`, `shuffle`, `fork`), seeded per run:
   * `pix3 play --seed`, `pix3 smoke --seed` and the editor's run overrides replay the same
   * sequence. Draw game logic from here, not `Math.random`, or a seeded run is not reproducible.
   */
  get random(): SeededRandom {
    const fromDelegate = this.delegate?.getRandom?.();
    if (fromDelegate) return fromDelegate;
    this.fallbackRandom ??= new SeededRandom();
    return this.fallbackRandom;
  }

  private fallbackRandom: SeededRandom | null = null;

  /**
   * Global time-scale controller for hitstop / slow-motion (P0.3). Scales the
   * per-frame delta fed to all gameplay. Example: `this.scene.time.hitstop(80)`.
   * Falls back to an inert controller when no scene is running.
   */
  get time(): GameTime {
    const fromDelegate = this.delegate?.getGameTime();
    if (fromDelegate) {
      return fromDelegate;
    }
    if (!this.fallbackGameTime) {
      this.fallbackGameTime = new GameTime();
    }
    return this.fallbackGameTime;
  }

  /**
   * Fire-and-forget juice primitives — `shake` / `punchScale` / `popIn` /
   * `flash`. Same effects as the `core:*` behavior presets. Example:
   * `this.scene.juice.shake('camera', { amplitude: 12 })`.
   */
  get juice(): JuiceApi {
    if (!this.juiceApi) {
      this.juiceApi = new JuiceApi(this);
    }
    return this.juiceApi;
  }

  /**
   * Godot-style tweens — `this.scene.tween.to(node, { x: 300, opacity: 0 }, { durationSec: 0.4 })`,
   * plus `fadeIn` / `fadeOut` / `crossFade` / `killAll`. Ticked on scaled game time
   * like the rest of the juice, and dropped when the scene stops.
   */
  get tween(): TweenApi {
    if (!this.tweenApi) {
      this.tweenApi = new TweenApi(this);
    }
    return this.tweenApi;
  }

  /**
   * Wait `seconds` of game time — scaled, so a hitstop or slow-mo stretches the wait:
   * `await this.scene.wait(0.25)`. Resolves `'cancelled'` instead when the scene stops, so check
   * it before touching nodes after a long wait. A cancellable handle: `this.scene.tween.delay(s)`.
   */
  wait(seconds: number): Promise<TweenEndReason> {
    return this.tween.delay(seconds).finished;
  }

  /**
   * Advance every running tween. Called by `SceneRunner` each frame with the SCALED
   * delta; deliberately not lazy, so a scene that never tweened pays one null check.
   */
  updateTweens(dt: number): void {
    this.tweenApi?.update(dt);
  }

  /**
   * Juice that runs on the runner's real time and ends by the clock (`juice.hitFlash`). Called by
   * `SceneRunner` every tick after the scripts; one null check for a scene that never used juice.
   */
  updateJuice(): void {
    this.juiceApi?.update();
  }

  /**
   * Keep the WebGL programs of `materials` alive for the run, compiled now when new — so a shader
   * variant only short-lived nodes use is not linked again for each of them (`juice.hitFlash`).
   * Nothing without a renderer (Node, a headless run).
   */
  holdShaderPrograms(node: NodeBase, materials: Iterable<import('three').Material>): void {
    this.delegate?.holdShaderPrograms?.(node, materials);
  }

  /**
   * Link ahead the shader programs `objects` (and everything under them) are drawn with, so their
   * first appearance does not freeze a frame: 10-60 ms per new program on a desktop, more on a
   * phone. What stands in the scene when it starts, hidden or not, the runner links by itself; hand
   * over what the game builds later — the effect of the first hit, a boss's material:
   *
   * ```ts
   * const probe = new Group();
   * probe.add(new Mesh(shardGeometry, shardMaterial), new Mesh(auraGeometry, auraMaterial));
   * void this.scene.prepareShaders(probe); // onStart: linked in the background
   * ```
   *
   * The objects need not be in the scene (a loose one counts as 3D, one under a `Node2D` as 2D) and
   * are not kept: they may be freed as soon as this returns, the programs stay for the run. Give
   * them the materials as they will be drawn: a texture set later, `transparent`, `vertexColors`,
   * an `InstancedMesh` each make another program. Resolves when all are ready; nothing has to wait
   * for it. Does nothing without a renderer (Node, a headless run).
   */
  prepareShaders(
    objects: import('three').Object3D | Iterable<import('three').Object3D>
  ): Promise<void> {
    const list = Symbol.iterator in objects ? objects : [objects];
    return this.delegate?.prepareShaders?.(list) ?? Promise.resolve();
  }

  /**
   * Cancel every tween. Called by `SceneRunner.stop()` next to {@link clearCommands}
   * (and by {@link dispose}) — a tween closure must never outlive its graph.
   */
  clearTweens(): void {
    this.tweenApi?.cancelAll();
    // The hit flashes of the graph that is going away.
    this.juiceApi?.clear();
  }

  /** The runner's current frame (0 without a running scene). */
  get frame(): number {
    return this.delegate?.getFrameNumber?.() ?? 0;
  }

  /**
   * Audio mixer facade — buses (`master`/`music`/`sfx`/`voice`), snapshots, and
   * one-shot playback by path. Example: `this.scene.audio.play('res://sfx/hit.ogg',
   * { bus: 'sfx', pitchVariation: 0.1 })`. Null-safe when no scene is running.
   */
  get audio(): AudioApi {
    if (!this.audioApi) {
      this.audioApi = new AudioApi(this);
    }
    return this.audioApi;
  }

  /**
   * Localization service — `tr(key, params)`, `setLocale(locale)`, `trSprite(key)`, `onChange(...)`.
   * Resolves the play-mode instance when a scene is running, else the editor preview instance
   * (globalThis sink), else a null-safe inert instance so `tr` echoes keys instead of throwing.
   * Example: `this.scene.localization.tr('mission.name.2')`.
   */
  get localization(): LocalizationService {
    const fromDelegate = this.delegate?.getLocalizationService?.() ?? null;
    if (fromDelegate) return fromDelegate;
    const active = getActiveLocalization();
    if (active) return active;
    return (this.inertLocalization ??= new LocalizationService());
  }

  /**
   * Cutscene Director — play a keyframe clip authored on a node's
   * `core:AnimationPlayer` as a cinematic (letterbox, input lock, skip gesture,
   * one-shot CameraBrain blend override). Example:
   * `await this.scene.cutscene.playCinematic('Intro', { skippableAfter: 2 }).done`.
   */
  get cutscene(): CutsceneApi {
    if (!this.cutsceneApi) {
      this.cutsceneApi = new CutsceneApi(this);
    }
    return this.cutsceneApi;
  }

  /**
   * Subtitles of the spoken lines: they show by themselves; the player's choice to have none is
   * `this.scene.subtitles.enabled = false` (kept in the save).
   */
  get subtitles(): SubtitlesApi {
    this.subtitlesApi ??= new SubtitlesApi(this);
    return this.subtitlesApi;
  }

  /**
   * Conversations with answers, from files `dialogues/<name>.json`; `core:DialogueBox` draws them.
   * Example: `await this.scene.dialogue.start('res://dialogues/gate.json').done`.
   */
  get dialogue(): DialogueApi {
    this.dialogueApi ??= new DialogueApi(this);
    return this.dialogueApi;
  }

  /**
   * @internal The shot of a clip (`core:AnimationPlayer`): its `core:CameraBrain` shows this virtual
   * camera whatever the priorities. The last player to set one has it; when it lets go, the one before.
   */
  setShot(owner: object, camera: NodeBase | null, blend: number): void {
    this.shots.delete(owner);
    if (camera) this.shots.set(owner, { camera, blend });
  }

  /** @internal */
  get shot(): SceneShot | null {
    return [...this.shots.values()].at(-1) ?? null;
  }

  /**
   * Hard-stop any active conversation and cutscene without lazily creating the API. Called by
   * `SceneRunner.stop()` early in teardown so the director's rAF handles, DOM
   * bars, skip listeners and input lock are released while the graph is still
   * live.
   */
  cancelActiveCutscene(): void {
    // First: a conversation goes on when its cutscene ends.
    this.dialogueApi?.clear();
    this.cutsceneApi?.stopAll('stopped');
    this.subtitlesApi?.clear();
    this.shots.clear();
  }

  /**
   * 2D collision queries — `core:Hitbox2D` components register here; gameplay
   * scripts hit-test via `this.scene.collision2d.overlapCircle(x, y, r, 'enemy')`,
   * `overlapPoint`, `overlapRect`, or `raycast(x1, y1, x2, y2, group?)`.
   */
  /**
   * Named game intents — `this.scene.commands.register('start-game', …)` and
   * `this.scene.commands.dispatch('start-game')`. Wire a button's handler to
   * `dispatch` rather than to the method directly: the intent then shows up in
   * `commands.log` with its frame stamp, which is what lets a test prove the
   * binding once and drive the game by intent afterwards.
   *
   * Scene state, like {@link collision2d} and unlike {@link network}: the runner
   * clears it on stop, so the next scene starts with an empty `list()`.
   */
  get commands(): GameCommandRegistry {
    if (!this.commandRegistry) {
      this.commandRegistry = new GameCommandRegistry(
        () => this.delegate?.getFrameNumber?.() ?? 0,
        (name, args) => this.delegate?.noteExternalCommand?.(name, args)
      );
    }
    return this.commandRegistry;
  }

  /**
   * Drop every registered command and its journal. Called by
   * `SceneRunner.stop()` after scripts have detached (so an `onDetach` can still
   * dispatch), and deliberately not lazy — a scene that never used commands
   * should not get a registry just because it stopped.
   */
  clearCommands(): void {
    this.commandRegistry?.clear();
  }

  get collision2d(): Collision2DService {
    if (!this.collision2dService) {
      this.collision2dService = new Collision2DService();
    }
    return this.collision2dService;
  }

  /**
   * The built-in 2D rigid-body world — `this.scene.physics2d`.
   *
   * Scene state, like {@link collision2d}: constructed on first touch and cleared
   * when the runner stops. A project that never says the word never constructs
   * one, which is also what keeps the solver out of its export (see
   * `strippable-runtime-modules.ts`).
   *
   * Related but different from {@link collision2d}: that one answers *queries*
   * against axis-aligned hitboxes and runs no step; this one simulates. The rule
   * for docs and for choosing: queries only -> Hitbox2D; movement, response,
   * rotation, sensors with enter/exit -> physics2d.
   */
  get physics2d(): Physics2DService {
    if (!this.physics2dService) {
      this.physics2dService = new Physics2DService();
    }
    return this.physics2dService;
  }

  /**
   * Advance the physics world, if one was ever constructed. Called by
   * `SceneRunner.runFixedUpdates` next to `ecsService.fixedUpdate`, so physics
   * inherits the fixed step, the per-frame step clamp, and GameTime scaling —
   * hitstop and slow motion dilate the simulation for free.
   */
  stepPhysics2D(dt: number): void {
    this.physics2dService?.step(dt);
  }

  /**
   * Collider wireframes for the debug overlay, or `null` when this scene never
   * touched physics. Read by `SceneRunner` each frame while the editor's
   * collider toggle is on — routed through here so the runner never names
   * `Physics2DService` and the export can still strip it.
   */
  buildPhysics2DDebugBuffers(): { vertices: Float32Array; colors: Float32Array } | null {
    return this.physics2dService ? this.physics2dService.buildDebugBuffers() : null;
  }

  /**
   * Blend physics poses between fixed steps for rendering. No-op when the scene
   * never touched physics. Called once per frame by `SceneRunner`, after the
   * fixed updates and with the same alpha the ECS gets.
   */
  interpolatePhysics2D(alpha: number): void {
    this.physics2dService?.interpolate(alpha);
  }

  /** Drop every body and collider. Called by `SceneRunner.stop()`. */
  clearPhysics2D(): void {
    this.physics2dService?.clear();
    this.physics2dService = null;
  }

  /**
   * The multiplayer session — `this.scene.network.connect(...)`, `net.isOnline`, `net.on/emit`,
   * `net.vars`. Every member is offline-safe, so a single-player game may touch it freely: reads
   * return sane defaults and writes are no-ops until something calls `connect()`.
   *
   * Unlike {@link collision2d}, the session is **not** scene state. A host (the plugin's player, when
   * the project mentions the network) constructs one and installs it with
   * {@link setNetworkService}; it then outlives every `changeScene`, because leaving a room just
   * because the game switched levels is exactly the bug D5 exists to prevent. When no host installed
   * one, this getter lazily creates a private, permanently-offline instance so scripts still work.
   */
  get network(): NetworkService {
    if (!this.networkService) {
      this.networkService = new NetworkService();
    }
    return this.networkService;
  }

  /**
   * A project autoload (`pix3project.yaml` `autoloads:`) — a script singleton that lives for the
   * whole game session and survives `changeScene`. Look it up by its `singleton` name or by its
   * class: `this.scene.getAutoload<GameState>('GameState')` or
   * `this.scene.getAutoload(GameState)`. Null when the project declares none of that name (or
   * outside a running game). Every frame, autoloads tick before the scene.
   */
  getAutoload<T extends ScriptComponent = ScriptComponent>(
    nameOrType: string | (abstract new (...args: never[]) => T)
  ): T | null {
    return this.autoloads?.get(nameOrType) ?? null;
  }

  /** Called by SceneRunner: where {@link getAutoload} looks. */
  setAutoloads(host: AutoloadHost | null): void {
    this.autoloads = host;
  }

  /**
   * Installs the host-owned network session. Call once, before the first scene starts; the host keeps
   * ownership and is responsible for `dispose()`. Passing `null` detaches, after which the getter
   * falls back to a fresh offline instance.
   */
  setNetworkService(service: NetworkService | null): void {
    if (service !== null && service === this.networkService) {
      // Re-installing the SAME session must be a no-op: tearing the binder down would drop every
      // entity↔node binding — peers' avatars would stop receiving transforms and the next reconcile
      // would spawn duplicates of nodes still in the scene. Only an actual session swap
      // invalidates the binder.
      return;
    }
    this.networkService = service;
    // The binder holds a subscription to the *old* session; a new one needs a new binder.
    this.networkNodeBinder?.dispose();
    this.networkNodeBinder = null;
    if (service) {
      // Created eagerly, not on first use: a peer's avatar must appear even in a scene that has no
      // networked node of its own, and the binder is what listens for the entity that carries it.
      void this.netNodes;
    }
  }

  /**
   * Binds replicated entities to scene nodes — `this.scene.netNodes.getNode(netId)`,
   * `getNetId(node)`, `bind(...)`. Unlike {@link network}, this **is** scene state: it instantiates a
   * peer's prefab when its entity enters and frees it when it leaves, so it is recreated per scene.
   * `core:NetworkedNode` and `core:ReplicatedTransform` are the components that drive it.
   */
  get netNodes(): NetworkNodeBinder {
    if (!this.networkNodeBinder) {
      this.networkNodeBinder = new NetworkNodeBinder({
        network: this.network,
        instantiate: (path, options) => this.instantiate(path, options),
        isSceneRunning: () => this.sceneRunning,
      });
    }
    return this.networkNodeBinder;
  }

  /**
   * Current pointer position (mouse or touch — unified by InputService) in 2D
   * world/design coordinates (origin center, Y up), or `null` when no scene is
   * running. Unprojects through the live 2D camera, so it stays correct while a
   * `Camera2D` pans/zooms. Godot's `get_global_mouse_position()` equivalent.
   *
   * Reads the **primary** pointer (the oldest one still down; with nothing down,
   * the last hover position) — the single-pointer reading this has always had.
   */
  getPointer2DWorldPosition(target?: Vector2): Vector2 | null;
  /**
   * The same conversion for **one specific finger**, by `pointerId` — the
   * addressed form multi-touch needs: with two fingers on screen the shared
   * position only ever describes one of them, so a game that resolves several
   * contacts (a tapper, a twin-stick) must name the one it means. Returns `null`
   * when that pointer is not down right now; ids come from
   * `input.pointerEvents[].pointerId` / `input.getActivePointers()`.
   *
   * Note a pointer that went down **and up inside the same frame** is already
   * out of the map by the time scripts run, so a tap resolved from a `'down'`
   * frame event should fall back to the un-addressed call.
   */
  getPointer2DWorldPosition(pointerId: number, target?: Vector2): Vector2 | null;
  getPointer2DWorldPosition(
    targetOrPointerId?: Vector2 | number,
    maybeTarget?: Vector2
  ): Vector2 | null {
    const pointerId = typeof targetOrPointerId === 'number' ? targetOrPointerId : null;
    const target =
      (typeof targetOrPointerId === 'number' ? maybeTarget : targetOrPointerId) ?? new Vector2();

    const input = this.delegate?.getInputService();
    if (!input) {
      return null;
    }
    // Addressed call: that finger's own coordinates, or nothing if it is not down.
    const source = pointerId === null ? input.pointerPosition : input.getPointer(pointerId);
    if (!source) {
      return null;
    }
    return this.screenToWorld2D(source, target);
  }

  /**
   * Convert a point in input units — an `input.pointerEvents` entry, `input.pointerPosition`, a
   * `getActivePointers()` snapshot — to 2D world/design coordinates (origin centre, Y up), through
   * the live 2D camera. Unlike the addressed {@link getPointer2DWorldPosition} it never returns
   * `null` for a tap that went down and up inside one frame: the event carries its own position.
   *
   * ```ts
   * for (const e of this.input.pointerEvents) {
   *   if (e.type === 'down') this.press(this.scene.screenToWorld2D(e));
   * }
   * ```
   * Returns `null` only when no scene is running.
   */
  screenToWorld2D(
    point: { x: number; y: number },
    target: Vector2 = new Vector2()
  ): Vector2 | null {
    const input = this.delegate?.getInputService();
    if (!input) {
      return null;
    }
    const source = point;
    const inputWidth = Math.max(1, input.width);
    const inputHeight = Math.max(1, input.height);

    const uiCamera = this.delegate?.getUICamera();
    if (uiCamera) {
      const ndcX = (source.x / inputWidth) * 2 - 1;
      const ndcY = -((source.y / inputHeight) * 2 - 1);
      this.scratchPointerUnproject.set(ndcX, ndcY, 0).unproject(uiCamera);
      target.set(this.scratchPointerUnproject.x, this.scratchPointerUnproject.y);
      return target;
    }

    const logical = this.delegate?.getLogicalCameraSize();
    const worldWidth =
      logical && Number.isFinite(logical.width) && logical.width > 0 ? logical.width : inputWidth;
    const worldHeight =
      logical && Number.isFinite(logical.height) && logical.height > 0
        ? logical.height
        : inputHeight;
    target.set(
      (source.x / inputWidth) * worldWidth - worldWidth / 2,
      worldHeight / 2 - (source.y / inputHeight) * worldHeight
    );
    return target;
  }

  /**
   * Spawn a prefab `.pix3scene` (exactly one root node) into the running scene
   * — Godot's `instantiate()` + `add_child()`. The subtree gets unique runtime
   * ids, inherits services, and its components `onStart` on the next tick.
   *
   * `parent` may be a node or a node query (id / name / slash-path); default is
   * the first scene root. In 2D the parent decides draw order (tree order).
   * Despawn with `node.dispose()` — it detaches components (firing `onDetach`)
   * and releases resources.
   *
   * ```ts
   * const enemy = await this.scene.instantiate(
   *   'res://src/assets/prefabs/balloon.pix3scene',
   *   { parent: 'enemies' }
   * );
   * enemy.position.set(320, 120, 0);
   * ```
   */
  async instantiate(
    path: string,
    options: { parent?: NodeBase | string | null; instanceId?: string } = {}
  ): Promise<NodeBase> {
    if (!this.delegate?.instantiatePrefab) {
      throw new Error('[SceneService] instantiate requires a running scene.');
    }
    let parent: NodeBase | null = null;
    if (typeof options.parent === 'string') {
      parent = this.findNode(options.parent);
      if (!parent) {
        throw new Error(`[SceneService] instantiate: parent "${options.parent}" not found.`);
      }
    } else {
      parent = options.parent ?? null;
    }
    return this.delegate.instantiatePrefab(path, parent, options.instanceId);
  }

  /** The live InputService for the running scene, or null (editor previews). */
  getInputService(): InputService | null {
    return this.delegate?.getInputService() ?? null;
  }

  /** The canvas the runtime renders into (used for overlay mounting), or null. */
  getCanvas(): HTMLCanvasElement | null {
    return this.canvas;
  }

  // ── Camera control ──────────────────────────────────────────────────────────

  /**
   * Immediately set the active 3D camera by node ID.
   * The specified Camera3D node becomes the primary rendering camera.
   */
  setActiveCamera(nodeId: string): void {
    if (!this.delegate) {
      console.warn('[SceneService] setActiveCamera: no scene delegate.');
      return;
    }
    const node = this.delegate.findNodeById(nodeId);
    if (!node) {
      console.warn(`[SceneService] setActiveCamera: node "${nodeId}" not found.`);
      return;
    }
    if (!(node instanceof Camera3D)) {
      console.warn(`[SceneService] setActiveCamera: node "${nodeId}" is not a Camera3D.`);
      return;
    }
    node.camera.layers.disableAll();
    node.camera.layers.enable(LAYER_3D);
    this.delegate.setActiveCameraNode(node);
  }

  /**
   * Returns the currently active Camera3D node, or null if none is set.
   *
   * Example usage in a script:
   * ```ts
   * const cam = this.scene?.getActiveCamera();
   * if (cam) cam.fov = 75;
   * ```
   */
  getActiveCamera(): Camera3D | null {
    return this.delegate?.getActiveCameraNode() ?? null;
  }

  /**
   * Returns the currently active {@link Camera2D} node driving the 2D pass, or
   * null when no 2D camera is present. Used by the juice API to route
   * `shake('camera2d')` and to fall back for `shake('camera')` in pure-2D scenes.
   */
  getActiveCamera2D(): Camera2D | null {
    return this.delegate?.getActiveCamera2DNode() ?? null;
  }

  // ── Node addressing ───────────────────────────────────────────────────────
  //
  // Unified scene-wide node lookup for scripts. Prefer `findNode()` which
  // resolves a query as an id, a name, or a slash-separated path of names.

  /** Root nodes of the running scene. */
  getRootNodes(): NodeBase[] {
    return this.delegate?.getRootNodes() ?? [];
  }

  /** Find a node anywhere in the scene by its unique id. */
  findNodeById(id: string): NodeBase | null {
    return this.delegate?.findNodeById(id) ?? null;
  }

  /** Find the first node anywhere in the scene whose name matches. */
  findNodeByName(name: string): NodeBase | null {
    for (const root of this.getRootNodes()) {
      const match = root.findByName(name);
      if (match) {
        return match;
      }
    }
    return null;
  }

  /**
   * Resolve a slash-separated path of node names from the scene roots
   * (e.g. `"UI/Panel/Title"`). The first segment matches a root node.
   */
  findNodeByPath(path: string): NodeBase | null {
    const segments = path
      .split('/')
      .map(segment => segment.trim())
      .filter(segment => segment.length > 0);
    if (segments.length === 0) {
      return null;
    }

    const [first, ...rest] = segments;
    const rootMatch = this.getRootNodes().find(root => root.name === first) ?? null;
    if (!rootMatch) {
      return null;
    }
    return rest.length === 0 ? rootMatch : rootMatch.findByPath(rest.join('/'));
  }

  /**
   * Unified node lookup: resolves a query that is a node id, a node name, or a
   * slash-separated path of names. This is the recommended way for scripts to
   * reference other nodes.
   */
  findNode(query: string): NodeBase | null {
    if (query.includes('/')) {
      return this.findNodeByPath(query);
    }
    const found = this.lookupNode(query);
    // Said once per query: a null from a typo or a renamed id otherwise surfaces three systems
    // later as "the menu never hid" (core-tests/game17). smoke reports it as W_SMOKE_CONSOLE_WARN.
    if (!found && this.getRootNodes().length > 0 && !this.missedQueries.has(query)) {
      this.missedQueries.add(query);
      console.warn(
        `[pix3] scene.findNode("${query}") found no node (no id, name or prefab root id).`
      );
    }
    return found;
  }

  private readonly missedQueries = new Set<string>();

  /**
   * {@link findNode} without its warning — for the engine's own resolvers (juice, tweens,
   * cutscenes), which say what they could not reach in their own words.
   * @internal
   */
  lookupNode(query: string): NodeBase | null {
    if (query.includes('/')) {
      return this.findNodeByPath(query);
    }
    const remembered = this.idLookups.get(query);
    if (remembered && remembered.nodeId === query && this.isInRunningGraph(remembered)) {
      return remembered;
    }
    const byId = this.findNodeById(query);
    if (byId) {
      this.idLookups.set(query, byId);
      return byId;
    }
    this.idLookups.delete(query);
    return this.findNodeByName(query) ?? this.findPrefabRootByAuthoredId(query);
  }

  /**
   * Nodes found by id, remembered: `findNodeById` walks the whole tree, and a HUD script asking
   * for its few dozen labels and buttons every tick spent most of its time there (Skyways: ~0.5 ms
   * a tick). A remembered node is returned while it is still in the running graph (a freed or
   * detached node, or the previous scene's, is looked up again). Ids are unique
   * in a scene, so the answer is the one the walk would give. Name and prefab-id queries are not
   * remembered: a later node could be the first match.
   */
  private readonly idLookups = new Map<string, NodeBase>();

  private isInRunningGraph(node: NodeBase): boolean {
    let top = node;
    while (top.parentNode) top = top.parentNode;
    return this.getRootNodes().includes(top);
  }

  /**
   * An instanced prefab's root takes the INSTANCE's id (`menu-overlay`), so the id written in the
   * prefab file (`menu-layer`) found nothing — a script holding the prefab's own id got null and a
   * menu never hid, with no word from check, smoke or play (core-tests/game17). The first instance
   * root whose prefab root carried `id`, in tree order.
   */
  private findPrefabRootByAuthoredId(id: string): NodeBase | null {
    let found: NodeBase | null = null;
    const visit = (node: NodeBase): void => {
      if (found) return;
      const marker = (
        node.metadata as { __pix3Prefab?: { localId?: unknown; instanceRootId?: unknown } }
      ).__pix3Prefab;
      if (marker && marker.instanceRootId === node.nodeId && marker.localId === id) {
        found = node;
        return;
      }
      for (const child of node.children) if (child instanceof NodeBase) visit(child);
    };
    for (const root of this.getRootNodes()) {
      if (root instanceof NodeBase) visit(root);
      if (found) break;
    }
    return found;
  }

  // ── Groups (spec §6.19) ───────────────────────────────────────────────────
  //
  // Membership is the nodes' own `groups` set (`node.addToGroup` / `removeFromGroup`, the scene
  // file's `groups: []`), read at call time — there is no index to keep in sync, so a node added
  // to a group, spawned, freed or carried in by `changeScene` is seen on the next query.

  /**
   * Every node of the running scene in `group`, in tree order (depth-first, parents before their
   * children, roots in order). Empty outside a running game. The autoloads' hidden root is not
   * part of the scene, as for {@link findNode}.
   */
  getNodesInGroup(group: string): NodeBase[] {
    const name = group.trim();
    const found: NodeBase[] = [];
    if (!name) {
      return found;
    }
    const visit = (node: NodeBase): void => {
      if (node.groups.has(name)) {
        found.push(node);
      }
      for (const child of node.children) {
        if (child instanceof NodeBase) {
          visit(child);
        }
      }
    };
    for (const root of this.getRootNodes()) {
      visit(root);
    }
    return found;
  }

  /**
   * Godot's `call_group`: call `method(...args)` on every component of every node in `group` that
   * has a function of that name (the node list is taken before the first call, so a method that
   * frees or regroups nodes does not change who is called). A component without the method is
   * skipped; when the group has nodes but none of their components has it, one warning names the
   * group and the method. Returns how many calls were made.
   */
  callGroup(group: string, method: string, ...args: unknown[]): number {
    const nodes = this.getNodesInGroup(group);
    let called = 0;
    for (const node of nodes) {
      for (const component of [...node.components]) {
        const candidate: unknown = Reflect.get(component, method);
        if (typeof candidate === 'function') {
          (candidate as (...values: unknown[]) => unknown).apply(component, args);
          called += 1;
        }
      }
    }
    if (nodes.length > 0 && called === 0) {
      console.warn(
        `[SceneService] callGroup("${group}", "${method}"): no component of the ${nodes.length} node(s) in the group has that method.`
      );
    }
    return called;
  }

  /**
   * Returns the internal orthographic camera used for 2D UI rendering.
   */
  getUICamera(): import('three').Camera | null {
    return this.delegate?.getUICamera() ?? null;
  }

  getAudioService(): AudioService | null {
    return this.delegate?.getAudioService() ?? null;
  }

  getAssetLoader(): AssetLoader | null {
    return this.delegate?.getAssetLoader() ?? null;
  }

  getResourceManager(): ResourceManager | null {
    return this.delegate?.getResourceManager() ?? null;
  }

  getECSService(): ECSService | null {
    return this.delegate?.getECSService() ?? null;
  }

  raycastViewport(normalizedX: number, normalizedY: number): SceneRaycastHit | null {
    return this.delegate?.raycastViewport(normalizedX, normalizedY) ?? null;
  }

  reportFrameProfilerActivities(activities: readonly FrameProfilerActivity[]): void {
    this.delegate?.reportFrameProfilerActivities(activities);
  }

  // ── Viewport APIs ───────────────────────────────────────────────────────────

  setViewportSize(width: number, height: number): void {
    this.viewportWidth = Number.isFinite(width) ? Math.max(0, Math.round(width)) : 0;
    this.viewportHeight = Number.isFinite(height) ? Math.max(0, Math.round(height)) : 0;

    // The same screen shows another part of the design after `setDesignFit`.
    const logical = this.getLogicalCameraSize();
    const viewport = `${this.viewportWidth}x${this.viewportHeight} ${logical.width}x${logical.height}`;
    if (viewport === this.announcedViewport) return;
    this.announcedViewport = viewport;

    const info = this.getViewportInfo();
    for (const listener of this.viewportListeners) {
      listener(info);
    }
  }

  getViewportInfo(): ViewportInfo {
    const dimensions = this.resolveViewportDimensions();
    const orientation: ViewportOrientation =
      dimensions.width >= dimensions.height ? 'landscape' : 'portrait';

    return {
      width: dimensions.width,
      height: dimensions.height,
      orientation,
      aspect: dimensions.height > 0 ? dimensions.width / dimensions.height : 1,
    };
  }

  getViewportSize(): { width: number; height: number } {
    const info = this.getViewportInfo();
    return { width: info.width, height: info.height };
  }

  getLogicalCameraSize(): { width: number; height: number } {
    return this.delegate?.getLogicalCameraSize() ?? this.getViewportSize();
  }

  /**
   * How the design size (`viewportBaseSize`) meets a small or turned screen — for a HUD anchored
   * to the screen's edges over a 3D (or camera-driven) world. `orientation: 'adaptive'` lays the
   * 2D layer out against the design with its sides swapped on a screen of the other orientation
   * (a landscape 1920×1080 HUD on a portrait phone: width / 1080 instead of width / 1920).
   * `minScale` is the least CSS px a design pixel is drawn at: `0.45` keeps a 100 px button at
   * 45 CSS px on any phone, and the layer then shows less of the design instead of shrinking it.
   * A 2D world laid out in design pixels keeps the defaults. Call once, from `onStart`.
   */
  setDesignFit(fit: { orientation?: 'fixed' | 'adaptive'; minScale?: number }): void {
    this.delegate?.setDesignFit?.(fit);
  }

  getOrientation(): ViewportOrientation {
    return this.getViewportInfo().orientation;
  }

  isPortrait(): boolean {
    return this.getOrientation() === 'portrait';
  }

  isLandscape(): boolean {
    return this.getOrientation() === 'landscape';
  }

  onViewportChanged(listener: ViewportChangeListener): () => void {
    this.viewportListeners.add(listener);
    listener(this.getViewportInfo());

    return () => {
      this.viewportListeners.delete(listener);
    };
  }

  /**
   * Switch to a different camera with a fade-to-black transition.
   * Timeline: fadeOut → (camera switch at black) → fadeIn.
   *
   * @param nodeId          ID of the Camera3D node to switch to
   * @param fadeOutDuration Duration of the fade-to-black in seconds (default 0.5)
   * @param fadeInDuration  Duration of the fade-from-black in seconds (default 0.5)
   * @param onComplete      Optional callback fired after the fade-in completes
   */
  switchCameraWithFade(
    nodeId: string,
    fadeOutDuration: number = 0.5,
    fadeInDuration: number = 0.5,
    onComplete?: () => void
  ): void {
    this.fadeToBlack(fadeOutDuration, () => {
      this.setActiveCamera(nodeId);
      this.fadeFromBlack(fadeInDuration, onComplete);
    });
  }

  // ── Scene transitions ─────────────────────────────────────────────────────

  /**
   * Swap the running scene to a different `.pix3scene` file, with an optional
   * fade transition. Godot analogue: `get_tree().change_scene_to_file()`.
   *
   * The target file is read fresh from disk/bundle, so it works identically in
   * the editor's play-mode and in exported builds. The old scene keeps running
   * (under the black overlay) until the new scene parses successfully — a
   * missing or invalid file fades back in and rejects instead of stranding a
   * dead black screen. Loading the *saved* file means unsaved edits to the
   * target scene in an open editor tab won't appear until saved.
   *
   * Overlapping calls are ignored (a warning names it) and return the in-flight
   * transition's promise, so a double-clicked PLAY button is harmless.
   *
   * @param path       Target scene path; the `res://` prefix is optional.
   * @param options    {@link ChangeSceneOptions}.
   */
  async changeScene(path: string, options: ChangeSceneOptions = {}): Promise<void> {
    const delegate = this.delegate;
    if (!delegate) {
      throw new Error('[SceneService] changeScene: no scene is running.');
    }
    if (this.changeScenePromise) {
      console.warn('[SceneService] changeScene ignored: a scene change is already in progress.');
      return this.changeScenePromise;
    }

    // The fade runs on wall-clock time. Under stepped time (smoke, game_run) the frames race ahead
    // of it — a whole smoke run is ~75 ms — so the new scene would never load inside the run: the
    // change happens at once instead, which is what stepped time means for a transition.
    const transition = delegate.isRealtime?.() === false ? 'none' : (options.transition ?? 'fade');
    const durationSec = Math.max(0, options.durationSec ?? 0.3);

    const run = async (): Promise<void> => {
      if (transition === 'fade') {
        await this.awaitFade('out', durationSec);
      }
      try {
        // Old scene keeps ticking under the overlay; it stops only once the new
        // graph has parsed and the runner swaps to it inside loadAndStartScene.
        await delegate.loadAndStartScene(path);
      } catch (error) {
        console.error('[SceneService] changeScene failed:', error);
        if (transition === 'fade') {
          // Reveal the still-running old scene rather than leaving a black screen.
          this.fadeFromBlack(durationSec);
        }
        throw error;
      }
      options.onLoaded?.();
      if (transition === 'fade') {
        await this.awaitFade('in', durationSec);
      }
    };

    this.changeScenePromise = run().finally(() => {
      this.changeScenePromise = null;
    });
    return this.changeScenePromise;
  }

  /**
   * Await a fade in one direction. `cancelFade()` (fired when a competing fade
   * starts) drops the pending `onComplete` silently, so a wall-clock fallback
   * guarantees the returned promise still settles — otherwise the
   * {@link changeScene} re-entrancy guard could wedge forever.
   */
  private awaitFade(direction: 'out' | 'in', durationSec: number): Promise<void> {
    return new Promise<void>(resolve => {
      let settled = false;
      const settleOnce = (): void => {
        if (settled) {
          return;
        }
        settled = true;
        resolve();
      };
      if (direction === 'out') {
        this.fadeToBlack(durationSec, settleOnce);
      } else {
        this.fadeFromBlack(durationSec, settleOnce);
      }
      setTimeout(settleOnce, durationSec * 1000 + 100);
    });
  }

  // ── Screen fades ────────────────────────────────────────────────────────────

  /**
   * Fade the screen to black over the given duration in seconds.
   * Overlaps any existing fade.
   */
  fadeToBlack(duration: number, onComplete?: () => void): void {
    this.ensureFadeOverlay();
    if (!this.fadeOverlay) return;
    const currentOpacity = parseFloat(this.fadeOverlay.style.opacity ?? '0');
    this.cancelFade();
    this.animateFade(currentOpacity, 1, duration, onComplete);
  }

  /**
   * Fade the screen from black over the given duration in seconds.
   * Overlaps any existing fade.
   */
  fadeFromBlack(duration: number, onComplete?: () => void): void {
    this.ensureFadeOverlay();
    if (!this.fadeOverlay) return;
    const currentOpacity = parseFloat(this.fadeOverlay.style.opacity ?? '1');
    this.cancelFade();
    this.animateFade(currentOpacity, 0, duration, onComplete);
  }

  /**
   * Instantly set the screen overlay opacity (0 = transparent, 1 = fully black).
   * Useful for snapping to a specific fade state without animation.
   */
  setFadeOpacity(opacity: number): void {
    this.ensureFadeOverlay();
    if (!this.fadeOverlay) return;
    this.cancelFade();
    this.fadeOverlay.style.opacity = String(Math.max(0, Math.min(1, opacity)));
  }

  // ── Impact flash ──────────────────────────────────────────────────────────

  /**
   * Full-screen impact flash: snap a colored overlay to `intensity`, then fade
   * it to transparent over `durationSec`. Uses a dedicated overlay independent
   * of the fade-to-black one, so a flash never cancels a camera-transition
   * fade. Runs on the runner's unscaled time ({@link GameTime.unscaledElapsedSec}), so it still
   * plays while the game is frozen by a hitstop — exactly what an impact needs — yet stops with a
   * pause and steps with fixed ticks: on wall-clock time it was gone before a bot's picture of
   * that frame was taken (core-tests/game14). Without a runner it falls back to wall-clock time.
   * Nothing at all under `app.reducedMotion`.
   */
  flash(options: FlashOptions = {}): void {
    const color =
      typeof options.color === 'string' && options.color.trim() ? options.color.trim() : '#ffffff';
    const intensity = Math.max(0, Math.min(1, options.intensity ?? 1));
    const durationSec = Math.max(0, options.durationSec ?? 0.2);

    // Reduced motion: no full-screen flash at all (a photosensitivity trigger, not just motion).
    if (this.app.reducedMotion) return;
    this.ensureFlashOverlay();
    const overlay = this.flashOverlay;
    if (!overlay) {
      return;
    }

    this.cancelFlash();
    overlay.style.background = color;

    if (intensity <= 0) {
      overlay.style.opacity = '0';
      return;
    }

    overlay.style.opacity = String(intensity);

    const durationMs = durationSec * 1000;
    if (durationMs === 0) {
      overlay.style.opacity = '0';
      return;
    }

    const runnerTime = this.delegate?.getGameTime() ?? null;
    const clockMs = (): number =>
      runnerTime ? runnerTime.unscaledElapsedSec * 1000 : performance.now();
    const startTime = clockMs();
    const step = (): void => {
      const t = Math.min((clockMs() - startTime) / durationMs, 1);
      overlay.style.opacity = String(intensity * (1 - t));
      if (t < 1) {
        this.flashAnimationId = requestAnimationFrame(step);
      } else {
        this.flashAnimationId = null;
      }
    };
    this.flashAnimationId = requestAnimationFrame(step);
  }

  // ── Internals ───────────────────────────────────────────────────────────────

  private ensureFlashOverlay(): void {
    if (this.flashOverlay) {
      return;
    }

    const parent = this.canvas?.parentElement;
    if (!parent) {
      console.warn('[SceneService] Cannot create flash overlay: canvas has no parent element.');
      return;
    }

    const parentStyle = getComputedStyle(parent);
    if (parentStyle.position === 'static') {
      parent.style.position = 'relative';
    }

    this.flashOverlay = document.createElement('div');
    this.flashOverlay.style.cssText = [
      'position: absolute',
      'inset: 0',
      'background: #ffffff',
      'opacity: 0',
      'pointer-events: none',
      // Above the fade-to-black overlay (9999) so an impact flash reads on top.
      'z-index: 10000',
    ].join('; ');

    parent.appendChild(this.flashOverlay);
  }

  private cancelFlash(): void {
    if (this.flashAnimationId !== null) {
      cancelAnimationFrame(this.flashAnimationId);
      this.flashAnimationId = null;
    }
  }

  private ensureFadeOverlay(): void {
    if (this.fadeOverlay) return;

    const parent = this.canvas?.parentElement;
    if (!parent) {
      console.warn('[SceneService] Cannot create fade overlay: canvas has no parent element.');
      return;
    }

    // Ensure the parent has a positioning context so `position: absolute` works
    const parentStyle = getComputedStyle(parent);
    if (parentStyle.position === 'static') {
      parent.style.position = 'relative';
    }

    this.fadeOverlay = document.createElement('div');
    this.fadeOverlay.style.cssText = [
      'position: absolute',
      'inset: 0',
      'background: #000000',
      'opacity: 0',
      'pointer-events: none',
      'z-index: 9999',
    ].join('; ');

    parent.appendChild(this.fadeOverlay);
  }

  private cancelFade(): void {
    if (this.fadeAnimationId !== null) {
      cancelAnimationFrame(this.fadeAnimationId);
      this.fadeAnimationId = null;
    }
  }

  private animateFade(from: number, to: number, duration: number, onComplete?: () => void): void {
    if (!this.fadeOverlay) return;
    const overlay = this.fadeOverlay;
    const durationMs = Math.max(0, duration * 1000);

    if (durationMs === 0) {
      overlay.style.opacity = String(to);
      onComplete?.();
      return;
    }

    const startTime = performance.now();

    const step = (now: number): void => {
      const elapsed = now - startTime;
      const t = Math.min(elapsed / durationMs, 1);
      // Simple linear interpolation; easing can be added here if desired
      overlay.style.opacity = String(from + (to - from) * t);

      if (t < 1) {
        this.fadeAnimationId = requestAnimationFrame(step);
      } else {
        this.fadeAnimationId = null;
        onComplete?.();
      }
    };

    this.fadeAnimationId = requestAnimationFrame(step);
  }

  private resolveViewportDimensions(): { width: number; height: number } {
    if (this.viewportWidth > 0 && this.viewportHeight > 0) {
      return {
        width: this.viewportWidth,
        height: this.viewportHeight,
      };
    }

    // The runner has not measured the screen yet (an ECS world's `initialize` in the first scene).
    const { clientWidth = 0, clientHeight = 0 } = this.canvas ?? {};
    if (clientWidth > 0 && clientHeight > 0) return { width: clientWidth, height: clientHeight };
    return typeof window === 'undefined'
      ? { width: 0, height: 0 }
      : { width: window.innerWidth, height: window.innerHeight };
  }
}
