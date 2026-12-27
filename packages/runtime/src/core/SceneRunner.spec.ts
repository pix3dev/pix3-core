import { afterEach, describe, expect, it, vi } from 'vitest';
import { Scene as ThreeScene } from 'three';

import { AudioService } from './AudioService';
import type { RuntimeRenderer } from './RuntimeRenderer';
import type { SceneGraph } from './SceneManager';
import { SceneManager } from './SceneManager';
import { SceneLoader } from './SceneLoader';
import { SceneSaver } from './SceneSaver';
import { ScriptRegistry } from './ScriptRegistry';
import { SceneRunner } from './SceneRunner';
import { AssetLoader } from './AssetLoader';
import { ResourceManager } from './ResourceManager';
import { Script } from './ScriptComponent';
import type { FrameProfilerActivity } from './SceneService';
import { Camera3D } from '../nodes/3D/Camera3D';
import { NodeBase } from '../nodes/NodeBase';
import { resetProjectFontRegistry } from './ProjectFontLoader';
import { setPhysicsDebugEnabled } from './game-debug';

function createRendererStub(width: number, height: number): RuntimeRenderer {
  const canvas = document.createElement('canvas');
  Object.defineProperty(canvas, 'clientWidth', { value: width, configurable: true });
  Object.defineProperty(canvas, 'clientHeight', { value: height, configurable: true });

  return {
    beginStatsFrame: vi.fn(),
    domElement: canvas,
    render: vi.fn(),
    setAutoClear: vi.fn(),
    clear: vi.fn(),
    clearDepth: vi.fn(),
    getStatsSnapshot: vi.fn(() => ({
      calls: 0,
      triangles: 0,
      points: 0,
      lines: 0,
      geometries: 0,
      textures: 0,
      programs: 0,
    })),
  } as unknown as RuntimeRenderer;
}

function createSceneManagerStub(): SceneManager {
  return {} as unknown as SceneManager;
}

function createGraph(cameraNode: Camera3D): SceneGraph {
  return {
    version: '1.0.0',
    metadata: {},
    rootNodes: [cameraNode],
    nodeMap: new Map([[cameraNode.nodeId, cameraNode]]),
  };
}

class FrameProfilerScript extends Script {
  constructor(private readonly activities: readonly FrameProfilerActivity[]) {
    super('frame-profiler-script', 'FrameProfilerScript');
  }

  onUpdate(): void {
    this.scene?.reportFrameProfilerActivities(this.activities);
  }
}

class LifecycleScript extends Script {
  detachCalls = 0;

  override onDetach(): void {
    this.detachCalls += 1;
  }
}

class DtRecordingScript extends Script {
  readonly received: number[] = [];

  constructor() {
    super('dt-recording-script', 'DtRecordingScript');
  }

  override onUpdate(dt: number): void {
    this.received.push(dt);
  }
}

