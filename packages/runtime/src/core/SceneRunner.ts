import {
  Camera,
  Scene,
  OrthographicCamera,
  Color,
  Quaternion,
  Raycaster,
  Vector2,
  Vector3,
  type Material,
  type Object3D,
} from 'three';
import { flatPass } from './flat-pass';
import { ProgramKeeper } from './program-keeper';
import { ProgramFinisher, drawablesOf, type Drawable, type WarmProgram } from './shader-warmup';
import { SceneManager } from './SceneManager';
import { RuntimeRenderer } from './RuntimeRenderer';
import { InputService } from './InputService';
import { SceneService, type FrameProfilerActivity } from './SceneService';
import type { NetworkService } from '../net/NetworkService';
import { AudioService } from './AudioService';
import { AssetLoader } from './AssetLoader';
import { loadProjectFonts, type ProjectFontFaceSpec } from './ProjectFontLoader';
import { SeededRandom } from './seeded-random';
import { applyComponentConfig } from './component-hydration';
import { ResourceManager } from './ResourceManager';
import { Camera3D } from '../nodes/3D/Camera3D';
import { NodeBase } from '../nodes/NodeBase';
import { Node2D, type Node2DSafeInsets } from '../nodes/Node2D';
import { Camera2D, findActiveCamera2D } from '../nodes/2D/Camera2D';
import { Sprite3D } from '../nodes/3D/Sprite3D';
import { AnimatedSprite3D } from '../nodes/3D/AnimatedSprite3D';
import { Particles3D } from '../nodes/3D/Particles3D';
import { InstancedMesh3D } from '../nodes/3D/InstancedMesh3D';
import { AudioPlayer } from '../nodes/AudioPlayer';
import type { DirectionalLightNode } from '../nodes/3D/DirectionalLightNode';
import { PostProcess } from '../nodes/PostProcess';
import { WorldEnvironment, WorldLook } from '../nodes/WorldEnvironment';
import { GeometryMesh } from '../nodes/3D/GeometryMesh';
import { PostProcessingPipeline } from './PostProcessingPipeline';
import { findActivePostProcess } from './active-post-process';
import { LAYER_3D, LAYER_2D, LAYER_2D_OVERLAY } from '../constants';
import { assign2DRenderOrder, type RenderOrder2DSink } from './render-order-2d';
import { assign2DLayers, hasVisibleOverlay2D } from './assign-2d-layers';
import { batch2DProbe, Batch2DSystem, type Batch2DStats, type OrderedMesh2D } from './batch-2d';
import { LocalizationService } from './localization/LocalizationService';
import type { LocalizationConfig } from './localization/localization-types';
import { setActiveLocalization, getActiveLocalization } from './localization/active-localization';
import { applyLocaleToTree } from './localization/apply-locale-to-tree';
import { ECSService } from './ECSService';
import { AutoloadHost } from './autoloads';
import type { AutoloadConfig } from './ProjectManifest';
import type { ScriptRegistry } from './ScriptRegistry';
import type { SceneRaycastHit } from './raycast';
import {
  registerRuntimeSceneRoot,
  isPhysicsDebugEnabled,
  isDirectionAxesEnabled,
  reportScriptError,
  describeThrown,
} from './game-debug';
import { PhysicsDebugOverlay } from './physics-debug-overlay';
import { DirectionAxesOverlay } from './direction-axes-overlay';
import { worldToCanvasLogical, worldToCanvasThroughCamera } from './world-to-canvas';
import { GameTime } from './GameTime';
import { PaintGate, type PaintPolicy } from './PaintGate';
import type { RunInput, RunTap } from './run-tap';
import {
  DEFAULT_RUNTIME_TIME_CONFIG,
  resolveRuntimeTimeConfig,
  type ResolvedRuntimeTimeConfig,
  type RuntimeTimeConfig,
} from './runtime-time';
import { playable } from './PlayableSdk';
import { appLifecycle, type AppLifecycleChange } from './AppLifecycle';
import type { StorageOpenOptions, StorageRunMode } from './GameStorage';
import { platformHost, type AdRunOutcome, type PlatformHost } from './platform-host';
import { disconnectSignalTargetEverywhere } from './signal-target-links';

/** The frame source of {@link SceneRunner}'s loop — `requestAnimationFrame`'s contract. */
export interface RunnerFrameScheduler {
  request(callback: (timestampMs: number) => void): number;
  cancel(handle: number): void;
}

/** Resolved at call time, so a test's stubbed `requestAnimationFrame` is what runs. */
const DEFAULT_FRAME_SCHEDULER: RunnerFrameScheduler = {
  request: callback => requestAnimationFrame(callback),
  cancel: handle => cancelAnimationFrame(handle),
};

/**
 * Below this slow-mo base scale the audio mixer blends to the `'muffled'`
 * snapshot. Compared against `gameTime.baseScale` (hitstop-independent) so an
 * 80 ms micro-freeze never touches the filter.
 */
const SLOWMO_MUFFLE_THRESHOLD = 0.999;

/** Shared empty list so the per-frame activity reset allocates nothing. */
const NO_FRAME_PROFILER_ACTIVITIES: readonly FrameProfilerActivity[] = Object.freeze([]);

/**
 * Per-frame stats handed to `subscribeFrameStats` listeners, exact for the frame they describe.
 * (Draw-call / memory counters are `RuntimeRenderer.getStatsSnapshot()`, the active sounds
 * `AudioService.getActivePlaybackSnapshot()` — read on demand, not copied into every frame.)
 */
export interface SceneRunnerFrameSample {
  readonly dt: number;
  readonly elapsedTime: number;
  readonly frameNumber: number;
  readonly logicMs: number;
  readonly renderMs: number;
  /**
   * WORK time only — literally `logicMs + renderMs`. **This is NOT the frame
   * duration**; `dt` is. A readout that showed `Frame 16.7 ms` next to a
   * `logic 0.3 + render 1.1` breakdown once made a real 50-90 ms hitch hunt
   * useless, because it never said that the other ~15 ms was not the game's
   * work at all (the main thread was idle; frames were simply delivered late).
   * Kept under its original name for compatibility — read {@link unaccountedMs}
   * and {@link rafLatenessMs} to find out where a frame actually went.
   */
  readonly totalFrameMs: number;
  /**
   * `max(0, dt*1000 - (logicMs + renderMs))` — wall-clock time inside this frame
   * that the runner did not spend on its own logic or paint: browser compositing,
   * GC, another tab's work, a synchronous shader-program link, or just an idle
   * main thread waiting on a late vsync. When this dominates a long frame, the
   * honest readout is "the game was not the bottleneck".
   *
   * In non-realtime time modes `dt` is the *authored* `fixedDeltaSec` rather than
   * wall clock, so this number describes the simulated frame, not the real one.
   */
  readonly unaccountedMs: number;
  /**
   * `performance.now()` at the rAF callback's entry minus the rAF timestamp the
   * browser handed that callback: how late the frame was delivered, before the
   * runner did anything at all. A large value next to small `logicMs`/`renderMs`
   * is the signature of "not us" — the frame was already late when we got it.
   *
   * `0` for ticks not driven by rAF (manual `stepFrames`, the paint-once call
   * after `startScene`), and identical for every tick of one animation frame in
   * `fixed` mode, since the whole batch shares one callback.
   */
  readonly rafLatenessMs: number;
  /** This frame's `FrameProfiler` reports (exact per frame); absent when nothing reported. */
  readonly profilerActivities?: readonly FrameProfilerActivity[];
}

type SceneRunnerFrameListener = (sample: SceneRunnerFrameSample) => void;

/**
 * Normalize a scene path to the res://-relative form used as a resource key:
 * back-slashes → forward, a leading `res://` stripped, leading slashes trimmed.
 * No extension is appended — callers pass the full `.pix3scene` path.
 */