describe('SceneRunner camera projection updates', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('uses the project viewport base size for the 2D camera without a legacy viewport node', () => {
    const renderer = createRendererStub(300, 150);
    const runner = new SceneRunner(
      createSceneManagerStub(),
      renderer,
      new AudioService(),
      new AssetLoader(new ResourceManager('/'), new AudioService()),
      { width: 1920, height: 1080 }
    );
    const cameraNode = new Camera3D({
      id: 'runtime-perspective-base',
      name: 'Camera',
      projection: 'perspective',
    });

    (
      runner as unknown as {
        runtimeGraph: SceneGraph;
        render: () => void;
      }
    ).runtimeGraph = createGraph(cameraNode);

    (runner as unknown as { render: () => void }).render();

    const overlayCamera = (
      runner as unknown as { orthographicCamera: import('three').OrthographicCamera }
    ).orthographicCamera;
    expect(overlayCamera.left).toBe(-1080);
    expect(overlayCamera.right).toBe(1080);
    expect(overlayCamera.top).toBe(540);
    expect(overlayCamera.bottom).toBe(-540);
  });

  it('updates orthographic active camera bounds from viewport aspect and size', () => {
    const renderer = createRendererStub(300, 150);
    const runner = new SceneRunner(
      createSceneManagerStub(),
      renderer,
      new AudioService(),
      new AssetLoader(new ResourceManager('/'), new AudioService())
    );
    const cameraNode = new Camera3D({
      id: 'runtime-ortho',
      name: 'Camera',
      projection: 'orthographic',
      orthographicSize: 8,
    });

    (
      runner as unknown as {
        activeCamera: Camera3D;
        runtimeGraph: SceneGraph;
        scene: ThreeScene;
        render: () => void;
      }
    ).activeCamera = cameraNode;
    (runner as unknown as { runtimeGraph: SceneGraph }).runtimeGraph = createGraph(cameraNode);

    (runner as unknown as { render: () => void }).render();

    const camera = cameraNode.camera as import('three').OrthographicCamera;
    expect(camera.top).toBe(4);
    expect(camera.bottom).toBe(-4);
    expect(camera.left).toBe(-8);
    expect(camera.right).toBe(8);
  });

  it('keeps perspective camera aspect updates unchanged', () => {
    const renderer = createRendererStub(320, 160);
    const runner = new SceneRunner(
      createSceneManagerStub(),
      renderer,
      new AudioService(),
      new AssetLoader(new ResourceManager('/'), new AudioService())
    );
    const cameraNode = new Camera3D({
      id: 'runtime-perspective',
      name: 'Camera',
      projection: 'perspective',
    });

    (
      runner as unknown as {
        activeCamera: Camera3D;
        runtimeGraph: SceneGraph;
        scene: ThreeScene;
        render: () => void;
      }
    ).activeCamera = cameraNode;
    (runner as unknown as { runtimeGraph: SceneGraph }).runtimeGraph = createGraph(cameraNode);

    (runner as unknown as { render: () => void }).render();

    const camera = cameraNode.camera as import('three').PerspectiveCamera;
    expect(camera.aspect).toBe(2);
  });

  it('includes per-frame profiler activities in frame samples and resets missing reports', () => {
    const renderer = createRendererStub(320, 160);
    const audioService = {
      stopAll: vi.fn(),
      resetBuses: vi.fn(),
      applySnapshot: vi.fn(),
      setPaused: vi.fn(),
    } as unknown as AudioService;
    const runner = new SceneRunner(
      createSceneManagerStub(),
      renderer,
      audioService,
      new AssetLoader(new ResourceManager('/'))
    );
    const cameraNode = new Camera3D({
      id: 'runtime-profiler',
      name: 'Camera',
      projection: 'perspective',
    });
    const reporter = new FrameProfilerScript([
      { label: 'Physics', selfTimeMs: 1.5, totalTimeMs: 2.25 },
      { label: 'Audio', selfTimeMs: 0.25 },
    ]);
    cameraNode.addComponent(reporter);

    const runnerInternals = runner as unknown as {
      activeCamera: Camera3D;
      runtimeGraph: SceneGraph;
      sceneService: import('./SceneService').SceneService;
      isRunning: boolean;
      tick: () => void;
      clock: { getDelta: () => number };
    };

    cameraNode.scene = runnerInternals.sceneService;
    runnerInternals.activeCamera = cameraNode;
    runnerInternals.runtimeGraph = createGraph(cameraNode);
    runnerInternals.isRunning = true;

    vi.spyOn(runnerInternals.clock, 'getDelta').mockReturnValue(1 / 60);
    vi.spyOn(globalThis, 'requestAnimationFrame').mockReturnValue(1);

    const samples: import('./SceneRunner').SceneRunnerFrameSample[] = [];
    runner.subscribeFrameStats(sample => {
      samples.push(sample);
    });

    runnerInternals.tick();
    cameraNode.removeComponent(reporter);
    runnerInternals.tick();

    expect(samples).toHaveLength(2);
    expect(samples[0]?.profilerActivities).toEqual([
      { label: 'Physics', selfTimeMs: 1.5, totalTimeMs: 2.25 },
      { label: 'Audio', selfTimeMs: 0.25 },
    ]);
    // Reports are per frame: the reporter is gone, so the list is too.
    expect(samples[1]?.profilerActivities).toBeUndefined();
  });

  /**
   * The Profiler used to read `FPS 60 / Frame 16.7 ms / Logic 0.3 / Render 1.1`
   * while ~7 % of frames blew past 20 ms, because nothing in the sample could
   * say that the missing ~15 ms was not the game's work. These two scalars are
   * that missing statement, so they are pinned here.
   */
  it('reports how late the frame was delivered and how much of it was neither logic nor render', () => {
    const renderer = createRendererStub(320, 160);
    const runner = new SceneRunner(
      createSceneManagerStub(),
      renderer,
      new AudioService(),
      new AssetLoader(new ResourceManager('/'))
    );
    const cameraNode = new Camera3D({
      id: 'runtime-frame-accounting',
      name: 'Camera',
      projection: 'perspective',
    });

    // A fake monotonic clock that ONLY advances where this test says so: the
    // script below burns 6 ms of "logic", everything else is instantaneous.
    let nowMs = 1_000;
    const advanceMs = 6;
    class BurnLogicScript extends Script {
      constructor() {
        super('burn-logic-script', 'BurnLogicScript');
      }

      override onUpdate(): void {
        nowMs += advanceMs;
      }
    }
    cameraNode.addComponent(new BurnLogicScript());

    const runnerInternals = runner as unknown as {
      activeCamera: Camera3D;
      runtimeGraph: SceneGraph;
      sceneService: import('./SceneService').SceneService;
      isRunning: boolean;
      tick: (rafTimestampMs?: number) => void;
      clock: { getDelta: () => number };
    };
    cameraNode.scene = runnerInternals.sceneService;
    runnerInternals.activeCamera = cameraNode;
    runnerInternals.runtimeGraph = createGraph(cameraNode);
    runnerInternals.isRunning = true;

    vi.spyOn(globalThis, 'requestAnimationFrame').mockReturnValue(1);
    vi.spyOn(performance, 'now').mockImplementation(() => nowMs);
    const deltaSpy = vi.spyOn(runnerInternals.clock, 'getDelta');

    const samples: import('./SceneRunner').SceneRunnerFrameSample[] = [];
    runner.subscribeFrameStats(sample => {
      samples.push(sample);
    });

    // Frame 1 — a 50 ms frame that only spent 6 ms doing work. 44 ms of it was
    // somebody else's; the browser also handed us the callback 18 ms late.
    deltaSpy.mockReturnValue(0.05);
    runnerInternals.tick(nowMs - 18);
    // Frame 2 — a normal 16.7 ms frame delivered on time.
    deltaSpy.mockReturnValue(1 / 60);
    runnerInternals.tick(nowMs);
    // Frame 3 — work outstripped the reported delta, so there is nothing
    // unaccounted for: the value clamps at zero rather than going negative.
    deltaSpy.mockReturnValue(0.004);
    runnerInternals.tick(nowMs);

    expect(samples).toHaveLength(3);

    expect(samples[0]?.logicMs).toBeCloseTo(advanceMs, 5);
    expect(samples[0]?.renderMs).toBe(0);
    expect(samples[0]?.totalFrameMs).toBeCloseTo(advanceMs, 5);
    expect(samples[0]?.unaccountedMs).toBeCloseTo(50 - advanceMs, 5);
    expect(samples[0]?.rafLatenessMs).toBeCloseTo(18, 5);
    // The whole point: work time and frame duration are different numbers.
    expect(samples[0]?.totalFrameMs).not.toBeCloseTo((samples[0]?.dt ?? 0) * 1000, 1);

    expect(samples[1]?.unaccountedMs).toBeCloseTo(1000 / 60 - advanceMs, 5);
    expect(samples[1]?.rafLatenessMs).toBe(0);

    expect(samples[2]?.unaccountedMs).toBe(0);
  });

  it('reports zero frame-delivery lateness for ticks that no animation frame drove', () => {
    const renderer = createRendererStub(320, 160);
    const runner = new SceneRunner(
      createSceneManagerStub(),
      renderer,
      new AudioService(),
      new AssetLoader(new ResourceManager('/'))
    );
    const cameraNode = new Camera3D({
      id: 'runtime-frame-accounting-manual',
      name: 'Camera',
      projection: 'perspective',
    });

    const runnerInternals = runner as unknown as {
      activeCamera: Camera3D;
      runtimeGraph: SceneGraph;
      sceneService: import('./SceneService').SceneService;
      isRunning: boolean;
      tick: (rafTimestampMs?: number) => void;
      clock: { getDelta: () => number };
    };
    cameraNode.scene = runnerInternals.sceneService;
    runnerInternals.activeCamera = cameraNode;
    runnerInternals.runtimeGraph = createGraph(cameraNode);
    runnerInternals.isRunning = true;

    vi.spyOn(runnerInternals.clock, 'getDelta').mockReturnValue(1 / 60);
    vi.spyOn(globalThis, 'requestAnimationFrame').mockReturnValue(1);
    vi.spyOn(performance, 'now').mockReturnValue(5_000);

    const samples: import('./SceneRunner').SceneRunnerFrameSample[] = [];
    runner.subscribeFrameStats(sample => {
      samples.push(sample);
    });

    // start()/resume() call tick() directly, with no rAF timestamp to compare
    // against — reporting a bogus lateness there would be worse than reporting none.
    runnerInternals.tick();

    expect(samples[0]?.rafLatenessMs).toBe(0);
  });

  it('scales the gameplay delta by the global Time.scale (slow-mo and hitstop)', () => {
    const audioService = {
      stopAll: vi.fn(),
      resetBuses: vi.fn(),
      applySnapshot: vi.fn(),
      setPaused: vi.fn(),
    } as unknown as AudioService;
    const runner = new SceneRunner(
      createSceneManagerStub(),
      createRendererStub(320, 160),
      audioService,
      new AssetLoader(new ResourceManager('/'), new AudioService())
    );
    const cameraNode = new Camera3D({
      id: 'runtime-timescale',
      name: 'Camera',
      projection: 'perspective',
    });
    const recorder = new DtRecordingScript();
    cameraNode.addComponent(recorder);

    const internals = runner as unknown as {
      activeCamera: Camera3D;
      runtimeGraph: SceneGraph;
      sceneService: import('./SceneService').SceneService;
      isRunning: boolean;
      tick: () => void;
      clock: { getDelta: () => number };
      gameTime: import('./GameTime').GameTime;
    };

    cameraNode.scene = internals.sceneService;
    internals.activeCamera = cameraNode;
    internals.runtimeGraph = createGraph(cameraNode);
    internals.isRunning = true;

    vi.spyOn(internals.clock, 'getDelta').mockReturnValue(1 / 60);
    vi.spyOn(globalThis, 'requestAnimationFrame').mockReturnValue(1);

    // Frame 1: normal speed.
    internals.tick();
    // Frame 2: half speed.
    internals.gameTime.setScale(0.5);
    internals.tick();
    // Frame 3: frozen by a hitstop.
    internals.gameTime.hitstop(1000);
    internals.tick();

    expect(recorder.received).toHaveLength(3);
    expect(recorder.received[0]).toBeCloseTo(1 / 60, 6);
    expect(recorder.received[1]).toBeCloseTo(1 / 120, 6);
    expect(recorder.received[2]).toBe(0);
  });

  it('auto-muffles audio in slow motion and restores at normal speed', () => {
    const applySnapshot = vi.fn();
    const audioService = {
      stopAll: vi.fn(),
      resetBuses: vi.fn(),
      applySnapshot,
      setPaused: vi.fn(),
    } as unknown as AudioService;
    const runner = new SceneRunner(
      createSceneManagerStub(),
      createRendererStub(320, 160),
      audioService,
      new AssetLoader(new ResourceManager('/'), new AudioService())
    );
    const cameraNode = new Camera3D({
      id: 'runtime-muffle',
      name: 'Camera',
      projection: 'perspective',
    });

    const internals = runner as unknown as {
      activeCamera: Camera3D;
      runtimeGraph: SceneGraph;
      sceneService: import('./SceneService').SceneService;
      isRunning: boolean;
      tick: () => void;
      clock: { getDelta: () => number };
      gameTime: import('./GameTime').GameTime;
    };

    cameraNode.scene = internals.sceneService;
    internals.activeCamera = cameraNode;
    internals.runtimeGraph = createGraph(cameraNode);
    internals.isRunning = true;

    vi.spyOn(internals.clock, 'getDelta').mockReturnValue(1 / 60);
    vi.spyOn(globalThis, 'requestAnimationFrame').mockReturnValue(1);

    // Normal speed → no snapshot change.
    internals.tick();
    expect(applySnapshot).not.toHaveBeenCalled();

    // Enter slow-mo → muffle exactly once.
    internals.gameTime.setScale(0.5);
    internals.tick();
    expect(applySnapshot).toHaveBeenCalledTimes(1);
    expect(applySnapshot).toHaveBeenLastCalledWith('muffled');

    // Still slow → guarded, no repeat ramp.
    internals.tick();
    expect(applySnapshot).toHaveBeenCalledTimes(1);

    // A hitstop forces scale to 0 but baseScale stays 0.5 → still no new call.
    internals.gameTime.hitstop(1000);
    internals.tick();
    expect(applySnapshot).toHaveBeenCalledTimes(1);

    // Back to normal speed → restore default (clears the hitstop first).
    internals.gameTime.reset();
    internals.tick();
    expect(applySnapshot).toHaveBeenCalledTimes(2);
    expect(applySnapshot).toHaveBeenLastCalledWith('default');
  });

  it('does not muffle audio for a hitstop from normal speed', () => {
    const applySnapshot = vi.fn();
    const audioService = {
      stopAll: vi.fn(),
      resetBuses: vi.fn(),
      applySnapshot,
      setPaused: vi.fn(),
    } as unknown as AudioService;
    const runner = new SceneRunner(
      createSceneManagerStub(),
      createRendererStub(320, 160),
      audioService,
      new AssetLoader(new ResourceManager('/'), new AudioService())
    );
    const cameraNode = new Camera3D({
      id: 'runtime-hitstop',
      name: 'Camera',
      projection: 'perspective',
    });

    const internals = runner as unknown as {
      activeCamera: Camera3D;
      runtimeGraph: SceneGraph;
      sceneService: import('./SceneService').SceneService;
      isRunning: boolean;
      tick: () => void;
      clock: { getDelta: () => number };
      gameTime: import('./GameTime').GameTime;
    };

    cameraNode.scene = internals.sceneService;
    internals.activeCamera = cameraNode;
    internals.runtimeGraph = createGraph(cameraNode);
    internals.isRunning = true;

    vi.spyOn(internals.clock, 'getDelta').mockReturnValue(1 / 60);
    vi.spyOn(globalThis, 'requestAnimationFrame').mockReturnValue(1);

    internals.tick();
    internals.gameTime.hitstop(50);
    internals.tick();

    expect(applySnapshot).not.toHaveBeenCalled();
  });

  it('detaches runtime scripts and resets started state when stopping', () => {
    const audioService = {
      stopAll: vi.fn(),
      resetBuses: vi.fn(),
      applySnapshot: vi.fn(),
      setPaused: vi.fn(),
    } as unknown as AudioService;
    const runner = new SceneRunner(
      createSceneManagerStub(),
      createRendererStub(320, 160),
      audioService,
      new AssetLoader(new ResourceManager('/'), new AudioService())
    );
    const rootNode = new NodeBase({ id: 'runtime-root', name: 'Runtime Root' });
    const script = new LifecycleScript('lifecycle-script', 'LifecycleScript');
    rootNode.addComponent(script);
    script._started = true;

    (runner as unknown as { runtimeGraph: SceneGraph; isRunning: boolean }).runtimeGraph = {
      version: '1.0.0',
      metadata: {},
      rootNodes: [rootNode],
      nodeMap: new Map([[rootNode.nodeId, rootNode]]),
    };
    (runner as unknown as { isRunning: boolean }).isRunning = true;

    runner.stop();

    expect(script.detachCalls).toBe(1);
    expect(script._started).toBe(false);
    expect(vi.mocked(audioService.stopAll)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(audioService.resetBuses)).toHaveBeenCalledTimes(1);
  });

  it('resets the AO-suppression memo on stop so the next scene re-applies it', () => {
    const runner = new SceneRunner(
      createSceneManagerStub(),
      createRendererStub(320, 160),
      new AudioService(),
      new AssetLoader(new ResourceManager('/'), new AudioService())
    );
    (runner as unknown as { lastAOSuppress: boolean | null }).lastAOSuppress = true;

    runner.stop();

    expect((runner as unknown as { lastAOSuppress: boolean | null }).lastAOSuppress).toBeNull();
  });
});

const CAMERA_SCENE_YAML = `version: 1.0.0
root:
  - id: cam-a
    type: Camera3D
    name: Scene A Camera
`;

const SCENE_B_YAML = `version: 1.0.0
root:
  - id: b-root
    type: Group2D
    name: SceneB Root
    properties:
      width: 100
      height: 100
`;

/** ResourceManager that serves scene text from an in-memory map (no network). */
class InMemoryResourceManager extends ResourceManager {
  constructor(private readonly files: Record<string, string>) {
    super('/');
  }

  override async readText(resource: string): Promise<string> {
    const key = resource.replace(/^res:\/\//i, '');
    const text = this.files[key];
    if (text === undefined) {
      throw new Error(`InMemoryResourceManager: no file at ${resource}`);
    }
    return text;
  }
}

function createRealSceneManager(
  resourceManager: ResourceManager,
  audioService: AudioService
): { sceneManager: SceneManager; assetLoader: AssetLoader } {
  const assetLoader = new AssetLoader(resourceManager, audioService);
  const sceneLoader = new SceneLoader(assetLoader, new ScriptRegistry(), resourceManager);
  return { sceneManager: new SceneManager(sceneLoader, new SceneSaver()), assetLoader };
}

describe('SceneRunner scene transitions (loadAndStartScene)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('runs a scene through the extracted runGraph path via startScene', async () => {
    vi.spyOn(globalThis, 'requestAnimationFrame').mockReturnValue(1 as unknown as number);
    const audioService = new AudioService();
    const resourceManager = new InMemoryResourceManager({});
    const { sceneManager, assetLoader } = createRealSceneManager(resourceManager, audioService);
    const runner = new SceneRunner(
      sceneManager,
      createRendererStub(320, 160),
      audioService,
      assetLoader
    );

    const graph = await sceneManager.parseScene(CAMERA_SCENE_YAML, { filePath: 'a.pix3scene' });
    sceneManager.setActiveSceneGraph('a.pix3scene', graph);

    await runner.startScene('a.pix3scene');

    expect(runner.running).toBe(true);
    expect(runner.getLiveRootNodes()).toHaveLength(1);
    runner.stop();
  });

  it('is already running when the first onStart fires, so a script can spawn from onStart', async () => {
    vi.spyOn(globalThis, 'requestAnimationFrame').mockReturnValue(1 as unknown as number);
    const runner = new SceneRunner(
      createSceneManagerStub(),
      createRendererStub(320, 160),
      new AudioService(),
      new AssetLoader(new ResourceManager('/'), new AudioService())
    );

    // `scene.instantiate` refuses to run on a scene that is not running yet, and onStart is the
    // documented place to spawn — so the flag must already be true in the pre-roll tick that
    // fires every component's onStart.
    class SpawnOnStartScript extends Script {
      runningAtStart: boolean | null = null;

      override onStart(): void {
        this.runningAtStart = runner.running;
      }
    }

    const rootNode = new NodeBase({ id: 'runtime-root', name: 'Runtime Root' });
    const script = new SpawnOnStartScript('spawn-on-start', 'SpawnOnStartScript');
    rootNode.addComponent(script);

    await (runner as unknown as { runGraph: (graph: SceneGraph) => Promise<void> }).runGraph({
      version: '1.0.0',
      metadata: {},
      rootNodes: [rootNode],
      nodeMap: new Map([[rootNode.nodeId, rootNode]]),
    });

    expect(script.runningAtStart).toBe(true);
    runner.stop();
  });

  it('tells a script its screen from the first onStart: CSS pixels, and the units of a pointer', async () => {
    vi.spyOn(globalThis, 'requestAnimationFrame').mockReturnValue(1 as unknown as number);
    const renderer = createRendererStub(320, 160);
    const canvas = renderer.domElement;
    canvas.width = 640; // two pixels a point, as on a phone
    canvas.height = 320;
    vi.spyOn(canvas, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 320, 160));
    const runner = new SceneRunner(
      createSceneManagerStub(),
      renderer,
      new AudioService(),
      new AssetLoader(new ResourceManager('/'), new AudioService())
    );
    const seen: unknown[] = [];
    class ScreenScript extends Script {
      override onStart(): void {
        seen.push(this.scene?.getViewportSize(), this.input?.width, this.input?.unitsPerCssPx);
      }
    }
    const rootNode = new NodeBase({ id: 'runtime-root', name: 'Runtime Root' });
    rootNode.addComponent(new ScreenScript('screen', 'ScreenScript'));

    await (runner as unknown as { runGraph: (graph: SceneGraph) => Promise<void> }).runGraph({
      version: '1.0.0',
      metadata: {},
      rootNodes: [rootNode],
      nodeMap: new Map([[rootNode.nodeId, rootNode]]),
    });

    expect(seen).toEqual([{ width: 320, height: 160 }, 640, 2]);
    runner.stop();
  });

  it('tells a viewport listener how much of the design it has after setDesignFit', async () => {
    vi.spyOn(globalThis, 'requestAnimationFrame').mockReturnValue(1 as unknown as number);
    const runner = new SceneRunner(
      createSceneManagerStub(),
      createRendererStub(375, 667),
      new AudioService(),
      new AssetLoader(new ResourceManager('/'), new AudioService()),
      { width: 1920, height: 1080 }
    );
    const widths: number[] = [];
    class Hud extends Script {
      override onStart(): void {
        const scene = this.scene!;
        scene.setDesignFit({ orientation: 'adaptive' });
        scene.onViewportChanged(() => widths.push(Math.round(scene.getLogicalCameraSize().width)));
      }
    }
    const hud = new Hud('hud', 'Hud');
    const rootNode = new NodeBase({ id: 'runtime-root', name: 'Runtime Root' });
    rootNode.addComponent(hud);
    const internals = runner as unknown as {
      runGraph: (graph: SceneGraph) => Promise<void>;
      render: () => void;
    };

    // The screen was known before `onStart`; the design's turn to it shows on the first frame.
    await internals.runGraph({
      version: '1.0.0',
      metadata: {},
      rootNodes: [rootNode],
      nodeMap: new Map([[rootNode.nodeId, rootNode]]),
    });
    expect(widths).toEqual([1920, 1080]);

    hud.scene!.setDesignFit({ minScale: 0.45 });
    internals.render();
    internals.render();
    expect(widths).toEqual([1920, 1080, 833]);
    runner.stop();
  });

  it('keeps the size it had while the page hides the canvas', async () => {
    vi.spyOn(globalThis, 'requestAnimationFrame').mockReturnValue(1 as unknown as number);
    let observed: ResizeObserverCallback = () => {};
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(callback: ResizeObserverCallback) {
          observed = callback;
        }
        observe(): void {}
        disconnect(): void {}
      }
    );
    const renderer = createRendererStub(320, 160);
    const canvas = renderer.domElement;
    const runner = new SceneRunner(
      createSceneManagerStub(),
      renderer,
      new AudioService(),
      new AssetLoader(new ResourceManager('/'), new AudioService()),
      { width: 1920, height: 1080 }
    );
    const seen: unknown[] = [];
    class Screen extends Script {
      private off: () => void = () => {};
      override onStart(): void {
        const scene = this.scene!;
        this.off = scene.onViewportChanged(({ width, height }) =>
          seen.push([width, height, Math.round(scene.getLogicalCameraSize().width)])
        );
      }
      override onDetach(): void {
        this.off();
      }
    }
    const internals = runner as unknown as {
      runGraph: (graph: SceneGraph) => Promise<void>;
      render: () => void;
    };
    const start = (id: string): Promise<void> => {
      const root = new NodeBase({ id, name: id });
      root.addComponent(new Screen(`${id}-screen`, 'Screen'));
      const nodeMap = new Map([[id, root]]);
      return internals.runGraph({ version: '1.0.0', metadata: {}, rootNodes: [root], nodeMap });
    };
    await start('menu');
    expect(seen.splice(0)).toEqual([[320, 160, 2160]]);

    // The renderer gives the drawing buffer the size of the box: none, while `display: none` is on.
    const box = (width: number, height: number, reported = true): void => {
      Object.defineProperty(canvas, 'clientWidth', { value: width, configurable: true });
      Object.defineProperty(canvas, 'clientHeight', { value: height, configurable: true });
      canvas.width = width;
      canvas.height = height;
      const entry = { contentRect: new DOMRect(0, 0, width, height) } as ResizeObserverEntry;
      if (reported) observed([entry], undefined as unknown as ResizeObserver);
      internals.render();
    };
    box(480, 160, false); // an observer that has not reported, or never does (a test's DOM)
    box(320, 160);
    box(0, 0);
    box(160, 160);
    expect(seen.splice(0)).toEqual([
      [480, 160, 3240],
      [320, 160, 2160],
      [160, 160, 1920],
    ]);

    // A scene that starts meanwhile is told the size there was, and lays itself out for it.
    box(0, 0);
    await start('level');
    box(160, 160);
    expect(seen.splice(0)).toEqual([[160, 160, 1920]]);

    // Reading the box forces a layout: a running scene waits for the observer, a new one asks.
    box(480, 160, false);
    expect(seen).toEqual([]);
    await start('end');
    expect(seen).toEqual([[480, 160, 3240]]);
    runner.stop();
    vi.unstubAllGlobals();
  });

  it("repaints the captions for a font that landed after they drew: the project's (core-tests/game8), the page's own", async () => {
    vi.spyOn(globalThis, 'requestAnimationFrame').mockReturnValue(1 as unknown as number);
    const globals = globalThis as unknown as { FontFace?: unknown };
    const savedFontFace = globals.FontFace;
    globals.FontFace = class {
      load(): Promise<this> {
        return Promise.resolve(this);
      }
    };
    const fonts = Object.assign(new EventTarget(), { add: () => {} });
    Object.defineProperty(document, 'fonts', { configurable: true, value: fonts });
    const resources = new ResourceManager('/');
    vi.spyOn(resources, 'readBlob').mockResolvedValue(new Blob([new Uint8Array([1])]));
    const runner = new SceneRunner(
      createSceneManagerStub(),
      createRendererStub(320, 160),
      new AudioService(),
      new AssetLoader(resources, new AudioService())
    );
    runner.setProjectFonts([
      { family: 'Nunito', path: 'fonts/nunito-900-latin.woff2', weight: 900 },
    ]);
    // Parsed — and drawn in the fallback face — before the run registers the font. Any node with
    // `repaintLabel` is a captioned control to the runner (UIControl2D has it).
    const label = Object.assign(new NodeBase({ id: 'score', name: 'Score' }), {
      repaintLabel: vi.fn(),
    });
    const root = new NodeBase({ id: 'root', name: 'Root' });
    root.add(label);
    const repaint = label.repaintLabel;
    try {
      await (runner as unknown as { runGraph: (graph: SceneGraph) => Promise<void> }).runGraph({
        version: '1.0.0',
        metadata: {},
        rootNodes: [root],
        nodeMap: new Map<string, NodeBase>([
          [root.nodeId, root],
          [label.nodeId, label],
        ]),
      });
      expect(repaint).toHaveBeenCalledTimes(1);
      fonts.dispatchEvent(new Event('loadingdone')); // an `@font-face` of the page's CSS
      expect(repaint).toHaveBeenCalledTimes(2);
      runner.stop();
      fonts.dispatchEvent(new Event('loadingdone'));
      expect(repaint).toHaveBeenCalledTimes(2);
    } finally {
      globals.FontFace = savedFontFace;
      Reflect.deleteProperty(document, 'fonts');
      resetProjectFontRegistry();
    }
  });

  it('run overrides: seed and config reach onStart; a wrong address is an error (core-tests/game10)', async () => {
    vi.spyOn(globalThis, 'requestAnimationFrame').mockReturnValue(1 as unknown as number);
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    class Rules extends Script {
      seen: { moves: unknown; draws: number[] } | null = null;
      constructor(id: string, type: string) {
        super(id, type);
        this.config = { moves: 20, target: 3500 };
      }
      static getPropertySchema() {
        return {
          nodeType: 'Rules',
          properties: [
            {
              name: 'moves',
              type: 'number' as const,
              getValue: (c: unknown) => (c as Rules).config.moves,
              setValue: (c: unknown, v: unknown) => {
                (c as Rules).config.moves = Number(v);
              },
            },
          ],
          groups: {},
        };
      }
      override onStart(): void {
        const random = this.scene!.random;
        this.seen = { moves: this.config.moves, draws: [random.next(), random.next()] };
      }
    }
    const run = async (overrides: Parameters<SceneRunner['setRunOverrides']>[0]) => {
      const runner = new SceneRunner(
        createSceneManagerStub(),
        createRendererStub(320, 160),
        new AudioService(),
        new AssetLoader(new ResourceManager('/'), new AudioService())
      );
      runner.setRunOverrides(overrides);
      const root = new NodeBase({ id: 'game', name: 'Game' });
      const rules = new Rules('rules', 'user:Rules');
      root.addComponent(rules);
      await (runner as unknown as { runGraph: (graph: SceneGraph) => Promise<void> }).runGraph({
        version: '1.0.0',
        metadata: {},
        rootNodes: [root],
        nodeMap: new Map([[root.nodeId, root]]),
      });
      runner.stop();
      return rules;
    };

    const a = await run({ seed: 7, config: { game: { rules: { moves: 3 } } } });
    const b = await run({ seed: 7 });
    expect(a.seen?.moves).toBe(3);
    expect(a.config.target).toBe(3500); // untouched keys keep the authored value
    expect(b.seen?.moves).toBe(20);
    expect(a.seen?.draws).toEqual(b.seen?.draws); // same seed, same draws
    expect(errors).not.toHaveBeenCalled();

    await run({ config: { nope: {}, game: { other: {}, rules: { mvoes: 1 } } } });
    const said = errors.mock.calls.map(call => String(call[0])).join('\n');
    expect(said).toContain('no node "nope"');
    expect(said).toContain('no component "other"');
    expect(said).toContain('no config key "mvoes"');
  });

  it('reads + parses the target and hands it to runGraph WITHOUT registering it in the SceneManager', async () => {
    const audioService = new AudioService();
    const resourceManager = new InMemoryResourceManager({
      'scenes/b.pix3scene': SCENE_B_YAML,
    });
    const { sceneManager, assetLoader } = createRealSceneManager(resourceManager, audioService);
    const runner = new SceneRunner(
      sceneManager,
      createRendererStub(320, 160),
      audioService,
      assetLoader
    );
    // Isolate the read/parse contract from the heavy run path.
    const runGraphSpy = vi
      .spyOn(runner as unknown as { runGraph: (g: SceneGraph) => void }, 'runGraph')
      .mockImplementation(() => undefined);

    await runner.loadAndStartScene('res://scenes/b.pix3scene');

    expect(runGraphSpy).toHaveBeenCalledTimes(1);
    const passedGraph = runGraphSpy.mock.calls[0]?.[0] as SceneGraph;
    expect(passedGraph.rootNodes[0]?.name).toBe('SceneB Root');
    // The transient target must never pollute the shared SceneManager.
    expect(sceneManager.getSceneGraph('scenes/b.pix3scene')).toBeNull();
    expect(sceneManager.getActiveSceneGraph()).toBeNull();
  });

  it('accepts the target path with and without the res:// prefix', async () => {
    const audioService = new AudioService();
    const resourceManager = new InMemoryResourceManager({
      'scenes/b.pix3scene': SCENE_B_YAML,
    });
    const { sceneManager, assetLoader } = createRealSceneManager(resourceManager, audioService);
    const runner = new SceneRunner(
      sceneManager,
      createRendererStub(320, 160),
      audioService,
      assetLoader
    );
    vi.spyOn(
      runner as unknown as { runGraph: (g: SceneGraph) => void },
      'runGraph'
    ).mockImplementation(() => undefined);
    const readText = vi.spyOn(resourceManager, 'readText');

    await runner.loadAndStartScene('scenes/b.pix3scene');
    await runner.loadAndStartScene('res://scenes/b.pix3scene');

    expect(readText).toHaveBeenNthCalledWith(1, 'res://scenes/b.pix3scene');
    expect(readText).toHaveBeenNthCalledWith(2, 'res://scenes/b.pix3scene');
  });

  it('rejects and never touches runGraph when the target file is missing', async () => {
    const audioService = new AudioService();
    const resourceManager = new InMemoryResourceManager({});
    const { sceneManager, assetLoader } = createRealSceneManager(resourceManager, audioService);
    const runner = new SceneRunner(
      sceneManager,
      createRendererStub(320, 160),
      audioService,
      assetLoader
    );
    const runGraphSpy = vi
      .spyOn(runner as unknown as { runGraph: (g: SceneGraph) => void }, 'runGraph')
      .mockImplementation(() => undefined);

    await expect(runner.loadAndStartScene('scenes/missing.pix3scene')).rejects.toThrow();
    expect(runGraphSpy).not.toHaveBeenCalled();
  });

  it('rejects and never touches runGraph when the target YAML is invalid', async () => {
    const audioService = new AudioService();
    const resourceManager = new InMemoryResourceManager({
      'scenes/bad.pix3scene': 'root:\n  - : : not valid yaml : :\n',
    });
    const { sceneManager, assetLoader } = createRealSceneManager(resourceManager, audioService);
    const runner = new SceneRunner(
      sceneManager,
      createRendererStub(320, 160),
      audioService,
      assetLoader
    );
    const runGraphSpy = vi
      .spyOn(runner as unknown as { runGraph: (g: SceneGraph) => void }, 'runGraph')
      .mockImplementation(() => undefined);

    await expect(runner.loadAndStartScene('scenes/bad.pix3scene')).rejects.toThrow();
    expect(runGraphSpy).not.toHaveBeenCalled();
  });
});