function normalizeScenePath(path: string): string {
  return path
    .trim()
    .replace(/\\/g, '/')
    .replace(/^res:\/\//i, '')
    .replace(/^\/+/, '');
}

/**
 * The longest realtime tick, seconds. A frame that took longer (a hitch, a debugger stop, rAF
 * resuming after the page was hidden while held) is played as this much time, so tweens, scripts
 * and ECS never get the whole gap at once. Fixed and manual ticks are exact and not capped.
 */
export const MAX_REALTIME_DELTA_SEC = 0.1;

/**
 * Why the runner's loop is halted; time and audio run only while none holds. `host` is
 * {@link SceneRunner.pause} (a host, the bot's screenshot, the debug overlay), `background` the
 * page being hidden (`AppLifecycle`), `ad` a full-screen ad.
 */
export type RunnerPauseReason = 'host' | 'background' | 'ad';

/**
 * Wall-clock deltas for realtime ticks — `THREE.Clock`'s `start`/`stop`/`getDelta`, without its
 * "This module has been deprecated" line on every play in the console an agent reads. A stopped
 * clock restarts on the next `getDelta` and reports 0, as `Clock` with `autoStart` did.
 */
class WallClock {
  private last: number | null = null;

  start(): void {
    this.last = performance.now();
  }

  stop(): void {
    this.last = null;
  }

  getDelta(): number {
    const now = performance.now();
    const delta = this.last === null ? 0 : (now - this.last) / 1000;
    this.last = now;
    return delta;
  }
}

/** One drawable of a `prepareShaders` call and the pass it belongs to. */
interface ShaderRequest {
  drawable: Drawable;
  pass: DrawPass;
}

/** Who draws an object: the 3D camera, the 2D one, or the overlay pass that no effect touches. */
type DrawPass = '3d' | '2d' | 'overlay';

function drawPassOf(object: Object3D): DrawPass {
  let pass: DrawPass = '3d';
  for (let o: Object3D | null = object; o; o = o.parent) {
    if (o instanceof Node2D && o.isCanvasLayer) return 'overlay';
    if (o instanceof Node2D) pass = '2d';
  }
  if (object.layers.isEnabled(LAYER_2D_OVERLAY)) return 'overlay';
  return object.layers.isEnabled(LAYER_2D) ? '2d' : pass; // a batch of the 2D batcher has no node
}

/**
 * When the running scene is looked over for new shaders after its start (ms): a texture that
 * arrived, a node a script added hidden. A material whose picture loads late changes its program.
 */
const WARM_UP_AGAIN_MS = [300, 1000, 3000];

export class SceneRunner implements PlatformHost {
  private readonly sceneManager: SceneManager;
  private readonly renderer: RuntimeRenderer;
  private readonly assetLoader: AssetLoader;
  private readonly inputService: InputService;
  private readonly sceneService: SceneService;
  private readonly ecsService: ECSService;
  /** The session's autoload singletons: built on the first start, kept across `changeScene`. */
  private readonly autoloads = new AutoloadHost();
  private readonly audioService: AudioService;
  private readonly resourceManager: ResourceManager;
  private readonly clock: WallClock;
  /** Global time-scale controller (hitstop / slow-mo); scales gameplay dt. */
  private readonly gameTime = new GameTime();
  /** True while the mixer is in the slow-mo `'muffled'` snapshot (edge-triggered). */
  private audioMuffled = false;
  private readonly raycaster = new Raycaster();
  private readonly raycastPointer = new Vector2();
  private animationFrameId: number | null = null;
  /** Where the realtime/fixed loop gets its frames (rAF unless the host swaps it). */
  private frameScheduler: RunnerFrameScheduler = DEFAULT_FRAME_SCHEDULER;
  private isRunning: boolean = false;
  private fixedTimeAccumulator = 0;
  private elapsedTime = 0;
  private frameNumber = 0;
  /** Frame-driver contract (§5.1). Owned here; hosts only forward values in. */
  private timeConfig: ResolvedRuntimeTimeConfig = { ...DEFAULT_RUNTIME_TIME_CONFIG };
  /** Ticks executed since the last paint — drives `renderEveryNTicks`. */
  private ticksSinceRender = 0;
  private paintPolicy: Required<PaintPolicy> = {
    onChange: false,
    maxFps: 0,
    cadence: 'even',
    heartbeatSec: 1,
  };
  private paintGate: PaintGate | null = null;
  /** Real seconds since the last paint (the heartbeat). */
  private unpaintedSec = 0;
  private paintedFrames = 0;
  /** `RuntimeRenderer.sizeRevision` of the last paint: another one means a cleared canvas. */
  private paintedSizeRevision = 0;
  private readonly forcePaint = (): void => this.paintGate?.force();
  /** A face landed after the captions were drawn: a project's font, or one of the page's own CSS. */
  private readonly repaintCaptions = (): void => {
    if (this.runtimeGraph) repaintLabels(this.runtimeGraph.rootNodes);
  };
  /** True for the duration of {@link runOneTick} — reentrancy guard for `stepFrames`. */
  private inTick = false;
  /** {@link setRunTap}: a run recording or a replay, told of every tick and external input. */
  private runTap: RunTap | null = null;
  /** The scene the next {@link runGraph} starts (for the run tap). */
  private startingScenePath: string | null = null;
  /** Scene loads and prefab spawns in flight ({@link pendingLoads}). */
  private loadsInFlight = 0;
  /** True while the master bus is silenced because the mode is not `'realtime'`. */
  private audioSilenced = false;
  /** Master volume captured when silencing, restored when the mode returns to realtime. */
  private masterVolumeBeforeSilence = 1;

  private scene: Scene;
  private activeCamera: Camera3D | null = null;
  /** Highest-priority visible Camera2D driving the 2D ortho pass (null = identity). */
  private activeCamera2D: Camera2D | null = null;
  private readonly scratchShake2D = new Vector2();
  private orthographicCamera: OrthographicCamera;
  /** Fixed overlay camera for CanvasLayer2D content (identity, LAYER_2D_OVERLAY,
   * never Camera2D-driven); rendered after post-processing. */
  private overlayCamera: OrthographicCamera;
  /** True this frame when the scene contains a CanvasLayer2D boundary — gates
   * the extra overlay render/raycast passes. */
  private overlay2DActive = false;
  private readonly billboardQuaternion = new Quaternion();
  private readonly billboardPosition = new Vector3();
  private viewportSize = { width: 0, height: 0 };
  /** Canvas CSS size maintained by a ResizeObserver so the render loop never
   * queries `clientWidth`/`clientHeight` per frame — those force a synchronous
   * reflow of the host document whenever anything invalidated layout that frame
   * (in-editor that's practically every frame while HUD panels update). */
  private canvasCssSize: { width: number; height: number } | null = null;
  private canvasSizeObserver: ResizeObserver | null = null;
  /** The observer has reported: until then, and where there is none, the box is read each frame. */
  private canvasSizeReported = false;
  private observedCanvas: HTMLCanvasElement | null = null;
  /** Adaptive logical camera dimensions computed from viewportBaseSize + viewport aspect. */
  private logicalCameraSize = { width: 1, height: 1 };
  private readonly rootLayoutAuthoredSize: { width: number; height: number };
  /** `adaptive`: the design size is read with its sides swapped when the screen is the other way up. */
  private designOrientation: 'fixed' | 'adaptive' = 'fixed';
  /** The least CSS px a design pixel may be drawn at; 0 = no floor. */
  private designMinScale = 0;
  private readonly frameListeners = new Set<SceneRunnerFrameListener>();
  /**
   * How late the browser delivered the animation frame currently being run —
   * see {@link SceneRunnerFrameSample.rafLatenessMs}. Sampled once in
   * {@link tick} (before any frame work) and read by every tick of that frame.
   */
  private currentRafLatenessMs = 0;
  private currentFrameProfilerActivities: readonly FrameProfilerActivity[] =
    NO_FRAME_PROFILER_ACTIVITIES;
  /** Lazily created collider wireframe overlay (only while physics debug is on). */
  private physicsDebugOverlay: PhysicsDebugOverlay | null = null;
  /** Separate instance: the 2D solver's wireframe uses the orthographic camera. */
  private physics2DDebugOverlay: PhysicsDebugOverlay | null = null;
  /** Lazily created direction-axis gizmo overlay (only while axes debug is on). */
  private directionAxesOverlay: DirectionAxesOverlay | null = null;
  /** Lazily created post-processing composer (only while a PostProcess node is
   * active). Null when no effects are enabled — then the plain two-pass path runs. */
  private postFx: PostProcessingPipeline | null = null;
  /** Made when the running scene has a WorldEnvironment; a game without one never has it. */
  private worldLook: WorldLook | null = null;
  /** Phase-3 2D quad batcher (only while enabled). Rebuilt from a fresh scene. */
  private batch2D: Batch2DSystem | null = null;
  /**
   * Shader programs held for the session (`holdShaderPrograms`); `null` once it turned out there
   * is no WebGL renderer (a headless run), `undefined` before the first request.
   */
  private programKeeper: ProgramKeeper | null | undefined = undefined;
  private readonly programFinisher = new ProgramFinisher();
  private warmUpTimers: Array<ReturnType<typeof setTimeout>> = [];
  /** `prepareShaders` calls made before the first frame (`onStart`): the camera is not known yet. */
  private shaderRequests: Array<{ wanted: ShaderRequest[]; resolve: () => void }> | null = null;
  private batch2DEnabled = false;

  /** Play-mode localization: its own instance so a game `setLocale` never leaks
   *  into the editor preview. Created in `runGraph`, torn down in `stop()`. */
  private localization: LocalizationService | null = null;
  /** The active-localization pointer that was live before we started (the editor
   *  preview instance in-editor, or null in exports) — restored on `stop()`. */
  private previousActiveLocalization: LocalizationService | null = null;
  private localizationUnsub: (() => void) | null = null;
  /** `scene.random`: the run's seeded stream. */
  private readonly random = new SeededRandom();
  /** Per-run test settings (`setRunOverrides`); null = the game as authored. */
  private runOverrides: RunOverrides | null = null;
  /** How many ad shows took their outcome from `runOverrides.ads`. */
  private adRunOutcomesTaken = 0;
  /** `setStorage`: whose save `scene.storage` reads before the first `onStart`; null = none. */
  private storageOptions: StorageOpenOptions | null = null;
  /** The project's web fonts (`ProjectManifest.fonts`), injected by the host before
   *  `startScene`; null = nothing to register. */
  private projectFonts: readonly ProjectFontFaceSpec[] | null = null;
  /** Config injected by the host before `startScene` (from the project manifest);
   *  null = no localization block ⇒ an inert default instance. */
  private localizationConfig: LocalizationConfig | null = null;
  /** Locale to seed the play instance with (editor's current preview locale), so
   *  "preview ru → Play" starts in ru; null ⇒ config's `defaultLocale`. */
  private seedLocale: string | null = null;
  /**
   * Reused per-frame collector for the render-order walk → batcher input. The
   * entries are pooled too (overwritten in place, truncated only when the mesh
   * count shrinks): `Batch2DSystem.update` reads them synchronously and retains
   * only `entry.mesh`, never the entry object, so recycling is safe. Before
   * this, a fresh `{mesh, order, overlay, visible}` was allocated per 2D mesh
   * per frame — several hundred objects a frame in SkyDefender.
   */
  private readonly ordered2DBuffer: OrderedMesh2D[] = [];
  private ordered2DCount = 0;
  /** Sink for `assign2DRenderOrder`; a field so the closure is not re-created per frame. */
  private readonly collectOrdered2D: RenderOrder2DSink = (mesh, order, overlay, visible) => {
    if (!(mesh as { isMesh?: boolean }).isMesh) {
      return;
    }
    const entry = this.ordered2DBuffer[this.ordered2DCount];
    if (entry) {
      entry.mesh = mesh as OrderedMesh2D['mesh'];
      entry.order = order;
      entry.overlay = overlay;
      entry.visible = visible;
    } else {
      this.ordered2DBuffer.push({ mesh: mesh as OrderedMesh2D['mesh'], order, overlay, visible });
    }
    this.ordered2DCount++;
  };

  constructor(
    sceneManager: SceneManager,
    renderer: RuntimeRenderer,
    audioService: AudioService,
    assetLoader: AssetLoader,
    rootLayoutAuthoredSize: { width: number; height: number } = { width: 1920, height: 1080 }
  ) {
    this.sceneManager = sceneManager;
    this.renderer = renderer;
    this.assetLoader = assetLoader;
    this.inputService = new InputService();
    this.inputService.setPressPicker((x, y) =>
      Node2D.pressTargetIn(this.runtimeGraph?.rootNodes ?? [], x, y)
    );
    this.sceneService = new SceneService();
    this.ecsService = new ECSService();
    this.audioService = audioService;
    this.resourceManager = assetLoader.getResourceManager();
    this.clock = new WallClock();
    this.scene = new Scene();
    this.rootLayoutAuthoredSize = {
      width: Math.max(1, rootLayoutAuthoredSize.width),
      height: Math.max(1, rootLayoutAuthoredSize.height),
    };
    // Default background
    this.scene.background = new Color('#202020');

    // Setup 2D Camera
    // Initial size 1x1, will be resized immediately
    this.orthographicCamera = new OrthographicCamera(-1, 1, 1, -1, 0.1, 1000);
    this.orthographicCamera.position.z = 100;
    this.orthographicCamera.layers.disableAll();
    this.orthographicCamera.layers.enable(LAYER_2D);

    // Fixed overlay camera (CanvasLayer2D): tracks the main frustum size but
    // stays at identity position/zoom — never driven by Camera2D — and sees
    // only the overlay layer. Rendered clean, after the post-processing pass.
    this.overlayCamera = new OrthographicCamera(-1, 1, 1, -1, 0.1, 1000);
    this.overlayCamera.position.z = 100;
    this.overlayCamera.layers.disableAll();
    this.overlayCamera.layers.enable(LAYER_2D_OVERLAY);

    this.sceneService.setAutoloads(this.autoloads);
    this.bindSceneServiceDelegate();
  }

  /**
   * The project's autoloads (`pix3project.yaml` `autoloads:`), built from `registry` when the
   * session's first scene starts and kept until {@link stop} — a scene change keeps them. Scripts
   * reach them with `this.scene.getAutoload(name)`. Call before the first start; a running
   * session keeps the singletons it built.
   */
  setAutoloads(entries: readonly AutoloadConfig[], registry: ScriptRegistry): void {
    this.autoloads.configure(entries, registry);
  }

  /**
   * Install the host-owned multiplayer session, reachable from scripts as
   * `this.scene.network`. The host constructs it (plan decision D5: the three
   * SceneRunner bootstraps), keeps ownership, and disposes it — the runner only
   * hands it to the SceneService, where it survives every `changeScene`.
   * Nothing auto-connects; a session starts only when something calls
   * `network.connect(...)`.
   */
  setNetworkService(service: NetworkService | null): void {
    this.sceneService.setNetworkService(service);
  }

  /**
   * Enable/disable the Phase-3 2D quad batcher for this runner. Set before
   * `startScene`. When off, the 2D pass is byte-identical to the pre-batching
   * path (source meshes render individually).
   */
  setBatching2DEnabled(enabled: boolean): void {
    this.batch2DEnabled = enabled;
    if (!enabled && this.batch2D) {
      this.batch2D.dispose();
      this.batch2D = null;
    }
  }

  /** Current batcher stats for the last frame, or null when batching is off. */
  getBatch2DStats(): Batch2DStats | null {
    return this.batch2D ? this.batch2D.stats : null;
  }

  /**
   * The web fonts this project ships (`ProjectManifest.fonts`), registered before the first
   * frame. Without them a scene naming a family gets a system substitute — the caption paints
   * at a different width in a different face, which is the gap between a generated UI kit's
   * preview and the game.
   */
  /**
   * Settings for a test run, applied to every scene this runner starts until cleared (`null`):
   * `seed` restarts `scene.random`, `reducedMotion` forces `scene.app.reducedMotion` (at once, page-wide),
   * `storage` is the save the first start reads instead of the real one ({@link setStorage}),
   * `ads` decides every ad show (`platform`), `config` overrides component config —
   * `{ "<nodeId>": { "<componentId>": { key: value } } }`, set through the component's schema like
   * the scene file's `config:` — before the first `onStart`. Hosts pass them only in development
   * (`pix3 play --config/--seed` on the dev server, `pix3 smoke`, the editor's play), never in a
   * build. A node, component or key the scene does not have is a `console.error`, not a silent
   * skip: the loader forgives a file, an override is a test's claim.
   */
  setRunOverrides(overrides: RunOverrides | null): void {
    this.runOverrides = overrides;
    this.adRunOutcomesTaken = 0;
    appLifecycle.setReducedMotion('run', overrides?.reducedMotion ?? null);
  }

  /**
   * The game's save (`scene.storage`): read before the first `onStart` of the next start, from
   * `pix3:<namespace>:save` — or, with `mode` (or a run's `RunOverrides.storage`, which wins), from
   * memory. Null (the default, and a build that stripped the store): nothing is read and
   * `scene.storage`, if touched, is memory only.
   */
  setStorage(options: StorageOpenOptions | null): void {
    this.storageOptions = options;
  }

  /**
   * @internal `platform`: the next show's outcome from `RunOverrides.ads` — one value for every
   * show, or a list by show order (`'unavailable'` past its end); null when the run sets none.
   */
  takeAdRunOutcome(): AdRunOutcome | null {
    const ads = this.runOverrides?.ads;
    if (ads === undefined) return null;
    if (typeof ads === 'string') return ads;
    return ads[this.adRunOutcomesTaken++] ?? 'unavailable';
  }

  /** @internal `platform`: a show that took a run outcome slot ended so (the run tap hears it). */
  noteAdOutcome(outcome: AdRunOutcome): void {
    this.runTap?.input({ kind: 'ad', outcome });
  }

  /** @internal `platform`: see {@link PlatformHost.driven}. */
  get driven(): boolean {
    return (
      this.runOverrides !== null || this.runTap !== null || this.timeConfig.mode !== 'realtime'
    );
  }

  /** @internal `platform`: see {@link PlatformHost.pressing}. */
  get pressing(): boolean {
    return this.inputService.isPointerDown;
  }

  /** @internal `platform`: see {@link PlatformHost.saveNow}. */
  saveNow(): Promise<void> {
    return this.sceneService.flushStorage();
  }

  /** The run's {@link setRunOverrides}, or null. */
  getRunOverrides(): RunOverrides | null {
    return this.runOverrides;
  }

  /**
   * Hear every tick and every input from outside the game — a run recording, or a replay feeding
   * its inputs back (`core/RunTape.ts`); null detaches. One at a time.
   */
  setRunTap(tap: RunTap | null): void {
    this.runTap = tap;
    this.inputService.setRunTap(tap ? input => tap.input(input) : null);
  }

  /**
   * Deliver one external input as it arrives in a page: a pointer, key or wheel event on the canvas,
   * a command from outside the game, a trip to the background, a focus loss. A replay's way in, and
   * a host's without a DOM. `resize` and `ad` are not deliverable (the canvas and the ad run
   * outcomes decide them) and are ignored.
   */
  injectRunInput(input: RunInput): void {
    switch (input.kind) {
      case 'pointer':
      case 'key':
      case 'wheel':
        this.inputService.inject(input);
        return;
      case 'command':
        this.sceneService.commands.dispatchExternal(input.name, input.args);
        return;
      case 'background':
        appLifecycle.simulateBackground(input.awayMs);
        return;
      case 'blur':
        appLifecycle.simulateBlur();
        return;
    }
  }

  /** Scene loads and prefab spawns not finished yet: a replay lets them land before a tick. */
  get pendingLoads(): number {
    return this.loadsInFlight;
  }

  /**
   * @internal A run recording's header: the canvas (CSS px) and pixel ratio, the active locale, and
   * the save this session started from (null when it reads none).
   */
  describeRunStart(): {
    viewport: { width: number; height: number; dpr: number };
    locale: string | null;
    storage: unknown;
  } {
    const canvas = this.measureCanvas();
    return {
      viewport: {
        width: canvas.width,
        height: canvas.height,
        dpr: typeof devicePixelRatio === 'number' ? devicePixelRatio : 1,
      },
      locale: this.localization?.locale ?? null,
      storage: this.storageOptions ? this.sceneService.storage.startSnapshot() : null,
    };
  }

  private applyRunOverrides(graph: { nodeMap: Map<string, NodeBase> }): void {
    const overrides = this.runOverrides;
    if (!overrides) return;
    if (typeof overrides.seed === 'number') this.random.seed(overrides.seed);
    for (const [nodeId, components] of Object.entries(overrides.config ?? {})) {
      const node = graph.nodeMap.get(nodeId) ?? this.findNodeById(nodeId);
      if (!node) {
        console.error(`[pix3] run config: no node "${nodeId}" in the scene.`);
        continue;
      }
      for (const [componentId, values] of Object.entries(components ?? {})) {
        const component = node.components.find(c => c.id === componentId);
        if (!component) {
          const ids = node.components.map(c => c.id).join(', ') || 'none';
          console.error(
            `[pix3] run config: node "${nodeId}" has no component "${componentId}" (its components: ${ids}).`
          );
          continue;
        }
        const unknown = applyComponentConfig(component, values ?? {});
        if (unknown.length > 0) {
          console.error(
            `[pix3] run config: ${nodeId}.${componentId} has no config key ${unknown.map(k => `"${k}"`).join(', ')}.`
          );
        }
      }
    }
  }

  setProjectFonts(fonts: readonly ProjectFontFaceSpec[] | null): void {
    this.projectFonts = fonts && fonts.length > 0 ? fonts : null;
  }

  /**
   * Configure play-mode localization. Call before `startScene`. `config` comes
   * from the project manifest's `localization` block (null = no localization);
   * `seedLocale` is the editor's current preview locale so play starts in it
   * (the player omits it and starts in `config.defaultLocale`).
   */
  setLocalizationConfig(config: LocalizationConfig | null, seedLocale?: string | null): void {
    this.localizationConfig = config;
    this.seedLocale = seedLocale ?? null;
  }

  /**
   * Start running a specific scene.
   * Clears the current scene, loads the new one, and starts the loop.
   */
  private runtimeGraph: import('./SceneManager').SceneGraph | null = null;

  async startScene(sceneId: string): Promise<void> {
    const sourceGraph = this.sceneManager.getSceneGraph(sceneId);
    if (!sourceGraph) {
      console.warn(`[SceneRunner] Scene "${sceneId}" not found.`);
      return;
    }

    const epoch = this.stopEpoch;

    // CLONE: Serialize and parse to create an isolated runtime graph. Done
    // BEFORE stopping (runGraph stops) so a clone failure never kills a running
    // scene — matters for changeScene(), harmless for the initial start.
    let clone: import('./SceneManager').SceneGraph;
    try {
      const serialized = this.sceneManager.serializeScene(sourceGraph);
      clone = await this.sceneManager.parseScene(serialized);
    } catch (err) {
      console.error('[SceneRunner] Failed to clone scene for runtime:', err);
      // Surface to the caller, which reports the failure; returning silently
      // left the game stuck before its first frame.
      throw err;
    }

    if (this.abandonIfStopped(epoch, clone)) {
      return;
    }

    await this.runGraph(clone);
  }

  /**
   * Read a `.pix3scene` by path (res:// prefix optional), parse it, and swap the
   * running scene to it. Used by `SceneService.changeScene`. Parsing goes
   * through `sceneManager.parseScene`, which is a pure passthrough — it does NOT
   * register the graph in the (editor-shared) SceneManager, so the target lives
   * only in this runner's `runtimeGraph`. Throws (leaving the old scene running)
   * if the file is missing or the YAML is invalid.
   */
  async loadAndStartScene(path: string): Promise<void> {
    const epoch = this.stopEpoch;
    const filePath = normalizeScenePath(path);
    this.loadsInFlight += 1;
    try {
      const text = await this.resourceManager.readText(`res://${filePath}`);
      const graph = await this.sceneManager.parseScene(text, { filePath });
      if (this.abandonIfStopped(epoch, graph)) {
        return;
      }
      this.startingScenePath = filePath;
      await this.runGraph(graph);
    } finally {
      this.loadsInFlight -= 1;
    }
  }

  /**
   * True when a {@link stop} landed while this start was still loading its graph — in which case the
   * freshly parsed graph is thrown away here instead of being run.
   *
   * Without this a stop is silently undone by the very start it interrupted: both entry points await
   * a clone before `runGraph` can install it, and `runGraph` unconditionally puts the runner back on
   * the rAF loop. In the editor that left an invisible second game ticking (scripts, physics and
   * audio included) behind the visible one whenever a host swap restarted play mid-load.
   */
  private abandonIfStopped(epoch: number, graph: import('./SceneManager').SceneGraph): boolean {
    if (this.stopEpoch === epoch) {
      return false;
    }
    for (const rootNode of graph.rootNodes) {
      rootNode.dispose();
    }
    return true;
  }

  /** Monotonic id source for runtime-spawned prefab instances. */
  private spawnCounter = 0;

  /**
   * Spawn a prefab scene into the RUNNING graph (Godot `instantiate()` +
   * `add_child()` in one call). The subtree gets unique runtime ids, inherits
   * `input`/`scene` from the parent (so component `onStart` fires on the next
   * tick), and honors `initiallyVisible`. Default parent is the first scene
   * root node; despawn with `node.dispose()`.
   */
  async instantiatePrefab(
    path: string,
    parent?: NodeBase | null,
    instanceIdOverride?: string
  ): Promise<NodeBase> {
    if (!this.isRunning || !this.runtimeGraph) {
      throw new Error('[SceneRunner] instantiatePrefab requires a running scene.');
    }
    this.spawnCounter += 1;
    // A caller-supplied id is how replication makes the same entity derive the same child ids on
    // every client (`net:<netId>`); everything else gets the local counter. Colon-namespaced for
    // the same reason `net:` is: authored ids never contain one, and an authored scene is free to
    // call its own nodes `spawn-1` — two live nodes sharing an id turns every lookup by id
    // (`findNode`, `getLiveNodeById`, node queries) into a coin flip.
    const instanceId = instanceIdOverride?.trim() || `spawn:${this.spawnCounter}`;
    this.loadsInFlight += 1;
    let node: NodeBase;
    try {
      node = await this.sceneManager.instantiatePrefab(path, instanceId);
    } finally {
      this.loadsInFlight -= 1;
    }

    const target = parent ?? this.runtimeGraph.rootNodes[0] ?? null;
    if (!target) {
      node.dispose();
      throw new Error('[SceneRunner] instantiatePrefab: no parent node available.');
    }
    target.adoptChild(node);
    // Runtime-spawned prefabs shed their authoring annotations too.
    this.stripEditorOnly(
      node.children.filter((child): child is NodeBase => child instanceof NodeBase)
    );
    this.applyInitialVisibility([node]);
    return node;
  }

  /**
   * Take exclusive ownership of `graph` and run it, stopping whatever ran
   * before. The graph MUST be runner-private (a fresh clone or a fresh parse) —
   * it is disposed on the next `stop()`, so never pass a graph still registered
   * in the SceneManager or referenced by the editor. Async only for the seed
   * locale table load (see {@link setupLocalization}); everything else is
   * synchronous, and the scene is running by the time the promise resolves.
   */
  private async runGraph(graph: import('./SceneManager').SceneGraph): Promise<void> {
    // The scene only: the autoloads outlive a scene change.
    this.stopScene();
    this.bindSceneServiceDelegate();
    playable.reset();

    // Ensure fade overlay is positioned over the correct canvas
    this.sceneService.attachCanvas(this.renderer.domElement);

    // Setup scene
    this.scene.clear();
    this.activeCamera = null;
    this.activeCamera2D = null;
    // Fresh error de-dup per scene so an identical message from the previous
    // scene doesn't suppress the first occurrence here.
    this.lastTickErrorMessage = null;

    this.runtimeGraph = graph;
    // `?.(`: a test's stand-in for the page may have fonts and no events.
    globalThis.document?.fonts?.addEventListener?.('loadingdone', this.repaintCaptions);

    // Add root nodes to the THREE.Scene
    for (const node of this.runtimeGraph.rootNodes) {
      // Inject InputService
      node.input = this.inputService;
      this.scene.add(node);
    }

    // Expose the live runtime scene root for dev tooling. This is the
    // *running clone*, not the authored
    // graph — the only place spawned objects (droppables, clusters) live.
    registerRuntimeSceneRoot(this.scene);

    this.runtimeGraph.rootNodes = this.stripEditorOnly(this.runtimeGraph.rootNodes);
    this.applyInitialVisibility(this.runtimeGraph.rootNodes);

    // Attach InputService to renderer
    this.inputService.attach(this.renderer.domElement);

    // Find the first camera to use
    this.activeCamera = this.findActiveCamera(this.runtimeGraph.rootNodes);

    if (this.activeCamera) {
      // Ensure 3D camera only sees 3D layer
      this.activeCamera.camera.layers.disableAll();
      this.activeCamera.camera.layers.enable(LAYER_3D);
    }

    // Reset viewport tracking so render() recomputes logicalCameraSize on the first tick.
    this.viewportSize = { width: 0, height: 0 };
    this.logicalCameraSize = { width: 1, height: 1 };
    this.fixedTimeAccumulator = 0;
    this.elapsedTime = 0;
    this.frameNumber = 0;
    this.ticksSinceRender = 0;
    this.gameTime.reset();
    this.audioMuffled = false;
    // The time contract survives stop()/start() (it is a driver setting, like
    // `setBatching2DEnabled`, not scene state) — but the mixer was reset by
    // stop(), so re-apply the mute this mode implies to the fresh bus state.
    this.audioSilenced = false;
    this.applyTimeModeAudio();

    // Fonts first, and awaited for the same reason the locale seed below is: a face that lands
    // after the first frame repaints every caption, and a paused or unfocused session freezes on
    // the frame drawn in the substituted face. Failures are reported inside and never thrown.
    if (this.projectFonts) {
      const fonts = await loadProjectFonts(this.projectFonts, this.resourceManager);
      // The graph was parsed — and every caption rasterised — before this await: a face that
      // registered just now reached only the labels a later layout pass happened to repaint, so
      // the player showed the system face on most of the first scene (core-tests/game8).
      if (fonts.loaded.length > 0) this.repaintCaptions();
    }

    // Localization: create a play-mode instance (isolated from the editor
    // preview), activate it, and subscribe live re-render before the first tick
    // so scripts' onStart already resolve `this.scene.localization` correctly.
    // Awaited so the seed locale's table is loaded before the first frame —
    // otherwise keyed labels paint the raw key for a frame (and a paused /
    // unfocused session freezes on that frame).
    await this.setupLocalization(this.runtimeGraph.rootNodes);

    // Inject SceneService. Only now that the language is known: a node that joins a scene loads the
    // files it names, and a localized picture would come in the authored language first.
    for (const node of graph.rootNodes) {
      node.scene = this.sceneService;
    }

    // The save, read before the autoloads' `onAttach` (where migrations are registered) and any
    // `onStart`; only the first start reads, later ones re-arm the background flush. A run's
    // storage mode wins over the host's.
    if (this.storageOptions) {
      const mode = this.runOverrides?.storage ?? this.storageOptions.mode ?? null;
      await this.sceneService.openStorage({ ...this.storageOptions, mode });
    }

    this.ecsService.beginScene(this.sceneService, this.inputService);

    // Marked running BEFORE the pre-roll tick, because that tick is where every
    // component's `onStart` fires — and `onStart` is the documented place to
    // spawn (`scene.instantiate`), which refuses to run on a scene that is not
    // running yet. Nothing else can observe the flag in between: `updateNodes`
    // is synchronous and the rAF loop starts below.
    this.isRunning = true;

    // Lay the 2D roots out before the pre-roll tick: a stretched node's size and an anchored
    // node's position live in the `layout:` margins (W21), not in the rect the file carries, so
    // an `onStart` that reads `panel.width` must see the resolved rect, not the loader's default.
    // Needs a measurable canvas; headless hosts without one get the first render's pass.
    const canvas = this.measureCanvas();
    if (canvas.width > 0 && canvas.height > 0) {
      this.updateViewportSize(canvas.width, canvas.height);
      this.reflowRoot2DNodes();
      this.sceneService.setViewportSize(canvas.width, canvas.height);
    }
    // The input's size too: the canvas may have been resized while the start was awaiting files.
    this.inputService.syncElementSize();

    // A test run's settings, before the pre-roll tick fires any `onStart`: the seed, then the
    // config a component reads there. Every graph this runner starts gets them (a `changeScene`
    // from the menu to the game included).
    this.applyRunOverrides(this.runtimeGraph);
    // The page's session from here: an `onStart` may already show an ad (`platform`).
    platformHost.activate(this);
    this.runTap?.sceneStarted(this.startingScenePath);
    this.startingScenePath = null;

    this.shaderRequests = [];

    // The session's autoloads, once: their `onStart` runs in the pre-roll tick below, before any
    // scene component's.
    this.autoloads.start(this.inputService, this.sceneService);

    // Initial tick to update transforms before render
    this.updateNodes(0);
    this.flushInstancedNodes();

    // Entities the session already knew about — a snapshot can land while the scene is still
    // loading — are only bindable now that a graph exists to instantiate them into.
    this.sceneService.handleSceneStarted();
    this.warmUpShaders();

    this.clock.start();
    if (!this.disposeLifecycle) {
      this.disposeLifecycle = appLifecycle.subscribe(this.onAppLifecycle);
      this.hadFocus = appLifecycle.focused;
      this.setPauseReason('background', appLifecycle.state === 'background');
    }
    if (this.timeConfig.mode === 'manual') {
      // No rAF is ever scheduled in manual mode, so paint the loaded scene once
      // — otherwise a session that arms manual before Play stares at a stale
      // canvas until the first stepFrames(). Logic is not advanced.
      this.render();
    } else {
      this.tick();
    }
  }

  /**
   * Stand up the play-mode {@link LocalizationService}: configure it from the
   * injected manifest block (or an inert `en` default), point it at the runtime
   * ResourceManager for lazy table loads, stash the previously-active pointer
   * (the editor preview instance), activate this one, and subscribe live
   * re-render. Seeds the editor's preview locale so "preview ru → Play" starts
   * in ru; the seed table load is awaited so the first frame already renders
   * translated (no key→text flash — critical when a paused/background session
   * freezes on the first frame).
   */
  private async setupLocalization(roots: readonly NodeBase[]): Promise<void> {
    const service = new LocalizationService();
    service.configure(this.localizationConfig ?? { defaultLocale: 'en' });
    service.attachResources(this.resourceManager);

    this.previousActiveLocalization = getActiveLocalization();
    this.localization = service;
    setActiveLocalization(service);

    // Re-render keyed labels whenever the locale switches or a table is injected.
    this.localizationUnsub = service.onChange(() => {
      if (this.runtimeGraph) applyLocaleToTree(this.runtimeGraph.rootNodes);
    });

    const seed =
      this.runOverrides?.locale ??
      this.seedLocale ??
      this.localizationConfig?.defaultLocale ??
      'en';
    // Only wait when localization is actually configured — an inert default has
    // no table file and must not delay play start with a doomed fetch.
    if (this.localizationConfig) {
      try {
        await service.setLocale(seed);
      } catch {
        /* setLocale never throws (keeps an empty table on load failure) */
      }
    }

    // Repaint keys now resolvable (seeded table / fallback locale / injected tables).
    applyLocaleToTree(roots);
  }

  /** Tear down play-mode localization and restore the editor preview pointer.
   *  Safe to call when localization was never set up (all guards are null-safe). */
  private teardownLocalization(): void {
    if (this.localizationUnsub) {
      this.localizationUnsub();
      this.localizationUnsub = null;
    }
    if (this.localization) {
      // Restore whatever was active before play (editor preview, or null in exports).
      setActiveLocalization(this.previousActiveLocalization);
      this.localization.dispose();
      this.localization = null;
    }
    this.previousActiveLocalization = null;
  }

  /** Every reason the loop is halted for (see {@link RunnerPauseReason}). */
  private readonly pauseReasons = new Set<RunnerPauseReason>();
  /** The first realtime tick after a return from the background plays no time. */
  private zeroNextRealtimeDelta = false;
  private disposeLifecycle: (() => void) | null = null;
  /** Focus as {@link onAppLifecycle} last saw it: a loss is a recorded `blur`. */
  private hadFocus = true;

  private get isPaused(): boolean {
    return this.pauseReasons.size > 0;
  }

  /**
   * Bumped by every {@link stop}, so a start that is still awaiting its graph can tell that its
   * session was ended underneath it (see {@link abandonIfStopped}).
   */
  private stopEpoch = 0;

  /**
   * End the session: the running scene, then the autoloads (`onDetach` after the scene's). The
   * next start builds the autoloads afresh.
   */
  stop(): void {
    this.stopScene();
    this.autoloads.stop();
    this.sceneService.closeStorage();
    this.disposeLifecycle?.();
    this.disposeLifecycle = null;
    this.sceneService.app.clear();
    this.warmUpTimers.forEach(clearTimeout);
    this.warmUpTimers = [];
    this.programFinisher.stop();
    for (const request of this.shaderRequests ?? []) request.resolve();
    this.shaderRequests = null;
    this.programKeeper?.dispose();
    this.programKeeper = undefined;
    platformHost.deactivate(this);
    this.pauseReasons.clear();
    this.audioService.setPaused(false);
  }

  /** Tear the running scene down; what outlives a scene change (autoloads, network) stays. */
  private stopScene(): void {
    this.stopEpoch += 1;
    this.isRunning = false;
    // An ad on screen belonged to this scene: it settles `unavailable` and rewards nobody.
    platformHost.sceneEnded(this);
    // Tear down any active cutscene FIRST — while the graph is still live — so
    // its player.stop() targets real nodes and its rAF handles, letterbox DOM,
    // skip listeners and input lock are all released before we detach scripts
    // and dispose the graph below (D9).
    this.sceneService.cancelActiveCutscene();
    // Restore the editor preview localization pointer and dispose the play
    // instance BEFORE the graph is torn down — runs on every stop (incl. abnormal).
    this.teardownLocalization();
    registerRuntimeSceneRoot(null);
    if (this.physicsDebugOverlay) {
      this.physicsDebugOverlay.dispose();
      this.physicsDebugOverlay = null;
    }
    if (this.physics2DDebugOverlay) {
      this.physics2DDebugOverlay.dispose();
      this.physics2DDebugOverlay = null;
    }
    if (this.directionAxesOverlay) {
      this.directionAxesOverlay.dispose();
      this.directionAxesOverlay = null;
    }
    if (this.postFx) {
      this.postFx.dispose();
      this.postFx = null;
    }
    // Now, not with the next frame: that one comes after the `onStart` of the next scene's scripts,
    // which may set a look of their own.
    this.worldLook?.restore();
    this.worldLook = null;
    if (this.batch2D) {
      // The Group lives in this.scene, which runGraph clears — dispose so the
      // next scene gets a fresh batcher (no stale pool/suppressed material refs).
      this.batch2D.dispose();
      this.batch2D = null;
    }
    // The pooled batcher entries pin their meshes; drop them so a stopped
    // scene's meshes can be collected.
    this.ordered2DBuffer.length = 0;
    this.ordered2DCount = 0;
    this.clock.stop();
    if (this.animationFrameId !== null) {
      this.frameScheduler.cancel(this.animationFrameId);
      this.animationFrameId = null;
    }
    // Undo a non-realtime mute here, not in the graph block below: the mode can
    // be armed with no scene loaded, and then `resetBuses()` never runs.
    if (this.audioSilenced) {
      this.audioSilenced = false;
      this.audioService.setBusVolume('master', this.masterVolumeBeforeSilence, 0.01);
    }

    this.ecsService.endScene();
    this.ecsService.clear();
    this.fixedTimeAccumulator = 0;
    this.elapsedTime = 0;
    this.frameNumber = 0;
    this.ticksSinceRender = 0;
    this.paintedFrames = 0;
    this.paintGate?.force();
    // A host pause ends with its scene; the page's own reasons (`background`, `ad`) outlive a
    // scene change, and the session's end (`stop`) drops them.
    this.pauseReasons.delete('host');
    this.audioService.setPaused(this.isPaused);
    this.gameTime.reset();
    this.currentFrameProfilerActivities = NO_FRAME_PROFILER_ACTIVITIES;
    // Reset the AO-suppression memo so the NEXT scene always re-applies its
    // resolved suppression to its GeometryMesh nodes. Without this, a scene that
    // resolves the same suppress value as the previous one would skip the walk
    // (applyAOModeSuppression short-circuits on an unchanged value) and its
    // meshes would never get setAOSuppressed — baked AO + SSAO would stack.
    this.lastAOSuppress = null;

    // Drain any pending queue_free requests so the static queue never carries
    // node references across play sessions.
    NodeBase.flushFreeQueue();

    // Clear the runtime scene to release resources
    if (this.runtimeGraph) {
      globalThis.document?.fonts?.removeEventListener?.('loadingdone', this.repaintCaptions);
      for (const rootNode of this.runtimeGraph.rootNodes) {
        this.detachScripts(rootNode);
        this.stopAudioPlayers(rootNode);
      }

      this.audioService.stopAll();
      // Restore bus volumes + snapshot so a muffled/quiet mixer never leaks into
      // editor audio previews (the AudioService is a DI singleton shared with
      // AnimationTimelinePreviewService).
      this.audioService.resetBuses();
      this.audioMuffled = false;

      // Clear delegate to prevent any pending async calls from restarting audio/loading
      this.sceneService.setDelegate(null);

      // Remove nodes from the THREE scene (optional, as scene.clear() might be called next start)
      // But good for cleanup
      this.scene.clear();

      // Dispose the runtime graph's GPU resources. This graph is an isolated clone
      // built per startScene() (serialize + re-parse), so its nodes are NOT shared
      // with the editor's authored graph — disposing here is safe and prevents a
      // full-scene geometry/material/texture leak on every play/stop cycle.
      for (const rootNode of this.runtimeGraph.rootNodes) {
        rootNode.dispose();
      }
      this.runtimeGraph = null;
    }

    // Commands live with the scene (§5.8.2). Cleared here, AFTER the scripts
    // above have detached — an `onDetach` may still dispatch — so the next
    // scene's `commands.list()` never shows an intent whose handler closes over
    // a graph that is already gone. `runGraph` stops before it starts, which is
    // what makes a scene change clear them too.
    this.sceneService.clearCommands();
    this.sceneService.clearTweens();
    this.sceneService.clearPhysics2D();

    this.activeCamera2D = null;
    this.overlay2DActive = false;
    this.orthographicCamera.position.set(0, 0, 100);
    if (this.orthographicCamera.zoom !== 1) {
      this.orthographicCamera.zoom = 1;
      this.orthographicCamera.updateProjectionMatrix();
    }

    // The size stays, for a scene that starts while the page hides the canvas.
    this.canvasSizeObserver?.disconnect();
    this.canvasSizeObserver = null;

    this.inputService.detach();
  }

  /**
   * Drive the loop from another frame source than `requestAnimationFrame` (or `null` for rAF).
   * A host that must keep a game stepping where rAF does not fire — the editor in a hidden tab
   * while an agent runs it — passes a scheduler with the same contract: `request(cb)` calls `cb`
   * once with a timestamp, `cancel(handle)` withdraws it. A frame already armed moves over.
   */
  setFrameScheduler(scheduler: RunnerFrameScheduler | null): void {
    const next = scheduler ?? DEFAULT_FRAME_SCHEDULER;
    if (next === this.frameScheduler) return;
    const armed = this.animationFrameId !== null;
    if (this.animationFrameId !== null) {
      this.frameScheduler.cancel(this.animationFrameId);
      this.animationFrameId = null;
    }
    this.frameScheduler = next;
    if (armed) this.scheduleNextFrame();
  }

  /** Halt the loop for the host ({@link RunnerPauseReason} `host`); {@link resume} lifts it. */
  pause(): void {
    if (!this.isRunning) return;
    this.setPauseReason('host', true);
  }

  resume(): void {
    if (!this.isRunning) return;
    this.setPauseReason('host', false);
  }

  /**
   * Hold or lift one reason to halt the loop. Time and audio run only while no reason holds:
   * closing an ad in a hidden tab starts nothing. Leaving the halt drains the wall clock and
   * resumes the loop (a manual runner un-freezes `stepFrames`, it does not tick).
   */
  setPauseReason(reason: RunnerPauseReason, paused: boolean): void {
    if (paused === this.pauseReasons.has(reason)) return;
    const wasPaused = this.isPaused;
    if (paused) this.pauseReasons.add(reason);
    else this.pauseReasons.delete(reason);
    if (wasPaused === this.isPaused) return;
    // A frozen scene playing on over its own music reads as a hang. Suspending the context (rather
    // than stopping the playbacks) means resume picks every buffer up where the pause caught it.
    this.audioService.setPaused(this.isPaused);
    if (this.isPaused) {
      if (this.animationFrameId !== null) {
        this.frameScheduler.cancel(this.animationFrameId);
        this.animationFrameId = null;
      }
      return;
    }
    // Consume the time elapsed during pause so the next tick gets a fresh delta.
    this.clock.getDelta();
    // Lifted from inside a tick (`bot.background` in a policy): the running loop goes on and
    // re-arms itself; a nested tick would run a frame inside a frame.
    if (!this.isRunning || this.timeConfig.mode === 'manual' || this.inTick) return;
    this.tick();
  }

  /** The reasons the loop is halted for now (empty while it runs). */
  getPauseReasons(): RunnerPauseReason[] {
    return [...this.pauseReasons];
  }

  private readonly onAppLifecycle = (change: AppLifecycleChange): void => {
    const focused = appLifecycle.focused;
    const lostFocus = this.hadFocus && !focused;
    this.hadFocus = focused;
    if (!change.stateChanged) {
      if (lostFocus) this.runTap?.input({ kind: 'blur' });
      return;
    }
    const background = change.state === 'background';
    if (!background) {
      this.zeroNextRealtimeDelta = true;
      this.runTap?.input({ kind: 'background', awayMs: change.awayMs });
    }
    this.sceneService.app.notify(change);
    this.setPauseReason('background', background);
  };

  /**
   * Go to the background and come back `awayMs` later, in one call (`bot.background`): the game's
   * `onBackground` / `onForeground`, held pointers dropped, the first tick after it plays no time.
   */
  simulateBackground(awayMs: number): void {
    appLifecycle.simulateBackground(awayMs);
  }

  /**
   * Keep the game `active` on a hidden page (a host stepping it from worker frames during an
   * agent's run): no background pause, no `onBackground`.
   */
  setBackgroundHeld(held: boolean): void {
    appLifecycle.setHeld(held);
  }

  /** A back press from the shell (`window.__pix3Back`): true when a game handler consumed it. */
  handleBack(): boolean {
    return this.sceneService.app.handleBack();
  }

  /** Let `scene.app.pushBack` arm a history entry (browser / Android back). Off by default. */
  setHistoryBackGuard(enabled: boolean): void {
    this.sceneService.app.setHistoryGuard(enabled);
  }

  /** True while the host holds the loop by {@link pause} (see {@link getPauseReasons} for all). */
  get paused(): boolean {
    return this.pauseReasons.has('host');
  }

  /** True while a scene is loaded and the loop is (or can be) ticking. */
  get running(): boolean {
    return this.isRunning;
  }

  /**
   * Paint one frame synchronously without advancing game time. For screenshot
   * capture: the WebGL drawing buffer is cleared after compositing
   * (`preserveDrawingBuffer` is off), so pixels must be read in the same task as
   * a render — and a paused / hidden runner has no rAF loop painting at all.
   * Returns false when nothing is running (nothing to paint).
   */
  renderOnce(): boolean {
    if (!this.isRunning) {
      return false;
    }
    this.render();
    return true;
  }

  /**
   * Look up a node of the *running clone* by its authored nodeId (ids survive the
   * serialize→parse clone one-to-one). For automation/inspection tooling — the
   * returned node is live; do not mutate it outside the property-sink path.
   */
  getLiveNodeById(id: string): NodeBase | null {
    return this.findNodeById(id);
  }

  /** Root nodes of the running clone (empty when nothing is running). */
  getLiveRootNodes(): readonly NodeBase[] {
    return this.runtimeGraph?.rootNodes ?? [];
  }

  /**
   * The `Camera3D` node the 3D pass is currently rendering through, or null when
   * the scene has none. For automation asking "can the camera see anything" — the
   * answer has to come from the runner rather than from the first Camera3D in the
   * tree, because a script can swap the active one at any time
   * (`SceneService.setActiveCameraNode`) and the swapped-out camera is still a
   * perfectly ordinary node sitting in the graph.
   */
  getActiveCamera3D(): Camera3D | null {
    return this.activeCamera;
  }

  /**
   * Case-insensitive exact-name lookup over the running clone (first match in
   * forward DFS order, same order as `findNodeById`). Convenience for automation
   * that targets nodes the way a user talks about them ("PlayButton") rather than
   * by id. See `findLiveNodesByName` when the caller must detect duplicates.
   */
  findLiveNodeByName(name: string): NodeBase | null {
    return this.findLiveNodesByName(name, 1)[0] ?? null;
  }

  /**
   * Every node of the running clone whose name matches, in forward DFS order, capped at `limit`.
   * Callers that resolve a user- or agent-supplied name use this to notice that the name is
   * ambiguous instead of silently acting on one of several nodes.
   */
  findLiveNodesByName(name: string, limit = Number.POSITIVE_INFINITY): NodeBase[] {
    const needle = name.toLowerCase();
    const matches: NodeBase[] = [];
    // Forward pre-order: the stack is fed children in REVERSE so `pop()` yields the first child
    // first. The old push-in-order/pop version walked the tree backwards, so a duplicated name
    // resolved to the LAST such node — which is how an abandoned scratch node, appended at the
    // end of a parent, stole taps aimed at the real one.
    const stack: NodeBase[] = [...(this.runtimeGraph?.rootNodes ?? [])].reverse();
    while (stack.length > 0) {
      const node = stack.pop();
      if (!node) continue;
      if (node.name.toLowerCase() === needle) {
        matches.push(node);
        if (matches.length >= limit) {
          return matches;
        }
      }
      for (let i = node.children.length - 1; i >= 0; i -= 1) {
        const child = node.children[i];
        if (child instanceof NodeBase) {
          stack.push(child);
        }
      }
    }
    return matches;
  }

  /**
   * Project a live node's world position to canvas backing-store pixels — where
   * a synthetic pointer event must land to hit that node. Exact inverse of the
   * pointer→world mapping the runtime's own hit-tests use (`Node2D.pointerToWorld`):
   * 2D nodes go through the Camera2D-driven ortho camera (pan/zoom-correct),
   * overlay-band (CanvasLayer2D) nodes use the identity logical mapping, and 3D
   * nodes project through the active perspective camera. Null when nothing is
   * running, the canvas has no size yet, or the point is unprojectable.
   */
  projectNodeToCanvas(node: NodeBase): { x: number; y: number } | null {
    const world = node.getWorldPosition(SceneRunner.scratchProject);
    if (node instanceof Node2D) {
      return this.projectWorldPointToCanvas(world.x, world.y, {
        overlay: this.isInOverlayBand(node),
      });
    }
    if (!this.activeCamera) {
      return null;
    }
    return worldToCanvasThroughCamera(world, this.activeCamera.camera, this.canvasBackingSize());
  }

  /**
   * Project a 2D world point (the same coordinate space node `position`
   * properties use) to canvas backing-store pixels. `overlay: true` selects the
   * fixed CanvasLayer2D mapping (identity camera) instead of the Camera2D view.
   */
  projectWorldPointToCanvas(
    x: number,
    y: number,
    opts?: { overlay?: boolean }
  ): { x: number; y: number } | null {
    const canvasSize = this.canvasBackingSize();
    if (!opts?.overlay && this.orthographicCamera) {
      SceneRunner.scratchProject.set(x, y, 0);
      return worldToCanvasThroughCamera(
        SceneRunner.scratchProject,
        this.orthographicCamera,
        canvasSize
      );
    }
    return worldToCanvasLogical(x, y, this.logicalCameraSize, canvasSize);
  }

  private static readonly scratchProject = new Vector3();

  private canvasBackingSize(): { width: number; height: number } {
    const canvas = this.renderer.domElement;
    return { width: canvas.width, height: canvas.height };
  }

  /** True when the node or an ancestor is a CanvasLayer2D (fixed overlay band). */
  private isInOverlayBand(node: Node2D): boolean {
    let current: NodeBase | null = node;
    let guard = 0;
    while (current && guard++ < 128) {
      if (current instanceof Node2D && current.isCanvasLayer) {
        return true;
      }
      current = current.parent instanceof NodeBase ? current.parent : null;
    }
    return false;
  }

  /**
   * Replace the frame-driver contract (§5.1). Validation runs before any state
   * is touched, so a rejected config leaves the previous mode intact. Takes
   * effect from the next tick; the fixed-step accumulator and the
   * `renderEveryNTicks` counter are reset so a mid-run switch never inherits a
   * partial step from the mode it left.
   *
   * @throws TypeError on an unknown mode, RangeError on `fixedDeltaSec <= 0`.
   */
  setTimeMode(config: RuntimeTimeConfig): void {
    const resolved = resolveRuntimeTimeConfig(config);
    const previousMode = this.timeConfig.mode;
    this.timeConfig = resolved;
    this.fixedTimeAccumulator = 0;
    this.ticksSinceRender = 0;

    // `Clock.getDelta()` keeps accumulating whether or not anyone asks for it, so
    // a mode that stops asking (manual) hands the first realtime frame after it a
    // delta the size of the whole detour. Drain it exactly at the transition.
    if (resolved.mode === 'realtime' && previousMode !== 'realtime') {
      this.clock.getDelta();
    }

    this.applyTimeModeAudio();

    // Re-arm or cancel the loop for the new mode. This is the whole difference
    // between "the mode switched" and "the game froze": manual must stop the
    // rAF chain, and leaving manual must start one again.
    if (resolved.mode === 'manual') {
      if (this.animationFrameId !== null) {
        this.frameScheduler.cancel(this.animationFrameId);
        this.animationFrameId = null;
      }
      return;
    }
    this.scheduleNextFrame();
  }

  /** The active frame-driver contract, fully resolved (a copy — safe to keep). */
  getTimeMode(): Readonly<ResolvedRuntimeTimeConfig> {
    return { ...this.timeConfig };
  }

  /**
   * When a tick paints ({@link PaintPolicy}): skip an unchanged picture, cap the paint rate on a
   * fast screen. Input, scripts, tweens and layout run on every tick either way.
   */
  setPaintPolicy(policy: PaintPolicy): void {
    this.paintPolicy = { ...this.paintPolicy, ...policy };
    const canvas = this.renderer.domElement;
    document.removeEventListener('visibilitychange', this.forcePaint);
    canvas.removeEventListener('webglcontextrestored', this.forcePaint);
    this.paintGate = null;
    if (!this.paintPolicy.onChange && !(this.paintPolicy.maxFps > 0)) return;
    this.paintGate = new PaintGate(this.renderer.getWebGLRenderer());
    document.addEventListener('visibilitychange', this.forcePaint);
    canvas.addEventListener('webglcontextrestored', this.forcePaint);
  }

  /** Paint the next tick whatever {@link setPaintPolicy} thinks (the cap still holds). */
  requestPaint(): void {
    this.paintGate?.force();
  }

  /** Ticks run and pictures painted since the scene started. */
  getPaintCounts(): { ticks: number; paints: number } {
    return { ticks: this.frameNumber, paints: this.paintedFrames };
  }

  /**
   * Run `count` ticks synchronously. Only meaningful in `'manual'` mode — any
   * other mode returns 0 with a warning, because the rAF loop is already the
   * source of ticks and interleaving a manual batch with it would double-step.
   *
   * Returns the number of ticks actually executed: a paused runner returns 0, a
   * call made from inside a tick (a frame listener, a script) returns 0, and a
   * tick that throws past {@link updateGameLogicSafe} ends the batch early.
   * `dtSec` steps each tick by that instead of `fixedDeltaSec` (a replay's recorded step); the
   * batch is one frame (a run recording's `f`).
   */
  stepFrames(count = 1, dtSec?: number): number {
    if (this.timeConfig.mode !== 'manual') {
      console.warn(
        `[SceneRunner] stepFrames() is only available in 'manual' time mode (current: '${this.timeConfig.mode}').`
      );
      return 0;
    }
    if (!this.isRunning || this.isPaused) {
      return 0;
    }
    if (this.inTick) {
      console.warn('[SceneRunner] stepFrames() called from inside a tick — ignored (reentrancy).');
      return 0;
    }

    const requested = typeof count === 'number' && Number.isFinite(count) ? Math.floor(count) : 0;
    const dt =
      typeof dtSec === 'number' && Number.isFinite(dtSec) && dtSec >= 0
        ? dtSec
        : this.timeConfig.fixedDeltaSec;
    let executed = 0;
    for (let i = 0; i < requested; i += 1) {
      if (!this.isRunning || this.isPaused) break;
      try {
        this.runOneTick(dt, i === 0);
      } catch (thrown) {
        // updateGameLogicSafe already absorbs script/update throws; anything that
        // reaches here came from the ECS or render pass. Ending the batch keeps
        // the count honest instead of reporting ticks that never completed.
        console.error('[SceneRunner] stepFrames aborted by an error during the tick:', thrown);
        break;
      }
      executed += 1;
      // A script may have switched the mode mid-batch; stepFrames owns manual only.
      if (this.timeConfig.mode !== 'manual') break;
    }
    return executed;
  }

  /**
   * Silence / restore the master bus on a time-mode change. Edge-triggered (same
   * pattern as the slow-mo muffle above): only a state change touches the mixer,
   * never a per-tick write. The pre-mute volume is remembered rather than assumed
   * to be 1, so a game that authored its own master level gets it back.
   */
  private applyTimeModeAudio(): void {
    const shouldSilence = this.timeConfig.muteAudio && this.timeConfig.mode !== 'realtime';
    if (shouldSilence === this.audioSilenced) return;
    this.audioSilenced = shouldSilence;
    if (shouldSilence) {
      this.masterVolumeBeforeSilence = this.audioService.getBusVolume('master');
      this.audioService.setBusVolume('master', 0, 0.01);
    } else {
      this.audioService.setBusVolume('master', this.masterVolumeBeforeSilence, 0.01);
    }
  }

  /** Arm the next animation frame unless the runner is stopped, paused, manual, or already armed. */
  private scheduleNextFrame(): void {
    if (!this.isRunning || this.isPaused) return;
    if (this.timeConfig.mode === 'manual') return;
    if (this.animationFrameId !== null) return;
    this.animationFrameId = this.frameScheduler.request(this.tick);
  }

  /**
   * The rAF driver. Decides *how many* ticks this animation frame is worth and
   * with what dt; {@link runOneTick} is the frame body itself.
   *
   * `rafTimestampMs` is the timestamp `requestAnimationFrame` passes its callback
   * (the frame's nominal start). It is absent on the direct calls this class makes
   * itself (start / resume), which is exactly why those report zero lateness.
   */
  private tick = (rafTimestampMs?: number): void => {
    // Sampled FIRST, before a single line of frame work, because the question it
    // answers is "how late were we called" — anything measured after the frame
    // body would fold the game's own cost back into it. One `performance.now()`
    // per animation frame, and only while something is actually listening, so a
    // player build keeps paying nothing for observation.
    this.currentRafLatenessMs =
      this.frameListeners.size > 0 &&
      typeof rafTimestampMs === 'number' &&
      Number.isFinite(rafTimestampMs)
        ? Math.max(0, performance.now() - rafTimestampMs)
        : 0;
    this.animationFrameId = null;
    if (!this.isRunning || this.isPaused) return;
    if (typeof rafTimestampMs === 'number') this.paintGate?.frame(rafTimestampMs);

    const { mode, ticksPerFrame, fixedDeltaSec } = this.timeConfig;
    if (mode === 'manual') return; // nothing schedules us; defensive against a late frame

    if (mode === 'realtime') {
      const wallDelta = this.clock.getDelta();
      const dt = this.zeroNextRealtimeDelta ? 0 : Math.min(wallDelta, MAX_REALTIME_DELTA_SEC);
      this.zeroNextRealtimeDelta = false;
      this.runOneTick(dt, true);
    } else {
      // Drain the wall clock even though the batch ignores it — see setTimeMode.
      this.clock.getDelta();
      this.zeroNextRealtimeDelta = false;
      for (let i = 0; i < ticksPerFrame; i += 1) {
        if (!this.isRunning || this.isPaused) break;
        this.runOneTick(fixedDeltaSec, i === 0);
        if (this.timeConfig.mode !== 'fixed') break; // a script switched modes mid-batch
      }
    }

    this.scheduleNextFrame();
  };

  /**
   * One frame of game time: input, fixed updates, ECS, node/script update, and
   * (when the `renderEveryNTicks` counter comes due) a paint. `rawDt` is the
   * delta the driver decided on — wall-clock in realtime, `fixedDeltaSec`
   * otherwise; {@link GameTime} scales it into the gameplay dt on top.
   *
   * Frame listeners are notified on **every** tick, rendered or not: observation
   * must not thin out under a speed-up, since running faster is exactly when the
   * observer is needed. A tick that skipped its paint reports `renderMs: 0`
   * (nothing was submitted), so `totalFrameMs` equals `logicMs` for it and
   * summing `renderMs` across a batch still gives the batch's real paint cost.
   */
  private runOneTick(rawDt: number, frameStart: boolean): void {
    this.inTick = true;
    try {
      this.runTap?.beforeTick(rawDt, frameStart);
      this.runFrameBody(rawDt);
    } finally {
      this.runTap?.afterTick();
      this.inTick = false;
    }
  }

  private runFrameBody(rawDt: number): void {
    // Advance the time-scale controller on the REAL delta (so hitstop / slow-mo
    // can expire even while the game is frozen), then scale gameplay dt by it.
    // Gameplay (ECS, node ticks, scripts, keyframe clips, fixed-step physics)
    // all run off `dt`; render() below is unscaled so a frozen frame still paints.
    this.gameTime.advance(rawDt);

    // Auto-muffle audio while in slow motion. Reads baseScale (NOT scale) so a
    // hitstop freeze — which forces scale to 0 — doesn't pump the filter. Guarded
    // so only a state change issues one AudioParam ramp, never per-frame.
    const muffled = this.gameTime.baseScale < SLOWMO_MUFFLE_THRESHOLD;
    if (muffled !== this.audioMuffled) {
      this.audioMuffled = muffled;
      this.audioService.applySnapshot(muffled ? 'muffled' : 'default');
    }

    const dt = rawDt * this.gameTime.scale;
    const logicStart = performance.now();
    this.currentFrameProfilerActivities = NO_FRAME_PROFILER_ACTIVITIES;

    this.inputService.beginFrame();
    this.settlePressesSafe();
    this.frameNumber += 1;
    this.elapsedTime += dt;
    this.fixedTimeAccumulator += dt;

    this.runFixedUpdates();

    const alpha =
      this.ecsService.fixedTimeStep > 0
        ? Math.min(this.fixedTimeAccumulator / this.ecsService.fixedTimeStep, 1)
        : 0;
    this.ecsService.setFrameMetrics(this.elapsedTime, this.frameNumber);
    this.ecsService.setInterpolationAlpha(alpha);
    this.ecsService.update(dt, alpha);
    // Physics steps at a fixed rate; the display may not. Blend the poses with
    // the same alpha so a 120 Hz screen does not show every pose twice.
    this.sceneService.interpolatePhysics2D(alpha);

    this.renderer.beginStatsFrame();
    // Tweens first: they own plain numbers (positions, opacity, width), so scripts
    // ticked below read this frame's value rather than last frame's.
    this.sceneService.updateTweens(dt);
    this.updateGameLogicSafe(dt);
    this.sceneService.updateJuice();
    this.flushInstancedNodes();
    let logicMs = performance.now() - logicStart;

    // Paint on the tick that closes a `renderEveryNTicks` group — in fixed mode
    // that resolves to the LAST tick of the batch, i.e. one render per animation
    // frame no matter how many ticks it carried.
    this.ticksSinceRender += 1;
    let renderMs = 0;
    if (this.ticksSinceRender >= this.timeConfig.renderEveryNTicks) {
      this.ticksSinceRender = 0;
      const renderStart = performance.now();
      this.unpaintedSec += rawDt;
      const gate = this.paintGate;
      let painted = true;
      if (!gate) {
        this.render();
      } else {
        painted = this.capAllowsPaint(gate);
        if (painted) {
          this.prepareFrame();
          painted = this.pictureChanged(gate);
        }
        if (painted) {
          this.drawFrame();
          gate.painted();
        }
      }
      if (painted) {
        this.unpaintedSec = 0;
        this.paintedFrames += 1;
        this.paintedSizeRevision = this.renderer.sizeRevision;
      }
      // A frame looked at and not painted was no paint: its cost counts as the tick's own.
      if (painted) renderMs = performance.now() - renderStart;
      else logicMs += performance.now() - renderStart;
    }

    // No sample at all when nobody is listening (a player build).
    if (this.frameListeners.size === 0) {
      return;
    }

    this.notifyFrameListeners({
      // Report the real (unscaled) delta so FPS stays accurate during slow-mo /
      // hitstop; `elapsedTime` accumulates scaled game time.
      dt: rawDt,
      elapsedTime: this.elapsedTime,
      frameNumber: this.frameNumber,
      logicMs,
      renderMs,
      totalFrameMs: logicMs + renderMs,
      // Cheap scalars, computed every frame with no cadence throttling: they ARE
      // the per-frame signal. An averaged or sampled version of "where did this
      // frame go" would smooth away precisely the spikes being hunted.
      unaccountedMs: Math.max(0, rawDt * 1000 - (logicMs + renderMs)),
      rafLatenessMs: this.currentRafLatenessMs,
      profilerActivities: this.getFrameProfilerActivitiesSnapshot(),
    });
  }

  subscribeFrameStats(listener: SceneRunnerFrameListener): () => void {
    this.frameListeners.add(listener);
    return () => {
      this.frameListeners.delete(listener);
    };
  }

  /** De-duped last error surfaced from the per-frame game-logic pass. */
  private lastTickErrorMessage: string | null = null;

  /**
   * Run the per-frame node tick with a hard error boundary. Individual script
   * hooks already isolate themselves (NodeBase.runComponentHook), so this is the
   * belt-and-braces guard for anything else that throws in the update pass — a
   * single throw must never prevent `requestAnimationFrame` from rescheduling
   * and freezing the game. Duplicate consecutive messages are reported once.
   */
  private updateGameLogicSafe(dt: number): void {
    try {
      this.updateNodes(dt);
      this.lastTickErrorMessage = null;
    } catch (thrown) {
      this.reportTickError(thrown);
    }
  }

  /**
   * Whose each new press is, before anything ticks and by the transforms of the last picture: what
   * the player touched. Behind the same boundary, for a hit test of the game's own may throw.
   */
  private settlePressesSafe(): void {
    try {
      this.inputService.settleUIPresses();
    } catch (thrown) {
      this.reportTickError(thrown);
    }
  }

  private reportTickError(thrown: unknown): void {
    const { message, stack } = describeThrown(thrown);
    if (message === this.lastTickErrorMessage) return;
    this.lastTickErrorMessage = message;
    console.error('[SceneRunner] Error during game update:', thrown);
    reportScriptError({ phase: 'tick', message, stack });
  }

  /**
   * Keep {@link canvasCssSize} in sync with the canvas's CSS box. Re-observes
   * when the host swaps the canvas element.
   */
  private observeCanvasSize(canvas: HTMLCanvasElement): void {
    if (this.observedCanvas === canvas && this.canvasSizeObserver !== null) {
      return;
    }
    this.canvasSizeObserver?.disconnect();
    this.canvasSizeObserver = null;
    this.canvasSizeReported = false;
    if (this.observedCanvas !== canvas) this.canvasCssSize = null;
    this.observedCanvas = canvas;
    if (typeof ResizeObserver === 'undefined') {
      return; // tests / exotic hosts
    }
    this.canvasSizeObserver = new ResizeObserver(entries => {
      const rect = entries[entries.length - 1]?.contentRect;
      this.canvasSizeReported = true;
      // Round to whole CSS px to match clientWidth semantics.
      this.takeCanvasSize(Math.round(rect?.width ?? 0), Math.round(rect?.height ?? 0));
    });
    this.canvasSizeObserver.observe(canvas);
  }

  /** While its host is hidden the canvas has no box: the last size stands until it is back. */
  private takeCanvasSize(width: number, height: number): void {
    if (width > 0 && height > 0) this.canvasCssSize = { width, height };
  }

  private updateNodes(dt: number): void {
    // Autoloads first: a scene script reads this frame's singleton state.
    this.autoloads.tick(dt);
    const graph = this.runtimeGraph;
    if (graph) {
      for (const node of graph.rootNodes) {
        node.tick(dt);
      }
    }
    NodeBase.flushReadyQueue();
    // Safe deferred removal (Godot queue_free): dispose nodes queued during the
    // tick pass now that tree iteration is over, before this frame renders.
    NodeBase.flushFreeQueue();
  }

  /**
   * The screen's safe-area insets in CSS px (the notch, the rounded corners, the home indicator —
   * `env(safe-area-inset-*)`, measured by the host). Nodes with `layout.safeArea` lay out inside
   * them; everything else, the background included, keeps the whole screen. Zero by default.
   */
  setSafeAreaInsets(insets: Partial<Node2DSafeInsets> | null): void {
    const read = (value: number | undefined): number =>
      typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
    this.safeAreaCss = insets
      ? {
          top: read(insets.top),
          right: read(insets.right),
          bottom: read(insets.bottom),
          left: read(insets.left),
        }
      : null;
  }

  private safeAreaCss: Node2DSafeInsets | null = null;

  /** {@link setSafeAreaInsets} converted from CSS px into the roots' design units. */
  private safeInsetsInDesignUnits(root: {
    width: number;
    height: number;
  }): Node2DSafeInsets | undefined {
    const css = this.safeAreaCss;
    if (!css) return undefined;
    const canvas = this.measureCanvas();
    if (canvas.width <= 0 || canvas.height <= 0) return undefined;
    const sx = root.width / canvas.width;
    const sy = root.height / canvas.height;
    return {
      top: css.top * sy,
      right: css.right * sx,
      bottom: css.bottom * sy,
      left: css.left * sx,
    };
  }

  /**
   * The canvas's CSS (logical) pixel size, for display-independent scaling so that the camera
   * coordinate space is consistent regardless of device pixel ratio. The observer keeps it; the
   * (layout-forcing) clientWidth is read only until that has reported, or where there is none.
   */
  private measureCanvas(): { width: number; height: number } {
    const canvas = this.renderer.domElement;
    this.observeCanvasSize(canvas);
    if (!this.canvasSizeReported) this.takeCanvasSize(canvas.clientWidth, canvas.clientHeight);
    return this.canvasCssSize ?? { width: canvas.width, height: canvas.height };
  }

  /**
   * Track the viewport and recompute the adaptive logical camera size (Expand / Match-Min mode)
   * from the authored project viewport size. Returns whether the viewport changed.
   */
  private updateViewportSize(cssWidth: number, cssHeight: number): boolean {
    const viewportChanged =
      this.viewportSize.width !== cssWidth || this.viewportSize.height !== cssHeight;
    if (!viewportChanged) return false;

    this.viewportSize.width = cssWidth;
    this.viewportSize.height = cssHeight;

    let baseW = this.rootLayoutAuthoredSize.width;
    let baseH = this.rootLayoutAuthoredSize.height;
    // A landscape design on a portrait screen (or the reverse) fits by its long side: 1920×1080 on
    // a 375 px wide phone draws a design pixel at 0.2 CSS px and the HUD is unreadable. `adaptive`
    // lays the 2D layer out against the design turned the screen's way (1080×1920 → 0.35).
    if (this.designOrientation === 'adaptive' && baseW > baseH !== cssWidth > cssHeight) {
      [baseW, baseH] = [baseH, baseW];
    }

    const baseAspect = baseW / baseH;
    const viewportAspect = cssWidth / cssHeight;
    let cameraWidth = baseW;
    let cameraHeight = baseH;
    if (viewportAspect >= baseAspect) {
      cameraHeight = baseH;
      cameraWidth = cameraHeight * viewportAspect;
    } else {
      cameraWidth = baseW;
      cameraHeight = cameraWidth / viewportAspect;
    }

    // The floor: on a screen too small to show the whole design at `designMinScale`, show less of
    // it at that scale instead — edge-anchored HUD stays where it is and stays readable.
    const floor = this.designMinScale;
    if (floor > 0 && cssWidth / cameraWidth < floor) {
      cameraWidth = cssWidth / floor;
      cameraHeight = cssHeight / floor;
    }

    this.logicalCameraSize = { width: cameraWidth, height: cameraHeight };
    return true;
  }

  /**
   * How the design size (`viewportBaseSize`) meets the screen. `orientation: 'adaptive'` swaps its
   * sides on a screen of the other orientation (default `fixed`: always the authored size);
   * `minScale` is the least CSS px one design pixel is drawn at — below it the 2D layer shows less
   * of the design rather than shrinking further. Both are for a HUD anchored to the screen's edges
   * over a 3D (or camera-driven) world; a 2D game laid out in design pixels needs neither.
   */
  setDesignFit(fit: { orientation?: 'fixed' | 'adaptive'; minScale?: number }): void {
    if (fit.orientation) this.designOrientation = fit.orientation;
    if (typeof fit.minScale === 'number' && Number.isFinite(fit.minScale)) {
      this.designMinScale = Math.max(0, fit.minScale);
    }
    // Force the next frame to recompute the logical camera and re-run the anchored layout.
    this.viewportSize.width = -1;
  }

  /** The paint policy's `maxFps`, asked before any work for the frame (layout, matrices). */
  private capAllowsPaint(gate: PaintGate): boolean {
    if (this.timeConfig.mode !== 'realtime') return true;
    // A press answers on this very frame, a resize has cleared the canvas; a drag's moves keep
    // the cap's rhythm.
    const urgent =
      this.renderer.sizeRevision !== this.paintedSizeRevision ||
      this.inputService.keyEvents.length > 0 ||
      this.inputService.pointerEvents.some(event => event.type !== 'move');
    return gate.capAllows(this.paintPolicy.maxFps, this.paintPolicy.cadence, urgent);
  }

  /** The paint policy's `onChange`, asked after the frame's logic and layout. */
  private pictureChanged(gate: PaintGate): boolean {
    if (!this.paintPolicy.onChange) return true;
    const { heartbeatSec } = this.paintPolicy;
    if (
      (heartbeatSec > 0 && this.unpaintedSec >= heartbeatSec) ||
      this.postFx !== null ||
      this.findActivePostProcessNode() !== null ||
      isPhysicsDebugEnabled() ||
      isDirectionAxesEnabled()
    ) {
      gate.force();
    }
    return gate.pictureChanged(
      this.scene,
      [this.activeCamera?.camera ?? null, this.orthographicCamera, this.overlayCamera],
      this.renderer.sizeRevision
    );
  }

  private render(): void {
    this.prepareFrame();
    this.drawFrame();
  }

  /** What a frame needs before anyone can tell whether it changed: viewport, cameras, 2D layout. */
  private prepareFrame(): void {
    const { width: cssWidth, height: cssHeight } = this.measureCanvas();

    // 0. Handle Resizing
    // Track whether viewport changed so we can notify scripts AFTER cameras are updated.
    const viewportChanged = this.updateViewportSize(cssWidth, cssHeight);

    // 1. Update Cameras

    // 3D Camera
    this.resolveActiveCamera();

    if (this.activeCamera) {
      const aspect = cssWidth / cssHeight;
      this.activeCamera.updateAspectRatio(aspect);
    }

    // 2D Camera - use the adaptive logical camera dimensions so the ortho camera
    // coordinate space matches the authored design resolution with expand-mode scaling.
    if (this.orthographicCamera) {
      const halfW = this.logicalCameraSize.width / 2;
      const halfH = this.logicalCameraSize.height / 2;

      if (
        this.orthographicCamera.left !== -halfW ||
        this.orthographicCamera.right !== halfW ||
        this.orthographicCamera.top !== halfH ||
        this.orthographicCamera.bottom !== -halfH
      ) {
        this.orthographicCamera.left = -halfW;
        this.orthographicCamera.right = halfW;
        this.orthographicCamera.top = halfH;
        this.orthographicCamera.bottom = -halfH;
        this.orthographicCamera.updateProjectionMatrix();

        // The overlay camera mirrors the frustum size (so HUD anchoring matches)
        // but stays at identity position/zoom — the Camera2D apply below never
        // touches it, keeping CanvasLayer2D content pinned.
        this.overlayCamera.left = -halfW;
        this.overlayCamera.right = halfW;
        this.overlayCamera.top = halfH;
        this.overlayCamera.bottom = -halfH;
        this.overlayCamera.updateProjectionMatrix();
      }

      // Drive the 2D pass from the active Camera2D (pan / zoom / limits / shake).
      // Solve already ran this frame in updateNodes(dt); here we only apply the
      // cached framing. No Camera2D → identity view (position (0,0), zoom 1), so
      // camera-less 2D scenes render exactly as before.
      this.activeCamera2D = findActiveCamera2D(this.runtimeGraph?.rootNodes ?? []);
      let viewX = 0;
      let viewY = 0;
      let viewZoom = 1;
      if (this.activeCamera2D) {
        const view = this.activeCamera2D.computeView(this.logicalCameraSize);
        this.activeCamera2D.getShakeOffset(this.scratchShake2D);
        viewX = view.x + this.scratchShake2D.x;
        viewY = view.y + this.scratchShake2D.y;
        viewZoom = view.zoom;
      }
      this.orthographicCamera.position.x = viewX;
      this.orthographicCamera.position.y = viewY;
      if (this.orthographicCamera.zoom !== viewZoom) {
        this.orthographicCamera.zoom = viewZoom;
        this.orthographicCamera.updateProjectionMatrix();
      }
    }

    this.reflowRoot2DNodes();

    // Notify scripts of viewport change AFTER camera matrices are updated so that
    // pin/projection-based scripts (e.g. PinToNodeBehavior) project with correct matrices.
    if (viewportChanged) {
      this.sceneService.setViewportSize(cssWidth, cssHeight);
      this.runTap?.input({ kind: 'resize', width: cssWidth, height: cssHeight });
    }

    const { post, meshes, suns, hasWorld } = this.surveyGraph();
    for (const sun of suns) sun.followShadowTarget();
    this.applyWorldLook(hasWorld);
    // AO-mode cascade (scene tier): suppress baked aoMaps when the scene's
    // PostProcess node resolves to a non-baked mode (realtime SSAO / off), so
    // baked + SSAO never stack.
    this.applyAOModeSuppression(post, meshes);
  }

  private resolveActiveCamera(): void {
    if (this.activeCamera || !this.runtimeGraph) return;
    this.activeCamera = this.findActiveCamera(this.runtimeGraph.rootNodes);
    // Ensure 3D camera only sees 3D layer
    this.activeCamera?.camera.layers.disableAll();
    this.activeCamera?.camera.layers.enable(LAYER_3D);
  }

  private drawFrame(): void {
    // One world-matrix update for every pass of the frame: before the batcher, which stamps quad
    // corners from `matrixWorld`, and instead of the one three would repeat in each `render`.
    this.scene.updateMatrixWorld(true);
    if (this.batch2DEnabled && this.batch2D) this.batch2D.update(this.ordered2DBuffer);
    const autoUpdate = this.scene.matrixWorldAutoUpdate;
    this.scene.matrixWorldAutoUpdate = false;
    try {
      this.drawPasses();
    } finally {
      this.scene.matrixWorldAutoUpdate = autoUpdate;
    }
  }

  private drawPasses(): void {
    // 2. Render Passes
    //
    // Two paths share the same layer-separated scene: a plain two-pass path
    // (3D then 2D overlay) and a post-processing path that routes bands through
    // an EffectComposer. The composer path only engages when an active
    // PostProcess node exists AND its module has finished loading; until then
    // we fall back to the plain path so the first frames never stall.
    const postNode = this.findActivePostProcessNode();
    const postConfig = postNode ? postNode.getConfig() : null;
    // The composer needs at least one band: a 3D camera, or 2D content routed
    // through post (`affect2D`). Pure-2D scenes (playable ads) have no Camera3D
    // but still post the 2D layer as the composer's base band.
    const canPostProcess = !!postConfig && (!!this.activeCamera || postConfig.affect2D);

    if (canPostProcess) {
      if (!this.postFx) {
        this.postFx = new PostProcessingPipeline(this.renderer.getWebGLRenderer());
      }
      this.postFx.ensureLoading();
    } else if (this.postFx) {
      // No active PostProcess node anymore — free the composer's render targets.
      this.postFx.dispose();
      this.postFx = null;
    }

    const usingComposer = canPostProcess && !!this.postFx && this.postFx.isReady();

    if (usingComposer && postConfig && this.postFx) {
      const camera3D = this.activeCamera?.camera ?? null;
      if (camera3D) {
        this.updateBillboardSprites(this.runtimeGraph?.rootNodes ?? [], camera3D);
      }

      // Composer renders the 3D band (if any) and — when affect2D or there is no
      // 3D camera — the 2D content band, applies the effect stack, outputs to canvas.
      this.postFx.render(this.scene, camera3D, this.orthographicCamera, postConfig);

      // Physics debug overlay draws after post (debug-only; needs a 3D camera).
      if (camera3D && isPhysicsDebugEnabled()) {
        if (!this.physicsDebugOverlay) {
          this.physicsDebugOverlay = new PhysicsDebugOverlay();
        }
        this.renderer.setAutoClear(false);
        this.physicsDebugOverlay.render(this.renderer, camera3D);
      }

      // Direction-axis gizmos for 3D nodes — before the 2D layer so UI stays on top.
      if (camera3D) {
        this.renderDirectionAxes('node3d', camera3D);
      }

      // When a 3D scene opts 2D out of post, the 2D layer was NOT rendered inside
      // the composer — draw it clean on top. (With no 3D camera, 2D is already the
      // composer's base band, so nothing to add here.)
      if (!postConfig.affect2D && camera3D) {
        this.renderScene2D();
      }

      // Direction-axis gizmos for 2D nodes — over the 2D content in all sub-cases
      // (whether it was the composer's base band or drawn clean above).
      this.renderDirectionAxes('node2d', this.orthographicCamera);
    } else {
      // ── Plain two-pass path ────────────────────────────────────────────────

      // Pass 1: 3D
      if (this.activeCamera) {
        this.updateBillboardSprites(this.runtimeGraph?.rootNodes ?? [], this.activeCamera.camera);
        this.renderer.setAutoClear(true);
        this.renderer.render(this.scene, this.activeCamera.camera);
      } else {
        this.renderer.setAutoClear(true);
        this.renderer.clear();
      }

      // Pass 1.5: Physics collider debug overlay (world-space wireframes drawn on
      // top of the 3D pass). Pull-based: the running game publishes its collider
      // geometry via registerPhysicsDebugSource; this only renders when the debug
      // overlay has toggled it on. Drawn before the 2D overlay so UI stays on top.
      if (this.activeCamera && isPhysicsDebugEnabled()) {
        if (!this.physicsDebugOverlay) {
          this.physicsDebugOverlay = new PhysicsDebugOverlay();
        }
        this.renderer.setAutoClear(false);
        this.physicsDebugOverlay.render(this.renderer, this.activeCamera.camera);
      }

      // Pass 1.6: Direction-axis gizmos for 3D nodes — before the 2D pass so UI
      // stays on top of the world-space gizmos.
      if (this.activeCamera) {
        this.renderDirectionAxes('node3d', this.activeCamera.camera);
      }

      // Pass 2: 2D Overlay
      this.renderScene2D();

      // Pass 2.5: Direction-axis gizmos for 2D nodes — over the 2D content.
      this.renderDirectionAxes('node2d', this.orthographicCamera);
    }

    // Final pass: fixed HUD overlay (CanvasLayer2D). Drawn last in BOTH paths so
    // it sits above the post-processed frame; its layer mask kept it out of the
    // composer, so it is never bloomed/vignetted. Gated so overlay-free scenes
    // keep their original two passes.
    if (this.overlay2DActive && hasVisibleOverlay2D(this.runtimeGraph?.rootNodes ?? [])) {
      this.renderOverlay2D();
    }
  }

  /**
   * Draw per-node local-axis gizmos for one layer (debug-only). Gated on the
   * global axes flag the debug overlay writes; lazily builds the overlay on
   * first use so scenes that never enable it pay nothing. `camera` must be the
   * one the matching content pass used so world-space endpoints line up.
   */
  private renderDirectionAxes(kind: 'node2d' | 'node3d', camera: Camera): void {
    if (!isDirectionAxesEnabled()) {
      return;
    }
    if (!this.directionAxesOverlay) {
      this.directionAxesOverlay = new DirectionAxesOverlay();
    }
    this.renderer.setAutoClear(false);
    this.directionAxesOverlay.render(
      this.renderer,
      camera,
      this.runtimeGraph?.rootNodes ?? [],
      kind
    );
  }

  /** Draw the 2D content band over the current color buffer (clear depth, keep
   * color, don't repaint the scene background). Shared by both render paths. */
  private renderScene2D(): void {
    this.renderer.setAutoClear(false);
    this.renderer.clearDepth();

    const savedBg = this.scene.background;
    this.scene.background = null;

    flatPass(this.renderer, this.scene, () =>
      this.renderer.render(this.scene, this.orthographicCamera)
    );

    this.scene.background = savedBg;

    this.renderPhysics2DDebug();
  }

  /**
   * Godot's "Visible Collision Shapes" for the built-in 2D solver, drawn over the
   * 2D band with the orthographic camera.
   *
   * Distinct from the 3D overlay above it, which draws whatever a *game*
   * published through `registerPhysicsDebugSource` (typically a Rapier world) and
   * needs a 3D camera. A 2D collider lives in design pixels and would land
   * nowhere useful projected through one.
   */
  private renderPhysics2DDebug(): void {
    if (!isPhysicsDebugEnabled()) {
      return;
    }
    const buffers = this.sceneService.buildPhysics2DDebugBuffers();
    if (!buffers) {
      return;
    }
    if (!this.physics2DDebugOverlay) {
      this.physics2DDebugOverlay = new PhysicsDebugOverlay();
    }
    this.renderer.setAutoClear(false);
    this.physics2DDebugOverlay.renderBuffers(this.renderer, this.orthographicCamera, buffers);
  }

  /** Draw the fixed-HUD overlay band (LAYER_2D_OVERLAY, identity overlay camera)
   * clean over everything — post-processed or plain. Mirrors renderScene2D. */
  private renderOverlay2D(): void {
    this.renderer.setAutoClear(false);
    this.renderer.clearDepth();

    const savedBg = this.scene.background;
    this.scene.background = null;

    flatPass(this.renderer, this.scene, () => this.renderer.render(this.scene, this.overlayCamera));

    this.scene.background = savedBg;
  }

  /** Last-applied baked-AO suppression state (avoids re-walking every frame). */
  private lastAOSuppress: boolean | null = null;

  /** The one walk a frame makes for what shapes the look of the whole picture. */
  private surveyGraph(): {
    post: PostProcess | null;
    meshes: GeometryMesh[];
    suns: DirectionalLightNode[];
    hasWorld: boolean;
  } {
    let post: PostProcess | null = null;
    const meshes: GeometryMesh[] = [];
    const suns: DirectionalLightNode[] = [];
    let hasWorld = false;
    const stack: NodeBase[] = [...(this.runtimeGraph?.rootNodes ?? [])];
    while (stack.length > 0) {
      const node = stack.pop();
      if (!node) {
        continue;
      }
      if (node instanceof PostProcess && !post) {
        post = node;
      } else if (node instanceof GeometryMesh) {
        meshes.push(node);
      } else if (node instanceof WorldEnvironment) {
        hasWorld = true;
      } else if (node instanceof NodeBase && node.type === 'DirectionalLight') {
        // Not three.js' own light inside it, which has that type too.
        suns.push(node as DirectionalLightNode);
      }
      for (const child of node.children) {
        stack.push(child);
      }
    }
    return { post, meshes, suns, hasWorld };
  }

  /** Background, fog, tone mapping and shadow type, as the scene's WorldEnvironment says. */
  private applyWorldLook(hasWorld: boolean): void {
    if (hasWorld) this.worldLook ??= new WorldLook(this.scene, this.renderer);
    this.worldLook?.apply(this.runtimeGraph?.rootNodes ?? []);
  }

  /**
   * AO-mode cascade: resolve the scene's AO mode from its PostProcess node and
   * suppress (or restore) baked aoMaps on all GeometryMesh nodes. Non-baked
   * modes (realtime SSAO / off) suppress baked so it doesn't stack with SSAO.
   */
  private applyAOModeSuppression(post: PostProcess | null, meshes: readonly GeometryMesh[]): void {
    if (!this.runtimeGraph) {
      return;
    }
    const suppress = post ? post.getResolvedAOMode() !== 'baked' : false;
    if (suppress === this.lastAOSuppress) {
      return;
    }
    this.lastAOSuppress = suppress;
    for (const mesh of meshes) {
      mesh.setAOSuppressed(suppress);
    }
  }

  private findActivePostProcessNode(): PostProcess | null {
    return findActivePostProcess(this.runtimeGraph?.rootNodes ?? []);
  }

  private findActiveCamera(nodes: NodeBase[]): Camera3D | null {
    for (const node of nodes) {
      if (node instanceof Camera3D && node.visible) {
        // Simple check: first visible camera is active
        return node;
      }
      if (node.children && node.children.length > 0) {
        // Recurse - need to cast children to NodeBase[] effectively
        const childNodes = node.children.filter((c): c is NodeBase => c instanceof NodeBase);
        const cam = this.findActiveCamera(childNodes);
        if (cam) return cam;
      }
    }
    return null;
  }

  private findNodeById(id: string): NodeBase | null {
    if (!this.runtimeGraph) return null;
    for (const node of this.runtimeGraph.rootNodes) {
      const found = node.findById(id);
      if (found) return found;
    }
    return null;
  }

  private getProgramKeeper(): ProgramKeeper | null {
    if (this.programKeeper === undefined) {
      try {
        this.programKeeper = new ProgramKeeper(this.renderer.getWebGLRenderer());
      } catch {
        this.programKeeper = null; // no GL context (headless): nothing to hold
      }
    }
    return this.programKeeper;
  }

  /**
   * Hold and start linking the programs of `drawables`, one `pass` at a time. With an active
   * PostProcess both variants of a pass it covers: its module loads for a few frames, drawn plain.
   */
  private holdPass(
    pass: DrawPass,
    drawables: readonly Drawable[],
    options: { drawnToo?: boolean } = {}
  ): WarmProgram[] {
    const keeper = this.getProgramKeeper();
    if (!keeper || drawables.length === 0) return [];
    const camera3D = pass === '3d' ? this.activeCamera?.camera : undefined;
    const camera = camera3D ?? this.orthographicCamera;
    const post = pass === 'overlay' ? null : this.findActivePostProcessNode()?.getConfig();
    const hold = (): WarmProgram[] => {
      const programs = keeper.hold(drawables, camera, this.scene, options);
      if (post && (camera3D || post.affect2D)) {
        programs.push(
          ...keeper.hold(drawables, camera, this.scene, { ...options, offscreen: true })
        );
      }
      return programs;
    };
    // As it is drawn: fog and tone mapping are a part of the program.
    return pass === '3d' ? hold() : flatPass(this.renderer, this.scene, hold);
  }

  /** See {@link SceneServiceDelegate.holdShaderPrograms}: the meshes under `node` drawing them. */
  private holdShaderPrograms(node: NodeBase, materials: Iterable<Material>): void {
    const wanted = new Set(materials);
    const meshes = drawablesOf(node).filter(({ material }) =>
      (Array.isArray(material) ? material : [material]).some(own => wanted.has(own))
    );
    this.holdPass(drawPassOf(node), meshes, { drawnToo: true });
  }

  /** See {@link SceneService.prepareShaders}. */
  private prepareShaders(objects: Iterable<Object3D>): Promise<void> {
    // Where each stands is read now: the caller may free the objects right after this.
    const wanted = [...objects]
      .flatMap(drawablesOf)
      .map(drawable => ({ drawable, pass: drawPassOf(drawable) }));
    const requests = this.shaderRequests;
    if (!requests) return this.holdAndFinish(wanted);
    // From `onStart`: the camera and the lights of the first frame are known once all have run.
    return new Promise(resolve => requests.push({ wanted, resolve }));
  }

  /** Resolves when the programs of `wanted` are ready. Never rejects: a warm-up is only a favour. */
  private holdAndFinish(wanted: readonly ShaderRequest[]): Promise<void> {
    const programs: WarmProgram[] = [];
    try {
      for (const pass of ['3d', '2d', 'overlay'] as const) {
        const own = wanted.filter(request => request.pass === pass).map(({ drawable }) => drawable);
        programs.push(...this.holdPass(pass, own));
      }
    } catch (error) {
      console.warn('[SceneRunner] shaders were not prepared; their first draw links them.', error);
    }
    return this.programFinisher.finish(programs);
  }

  /**
   * Hand every shader of the scene to the driver before the first frame, hidden nodes included.
   * Otherwise each links when it is first drawn, one after another, and the frame waits: at the
   * start for the whole first picture, later at the first card, hit or effect.
   */
  private warmUpShaders(): void {
    const requests = this.shaderRequests ?? [];
    this.shaderRequests = null;
    this.warmUpTimers.forEach(clearTimeout);
    this.warmUpTimers = [];
    if (!this.canCompile()) {
      for (const request of requests) request.resolve();
      return;
    }
    this.resolveActiveCamera();
    // Fog, tone mapping and the shadow type are a part of the programs.
    this.applyWorldLook(this.surveyGraph().hasWorld);
    this.getProgramKeeper()?.sceneChanged();
    this.linkSceneShaders();
    if (this.batch2DEnabled) void this.holdAndFinish([{ drawable: batch2DProbe(), pass: '2d' }]);
    for (const { wanted, resolve } of requests) void this.holdAndFinish(wanted).then(resolve);
    this.warmUpTimers = WARM_UP_AGAIN_MS.map(ms =>
      setTimeout(() => this.isRunning && this.linkSceneShaders(), ms)
    );
  }

  /** Start linking what the scene's new or changed materials are drawn with; waits for nothing. */
  private linkSceneShaders(): void {
    void this.holdAndFinish(
      drawablesOf(this.scene).map(drawable => ({ drawable, pass: drawPassOf(drawable) }))
    );
  }

  private canCompile(): boolean {
    try {
      return typeof this.renderer.getWebGLRenderer()?.compile === 'function';
    } catch {
      return false; // a headless run
    }
  }

  private bindSceneServiceDelegate(): void {
    const runner = this;
    this.sceneService.setDelegate({
      getActiveCameraNode(): Camera3D | null {
        return runner.activeCamera;
      },
      getActiveCamera2DNode(): Camera2D | null {
        return runner.activeCamera2D;
      },
      getInputService(): InputService {
        return runner.inputService;
      },
      getUICamera(): Camera | null {
        return runner.orthographicCamera;
      },
      getLogicalCameraSize(): { width: number; height: number } {
        return { ...runner.logicalCameraSize };
      },
      setDesignFit(fit: { orientation?: 'fixed' | 'adaptive'; minScale?: number }): void {
        runner.setDesignFit(fit);
      },
      setActiveCameraNode(camera: Camera3D | null): void {
        runner.activeCamera = camera;
      },
      findNodeById(id: string): NodeBase | null {
        return runner.findNodeById(id);
      },
      getRootNodes(): NodeBase[] {
        return runner.runtimeGraph?.rootNodes ?? [];
      },
      getAudioService(): AudioService {
        return runner.audioService;
      },
      getLocalizationService(): LocalizationService | null {
        return runner.localization;
      },
      getAssetLoader(): AssetLoader {
        return runner.assetLoader;
      },
      getResourceManager(): ResourceManager {
        return runner.resourceManager;
      },
      getECSService(): ECSService | null {
        return runner.runtimeGraph ? runner.ecsService : null;
      },
      getGameTime(): GameTime {
        return runner.gameTime;
      },
      getRandom(): SeededRandom {
        return runner.random;
      },
      getFrameNumber(): number {
        return runner.frameNumber;
      },
      holdShaderPrograms(node: NodeBase, materials: Iterable<Material>): void {
        runner.holdShaderPrograms(node, materials);
      },
      prepareShaders(objects: Iterable<Object3D>): Promise<void> {
        return runner.prepareShaders(objects);
      },
      noteExternalCommand(name: string, args?: Record<string, unknown>): void {
        runner.runTap?.input({ kind: 'command', name, ...(args !== undefined ? { args } : {}) });
      },
      isRealtime(): boolean {
        return runner.timeConfig.mode !== 'manual';
      },
      raycastViewport(normalizedX: number, normalizedY: number): SceneRaycastHit | null {
        return runner.raycastViewport(normalizedX, normalizedY);
      },
      reportFrameProfilerActivities(activities: readonly FrameProfilerActivity[]): void {
        runner.reportFrameProfilerActivities(activities);
      },
      loadAndStartScene(path: string): Promise<void> {
        return runner.loadAndStartScene(path);
      },
      instantiatePrefab(
        path: string,
        parent?: NodeBase | null,
        instanceId?: string
      ): Promise<NodeBase> {
        return runner.instantiatePrefab(path, parent, instanceId);
      },
    });
  }

  private reportFrameProfilerActivities(activities: readonly FrameProfilerActivity[]): void {
    this.currentFrameProfilerActivities = this.normalizeFrameProfilerActivities(activities);
  }

  /**
   * The runner's own normalized copy of this frame's reports — built fresh by
   * {@link normalizeFrameProfilerActivities} on every report and replaced (never
   * mutated) afterwards, so the reporter cannot reach into it and no defensive
   * per-entry copy is needed. The `.map(spread)` that used to live here doubled
   * the allocation for nothing.
   */
  private getFrameProfilerActivitiesSnapshot(): readonly FrameProfilerActivity[] | undefined {
    return this.currentFrameProfilerActivities.length === 0
      ? undefined
      : this.currentFrameProfilerActivities;
  }

  private normalizeFrameProfilerActivities(
    activities: readonly FrameProfilerActivity[]
  ): FrameProfilerActivity[] {
    const normalized: FrameProfilerActivity[] = [];

    for (const activity of activities) {
      const label = typeof activity.label === 'string' ? activity.label.trim() : '';
      if (!label) {
        continue;
      }

      const selfTimeMs = this.normalizeFrameProfilerValue(activity.selfTimeMs);
      if (selfTimeMs === null) {
        continue;
      }

      const totalTimeMs = this.normalizeFrameProfilerValue(activity.totalTimeMs);
      normalized.push(
        totalTimeMs === null
          ? { label, selfTimeMs }
          : {
              label,
              selfTimeMs,
              totalTimeMs: Math.max(totalTimeMs, selfTimeMs),
            }
      );
    }

    return normalized;
  }

  private normalizeFrameProfilerValue(value: number | undefined): number | null {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
      return null;
    }

    return value;
  }

  private runFixedUpdates(): void {
    const fixedTimeStep = this.ecsService.fixedTimeStep;
    if (fixedTimeStep <= 0 || this.fixedTimeAccumulator < fixedTimeStep) {
      return;
    }

    let executedSteps = 0;
    let simulatedTime = this.elapsedTime - this.fixedTimeAccumulator;

    while (
      this.fixedTimeAccumulator >= fixedTimeStep &&
      executedSteps < this.ecsService.maxFixedStepsPerFrame
    ) {
      this.fixedTimeAccumulator -= fixedTimeStep;
      simulatedTime += fixedTimeStep;
      this.ecsService.setFrameMetrics(simulatedTime, this.frameNumber);
      this.ecsService.fixedUpdate(fixedTimeStep);
      // No-op unless something touched `scene.physics2d`; a project without
      // physics pays one method call and no import (SceneRunner never names the
      // service, so it adds no value import for the export to pin).
      this.sceneService.stepPhysics2D(fixedTimeStep);
      executedSteps += 1;
    }

    if (executedSteps === this.ecsService.maxFixedStepsPerFrame) {
      this.fixedTimeAccumulator = Math.min(this.fixedTimeAccumulator, fixedTimeStep);
    }
  }

  private flushInstancedNodes(): void {
    const graph = this.runtimeGraph;
    if (!graph) {
      return;
    }

    const stack = [...graph.rootNodes];
    while (stack.length > 0) {
      const node = stack.pop();
      if (!node) {
        continue;
      }

      if (node instanceof InstancedMesh3D) {
        node.flush();
      }

      for (const child of node.children) {
        if (child instanceof NodeBase) {
          stack.push(child);
        }
      }
    }
  }

  private raycastViewport(normalizedX: number, normalizedY: number): SceneRaycastHit | null {
    if (!this.runtimeGraph) {
      return null;
    }

    // Overlay band (CanvasLayer2D) is topmost — pick it first.
    if (this.overlay2DActive) {
      const overlayHit = this.raycastWithCamera(
        normalizedX,
        normalizedY,
        this.overlayCamera,
        LAYER_2D_OVERLAY
      );
      if (overlayHit) {
        return overlayHit;
      }
    }

    const uiHit = this.raycastWithCamera(
      normalizedX,
      normalizedY,
      this.orthographicCamera,
      LAYER_2D
    );
    if (uiHit) {
      return uiHit;
    }

    if (!this.activeCamera) {
      return null;
    }

    return this.raycastWithCamera(normalizedX, normalizedY, this.activeCamera.camera, LAYER_3D);
  }

  private raycastWithCamera(
    normalizedX: number,
    normalizedY: number,
    camera: Camera,
    layer: number
  ): SceneRaycastHit | null {
    this.raycastPointer.set(normalizedX, normalizedY);
    this.raycaster.layers.set(layer);
    this.raycaster.setFromCamera(this.raycastPointer, camera);

    const intersections = this.raycaster.intersectObjects(this.scene.children, true);
    for (const intersection of intersections) {
      // Three.js' Raycaster intentionally ignores Object3D.visible, but for
      // input/picking a hidden node (or one nested under a hidden ancestor —
      // e.g. a closed shop panel) must not intercept the ray.
      if (!this.isObjectVisibleInHierarchy(intersection.object)) {
        continue;
      }

      const node = this.resolveNodeFromObject(intersection.object);
      if (!node) {
        continue;
      }

      return {
        node,
        distance: intersection.distance,
        point: intersection.point.clone(),
        object: intersection.object,
        instanceId:
          typeof intersection.instanceId === 'number' ? intersection.instanceId : undefined,
      };
    }

    return null;
  }

  private resolveNodeFromObject(object: Object3D): NodeBase | null {
    let current: Object3D | null = object;

    while (current) {
      if (current instanceof NodeBase) {
        return current;
      }
      current = current.parent;
    }

    return null;
  }

  /**
   * True only if the object and every ancestor up to the scene root are visible.
   * Mirrors how WebGLRenderer skips an invisible subtree, which Raycaster does not.
   */
  private isObjectVisibleInHierarchy(object: Object3D): boolean {
    let current: Object3D | null = object;

    while (current) {
      if (!current.visible) {
        return false;
      }
      current = current.parent;
    }

    return true;
  }

  private updateBillboardSprites(nodes: NodeBase[], camera: Camera): void {
    camera.getWorldQuaternion(this.billboardQuaternion);
    camera.getWorldPosition(this.billboardPosition);
    this.turnBillboards(nodes, this.billboardQuaternion, this.billboardPosition);
  }

  private turnBillboards(
    nodes: NodeBase[],
    cameraQuaternion: Quaternion,
    cameraPosition: Vector3
  ): void {
    for (const node of nodes) {
      if (node instanceof Particles3D) {
        // Particles3D also needs the camera position (trails) and latches
        // world-space compensation each rendered frame.
        node.syncRenderState(cameraQuaternion, cameraPosition);
        node.updateMatrixWorld(true); // the frame's own matrix update is behind us
      } else if (node instanceof Sprite3D || node instanceof AnimatedSprite3D) {
        node.applyBillboard(cameraQuaternion);
        node.updateMatrixWorld(true);
      }
      if (node.children.length > 0) {
        this.turnBillboards(node.children, cameraQuaternion, cameraPosition);
      }
    }
  }

  /**
   * Remove editor-only annotation nodes (`editorOnly: true` — labels, guides,
   * design notes) from a play-mode graph. They render while authoring in the
   * editor viewport but never enter a running scene — and since exported games
   * run scenes through this same runner, they never ship either.
   */
  private stripEditorOnly(nodes: NodeBase[]): NodeBase[] {
    const kept: NodeBase[] = [];
    for (const node of nodes) {
      if (this.isEditorOnly(node)) {
        node.removeFromParent();
        node.dispose();
        continue;
      }
      const childNodes = node.children.filter(
        (child): child is NodeBase => child instanceof NodeBase
      );
      if (childNodes.length > 0) {
        this.stripEditorOnly(childNodes);
      }
      kept.push(node);
    }
    return kept;
  }

  private isEditorOnly(node: NodeBase): boolean {
    const properties = node.properties as Record<string, unknown> | undefined;
    return this.toBooleanLike(properties?.editorOnly) === true;
  }

  private applyInitialVisibility(nodes: NodeBase[]): void {
    for (const node of nodes) {
      const initialVisibility = this.readInitialVisibility(node);
      if (initialVisibility !== undefined) {
        node.visible = initialVisibility;
        node.properties.visible = initialVisibility;
      }

      const childNodes = node.children.filter(
        (child): child is NodeBase => child instanceof NodeBase
      );
      if (childNodes.length > 0) {
        this.applyInitialVisibility(childNodes);
      }
    }
  }

  private readInitialVisibility(node: NodeBase): boolean | undefined {
    const properties = node.properties as Record<string, unknown> | undefined;
    const direct = properties?.initiallyVisible;
    const legacySnakeCase = properties?.initially_visible;
    const userDataProps = (node.userData.properties as Record<string, unknown> | undefined)
      ?.initiallyVisible;

    return (
      this.toBooleanLike(direct) ??
      this.toBooleanLike(legacySnakeCase) ??
      this.toBooleanLike(userDataProps)
    );
  }

  private toBooleanLike(value: unknown): boolean | undefined {
    if (typeof value === 'boolean') {
      return value;
    }

    if (typeof value === 'string') {
      const normalized = value.trim().toLowerCase();
      if (normalized === 'true') {
        return true;
      }
      if (normalized === 'false') {
        return false;
      }
      return undefined;
    }

    return undefined;
  }

  private reflowRoot2DNodes(): void {
    if (!this.runtimeGraph) {
      return;
    }

    const currentRootSize = {
      width: Math.max(1, this.logicalCameraSize.width),
      height: Math.max(1, this.logicalCameraSize.height),
    };

    const safeInsets = this.safeInsetsInDesignUnits(currentRootSize);
    for (const node of this.runtimeGraph.rootNodes) {
      if (node instanceof Node2D) {
        node.applyAnchoredLayoutRecursive(currentRootSize, this.rootLayoutAuthoredSize, safeInsets);
      }
    }

    // Route CanvasLayer2D subtrees to the fixed overlay band (and everything
    // else to the main 2D band). Also tells us whether the overlay passes are
    // needed this frame.
    this.overlay2DActive = assign2DLayers(this.runtimeGraph.rootNodes);

    // Draw order for the 2D overlay pass follows the scene-graph hierarchy.
    if (this.batch2DEnabled) {
      if (!this.batch2D) {
        this.batch2D = new Batch2DSystem(this.scene);
      }
      // Single DFS: stamp renderOrder AND collect the ordered mesh list into the
      // pooled buffer (entries overwritten in place; see `ordered2DBuffer`).
      this.ordered2DCount = 0;
      assign2DRenderOrder(this.runtimeGraph.rootNodes, this.collectOrdered2D);
      const ordered = this.ordered2DBuffer;
      // The batcher reads `length`, so truncate — a no-op unless the mesh count shrank.
      ordered.length = this.ordered2DCount;
    } else {
      assign2DRenderOrder(this.runtimeGraph.rootNodes);
    }
  }

  private stopAudioPlayers(node: NodeBase): void {
    if (node instanceof AudioPlayer) {
      node.stop();
    }

    for (const child of node.children) {
      this.stopAudioPlayers(child);
    }
  }

  private detachScripts(node: NodeBase): void {
    for (const component of node.components) {
      if (component.onDetach) {
        try {
          component.onDetach();
        } catch (error) {
          console.error('[SceneRunner] Component onDetach failed during stop()', {
            componentId: component.id,
            nodeId: node.nodeId,
            error,
          });
        }
      }
      // Same safety net as NodeBase.removeComponent: an override that skipped
      // super.onDetach() must not leave handlers on other nodes behind.
      disconnectSignalTargetEverywhere(component);

      if (component.resetStartedState) {
        component.resetStartedState();
      } else {
        component._started = false;
      }
    }

    for (const child of node.children) {
      if (child instanceof NodeBase) {
        this.detachScripts(child);
      }
    }
  }

  private notifyFrameListeners(sample: SceneRunnerFrameSample): void {
    for (const listener of this.frameListeners) {
      listener(sample);
    }
  }
}