describe('SceneRunner live-node name lookup', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** Root ▸ [Cell(b), Group ▸ Cell(d), Cell(e)] — three nodes sharing one name at three depths. */
  const startDuplicateNameGraph = async (): Promise<SceneRunner> => {
    vi.spyOn(globalThis, 'requestAnimationFrame').mockReturnValue(1 as unknown as number);
    const runner = new SceneRunner(
      createSceneManagerStub(),
      createRendererStub(320, 160),
      new AudioService(),
      new AssetLoader(new ResourceManager('/'), new AudioService())
    );
    const root = new NodeBase({ id: 'root', name: 'Root' });
    const cellB = new NodeBase({ id: 'b', name: 'Cell' });
    const group = new NodeBase({ id: 'group', name: 'Group' });
    const cellD = new NodeBase({ id: 'd', name: 'Cell' });
    const cellE = new NodeBase({ id: 'e', name: 'Cell' });
    group.add(cellD);
    root.add(cellB, group, cellE);
    const nodes = [root, cellB, group, cellD, cellE];

    await (runner as unknown as { runGraph: (graph: SceneGraph) => Promise<void> }).runGraph({
      version: '1.0.0',
      metadata: {},
      rootNodes: [root],
      nodeMap: new Map(nodes.map(n => [n.nodeId, n])),
    });
    return runner;
  };

  it('returns the FIRST duplicate in forward DFS order, not the last', async () => {
    const runner = await startDuplicateNameGraph();
    // The stack-based walk used to pop children in reverse, so this resolved to the last "Cell" —
    // an abandoned scratch node appended to a parent stole taps aimed at the real one.
    expect(runner.findLiveNodeByName('Cell')?.nodeId).toBe('b');
    runner.stop();
  });

  it('lists every duplicate in tree order so callers can report the ambiguity', async () => {
    const runner = await startDuplicateNameGraph();
    expect(runner.findLiveNodesByName('cell').map(n => n.nodeId)).toEqual(['b', 'd', 'e']);
    expect(runner.findLiveNodesByName('Cell', 2).map(n => n.nodeId)).toEqual(['b', 'd']);
    expect(runner.findLiveNodesByName('Nope')).toEqual([]);
    runner.stop();
  });
});

/**
 * A stop that lands while a start is still building its graph must stay stopped.
 *
 * Both entry points await a clone before `runGraph` can install it, and `runGraph` unconditionally
 * puts the runner back on the rAF loop — so a stop inside that window used to be undone by the very
 * start it interrupted. In the editor that is what a Studio <-> Vibe swap did: the superseded launch
 * resurrected itself and kept ticking (scripts, physics and audio) behind the visible game.
 */
describe('SceneRunner start/stop race', () => {
  function createRunner(parseScene: () => Promise<SceneGraph>): SceneRunner {
    const sceneManager = {
      getSceneGraph: () => createGraph(new Camera3D({ id: 'src-cam', name: 'Camera' })),
      serializeScene: () => 'version: 1.0.0',
      parseScene,
    } as unknown as SceneManager;

    return new SceneRunner(
      sceneManager,
      createRendererStub(300, 150),
      new AudioService(),
      new AssetLoader(new ResourceManager('/'), new AudioService()),
      { width: 1920, height: 1080 }
    );
  }

  it('abandons a scene whose clone finished after the runner was stopped', async () => {
    let resolveClone!: (graph: SceneGraph) => void;
    const runner = createRunner(() => new Promise<SceneGraph>(resolve => (resolveClone = resolve)));

    const started = runner.startScene('scene-a');
    runner.stop();

    const cloneRoot = new Camera3D({ id: 'clone-cam', name: 'Camera' });
    const disposeSpy = vi.spyOn(cloneRoot, 'dispose');
    resolveClone(createGraph(cloneRoot));
    await started;

    expect(runner.running).toBe(false);
    expect(disposeSpy).toHaveBeenCalledTimes(1);
  });

  it('still starts normally when nothing interrupts the clone', async () => {
    const cloneRoot = new Camera3D({ id: 'clone-cam', name: 'Camera' });
    const runner = createRunner(async () => createGraph(cloneRoot));

    await runner.startScene('scene-a');

    expect(runner.running).toBe(true);
    runner.stop();
  });
});