/**
 * Re-rasterise every UI control's caption under `roots` (a font registered after they drew). By
 * shape, not `instanceof UIControl2D`: the player always keeps this module, and a value import
 * would pin the UI controls into every build that strips them.
 */
function repaintLabels(roots: readonly NodeBase[]): void {
  const visit = (node: NodeBase): void => {
    const control = node as NodeBase & { repaintLabel?: unknown };
    if (typeof control.repaintLabel === 'function') control.repaintLabel();
    for (const child of node.children) if (child instanceof NodeBase) visit(child);
  };
  for (const root of roots) visit(root);
}

/** {@link SceneRunner.setRunOverrides}: a test run's seed, locale, reduced motion, save, ad outcomes and component config. */
export interface RunOverrides {
  seed?: number;
  /** The locale the run starts in (`pix3 play --locale`), whatever the editor's preview or the default. */
  locale?: string;
  /** Force `scene.app.reducedMotion` (`pix3 play --reduced-motion`), whatever the system or the game says. */
  reducedMotion?: boolean;
  /** The save a test run plays with (`pix3 play --storage`): `'memory'` or `{ snapshot }`. */
  storage?: StorageRunMode;
  /**
   * Ad outcomes (`platform.showRewarded` / `showInterstitial`), whatever adapter the game has: one
   * for every show, or one per show in order (`'unavailable'` after the list). `pix3 play --ads`.
   */
  ads?: AdRunOutcome | readonly AdRunOutcome[];
  config?: Record<string, Record<string, Record<string, unknown>>>;
  /**
   * Record this run (`pix3 play --record`): the host attaches a `RunRecorder` before the first
   * tick; `every` = ticks between checkpoints (30). The runner itself does not read it.
   */
  record?: { every?: number };
  /**
   * Replay this recording (`pix3 play --replay`): the text of a `.pix3replay` file. The host sets
   * the run up from its header and drives the ticks (`replayRunTape`); the runner does not read it.
   */
  replay?: string;
}