describe('SceneRunner physics debug draw', () => {
  afterEach(() => {
    setPhysicsDebugEnabled(false);
  });

  it('draws the 2D solver colliders over the 2D band only while the switch is on', () => {
    const renderer = createRendererStub(320, 160);
    const runner = new SceneRunner(
      createSceneManagerStub(),
      renderer,
      new AudioService(),
      new AssetLoader(new ResourceManager('/'), new AudioService())
    );
    const internals = runner as unknown as {
      renderScene2D(): void;
      sceneService: { buildPhysics2DDebugBuffers(): unknown };
    };
    // One collider edge, as the solver hands it over.
    vi.spyOn(internals.sceneService, 'buildPhysics2DDebugBuffers').mockReturnValue({
      vertices: new Float32Array([0, 0, 0, 10, 0, 0]),
      colors: new Float32Array([1, 1, 1, 1, 1, 1, 1, 1]),
    });
    const render = vi.mocked(renderer.render);

    internals.renderScene2D();
    expect(render).toHaveBeenCalledTimes(1);

    setPhysicsDebugEnabled(true);
    render.mockClear();
    internals.renderScene2D();
    // The 2D band, then the wireframe with the same orthographic camera.
    expect(render).toHaveBeenCalledTimes(2);
    expect(render.mock.calls[1]?.[1]).toBe(render.mock.calls[0]?.[1]);
  });
});
