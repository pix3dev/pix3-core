import {
  AssetLoader,
  AudioService,
  registerBuiltInScripts,
  registerProjectScriptExports,
  ResourceManager,
  RuntimeRenderer,
  SceneLoader,
  SceneManager,
  SceneRunner,
  ScriptRegistry,
  type Node2DSafeInsets,
} from '@pix3/runtime';
import {
  devPageLink,
  devPageRev,
  devRunOverrides,
  devSceneOverride,
  installDevTools,
  installRunTape,
} from 'virtual:pix3/dev';
import { embeddedAssets } from 'virtual:pix3/embedded-assets';
import { installNetworkService } from 'virtual:pix3/network';
import { modules as projectScriptModules } from 'virtual:pix3/project-scripts';
import {
  activeScenePath,
  resourceBase,
  runtimeAutoloads,
  runtimeBackButton,
  runtimeFonts,
  runtimeLocalization,
  runtimeQuality,
  runtimeStorageNamespace,
  runtimeViewportBaseSize,
  scenePaths,
} from 'virtual:pix3/scene-manifest';
// Registers the optional Spine runtime (lazily in dev, statically in a build that uses it).
// Must run before the first scene load.
import 'virtual:pix3/spine';
// Same arrangement for `postprocessing`: registered statically when a single-file build places
// a PostProcess node, the runtime's own code-split import otherwise.
import 'virtual:pix3/postprocessing';

import type { Pix3PlayerDebug } from './debug/index';
import { newLoadId } from './load-id';

/**
 * `@pix3/vite-plugin/player` (plan §B.5): the game's entry. A project's `src/main.ts` is
 * `import { startGame } from '@pix3/vite-plugin/player'; startGame('#app');` — in dev the scenes
 * and assets are fetched from the dev server, in a build they are embedded (html) or sit beside
 * `index.html` (zip). Port of the 1.x `runtime/src/main.ts` + `register-project-scripts.ts`.
 *
 * `window.__PIX3_PLAYER__` is the gate's witness: `status`, `frames` (loop iterations), `errors`.
 * In dev (`virtual:pix3/dev`), `/?debug` adds the debug overlay (`player/debug/`) and
 * `__PIX3_PLAYER__.debug`, a plain page gets the "Pix3 editor" link
 * (`player/dev/`), and `?scene=<res path>` boots that scene.
 */

export interface Pix3PlayerState {
  status: 'booting' | 'running' | 'failed';
  /** Random, one per document: a reload is a new `loadId` (plan play-in-page D6). */
  readonly loadId: string;
  /**
   * The dev server's file revision (`seq`) when it served this page: the page read files at
   * least this new. Null in a build and on a dev server without the editor.
   */
  readonly rev: number | null;
  /** Frames the runner's loop has run. */
  frames: number;
  errors: string[];
  /** The scene the player booted into. */
  scene: string | null;
  runner: SceneRunner | null;
  /** The runner's renderer (draw-call counters for `pix3 play --profile`). */
  renderer: RuntimeRenderer | null;
  /** Debug mode only (`/?debug` in dev): the overlay's numbers, live scene and controls. */
  debug?: Pix3PlayerDebug;
  /**
   * The page's test tools (`pix3_game_run` and friends, plan play-in-page S3), once loaded: by
   * `?debug` or {@link loadTools} on the dev server, injected by `pix3 play` on a build.
   */
  tools?: { call(name: string, params?: unknown): Promise<unknown> };
  /** Dev only: load {@link tools} (the test host from `@pix3/editor-core` and the bot policies). */
  loadTools?: () => Promise<boolean>;
}

declare global {
  interface Window {
    __PIX3_PLAYER__?: Pix3PlayerState;
    /** For a native shell: the safe area in CSS px, overriding the `env()` probe. */
    __pix3SetInsets?: (top?: number, right?: number, bottom?: number, left?: number) => void;
    /** For a native shell: a back press; false = nobody handled it, the shell decides. */
    __pix3Back?: () => boolean;
  }
}

export interface StartGameOptions {
  /** `res://`-relative scene to boot instead of the manifest's entry scene. */
  readonly scene?: string;
}

const describe = (error: unknown): string =>
  error instanceof Error ? `${error.name}: ${error.message}` : String(error);

const installState = (): Pix3PlayerState => {
  const existing = window.__PIX3_PLAYER__;
  if (existing) return existing;
  const state: Pix3PlayerState = {
    status: 'booting',
    // The editor link the page opened while loading (dev, a page the editor opened) named it.
    loadId: devPageLink()?.loadId ?? newLoadId(),
    rev: devPageRev(),
    frames: 0,
    errors: [],
    scene: null,
    runner: null,
    renderer: null,
  };
  window.__PIX3_PLAYER__ = state;
  window.addEventListener('error', event => {
    state.errors.push(event.message || describe(event.error));
  });
  window.addEventListener('unhandledrejection', event => {
    state.errors.push(`unhandledrejection: ${describe(event.reason)}`);
  });
  return state;
};

/**
 * Dev only: the `?scene=` the editor's Play asks for, when it is one
 * of the project's scenes (a prefab or a typo falls back to the entry scene, with a warning).
 */
const requestedScene = (): string | null => {
  const scene = devSceneOverride();
  if (!scene) return null;
  if (scenePaths.includes(scene)) return scene;
  console.warn(
    `[pix3] ?scene=${scene} is not one of the project's scenes; starting the entry scene.`
  );
  return null;
};

/**
 * Feed the runner the screen's safe area: `env(safe-area-inset-*)` through a hidden probe, now and
 * on every resize, rotation and visual-viewport change — or what a native shell reports through
 * `window.__pix3SetInsets(top, right, bottom, left)` (CSS px; WKWebView under Capacitor reads `env()`
 * as 0), which wins until the next call; a call without numbers goes back to the probe.
 */
const trackSafeArea = (runner: SceneRunner): void => {
  const probe = document.createElement('div');
  probe.setAttribute('aria-hidden', 'true');
  probe.style.cssText =
    'position:fixed;left:0;top:0;width:0;height:0;visibility:hidden;pointer-events:none;' +
    'padding:env(safe-area-inset-top,0px) env(safe-area-inset-right,0px) ' +
    'env(safe-area-inset-bottom,0px) env(safe-area-inset-left,0px)';
  document.body.append(probe);
  let shellInsets: Node2DSafeInsets | null = null;
  const read = (): void => {
    if (shellInsets) {
      runner.setSafeAreaInsets(shellInsets);
      return;
    }
    const style = getComputedStyle(probe);
    runner.setSafeAreaInsets({
      top: Number.parseFloat(style.paddingTop) || 0,
      right: Number.parseFloat(style.paddingRight) || 0,
      bottom: Number.parseFloat(style.paddingBottom) || 0,
      left: Number.parseFloat(style.paddingLeft) || 0,
    });
  };
  const inset = (value: unknown): number =>
    typeof value === 'number' && Number.isFinite(value) ? Math.max(0, value) : 0;
  window.__pix3SetInsets = (...values: unknown[]): void => {
    const [top, right, bottom, left] = [0, 1, 2, 3].map(index => inset(values[index]));
    shellInsets = values.some(value => typeof value === 'number')
      ? { top, right, bottom, left }
      : null;
    read();
  };
  read();
  window.addEventListener('resize', read);
  window.addEventListener('orientationchange', read);
  window.visualViewport?.addEventListener('resize', read);
};

/**
 * The native shell's back button (`window.__pix3Back()` → handled) and, where the project lets it,
 * a history entry that routes the browser's / Android's back to `scene.app.pushBack` handlers.
 */
const installBackButton = (runner: SceneRunner): void => {
  window.__pix3Back = () => runner.handleBack();
  const topLevel = window.self === window.top;
  runner.setHistoryBackGuard(
    runtimeBackButton === true || (runtimeBackButton === 'top-level' && topLevel)
  );
};

/** Boot the game into `target` (a selector or an element; `#app` by default). */
export async function startGame(
  target: string | HTMLElement = '#app',
  options: StartGameOptions = {}
): Promise<SceneRunner> {
  const state = installState();
  try {
    // A Play window opened before the editor's flush waits for its word (dev only).
    await devPageLink()?.gate;
    const app = typeof target === 'string' ? document.querySelector<HTMLElement>(target) : target;
    if (!app) throw new Error(`Missing ${typeof target === 'string' ? target : 'mount'} container`);

    const resourceManager = new ResourceManager(resourceBase, embeddedAssets);
    const audioService = new AudioService();
    const scriptRegistry = new ScriptRegistry();
    registerBuiltInScripts(scriptRegistry);
    for (const [file, exports] of Object.entries(projectScriptModules)) {
      registerProjectScriptExports(scriptRegistry, exports, file.replace(/^\/+/, ''));
    }

    const assetLoader = new AssetLoader(resourceManager, audioService);
    const sceneLoader = new SceneLoader(assetLoader, scriptRegistry, resourceManager);
    // No SceneSaver: a player never writes scenes back out, and one would pin every node class
    // and `yaml.stringify` into the bundle (CLAUDE.md «Playable export size»).
    const sceneManager = new SceneManager(sceneLoader);

    const scenePath = options.scene || requestedScene() || activeScenePath || scenePaths[0];
    if (!scenePath) throw new Error('No scenes found in this project.');
    state.scene = scenePath;

    const renderer = new RuntimeRenderer({
      antialias: runtimeQuality.antialias,
      shadows: runtimeQuality.shadows,
      pixelRatio: Math.min(window.devicePixelRatio || 1, runtimeQuality.maxPixelRatio),
    });
    renderer.attach(app);

    const runner = new SceneRunner(
      sceneManager,
      renderer,
      audioService,
      assetLoader,
      runtimeViewportBaseSize
    );
    state.runner = runner;
    state.renderer = renderer;
    // Project autoloads: built once when the first scene starts, kept across `changeScene` —
    // the same runtime code the editor's play mode runs.
    runner.setAutoloads(runtimeAutoloads, scriptRegistry);
    // The loop runs on rAF; counting its iterations here is what `__PIX3_PLAYER__.frames` reports.
    runner.setFrameScheduler({
      request: callback =>
        requestAnimationFrame(time => {
          state.frames++;
          callback(time);
        }),
      cancel: handle => cancelAnimationFrame(handle),
    });
    // Multiplayer (D5): owned by the runner, inert until a script connects; the generated module
    // is a no-op when nothing in the project mentions the network.
    installNetworkService(runner);
    // Debug mode (`/?debug`, dev only): the overlay subscribes before the scene loads, so a
    // failed boot still shows its errors there.
    installDevTools({
      runner,
      renderer,
      audio: audioService,
      assets: assetLoader,
      state,
      viewportBaseSize: runtimeViewportBaseSize,
    });
    runner.setBatching2DEnabled(true);
    // A test run's seed and component config (`?run=`, dev only; always null in a build).
    const run = devRunOverrides();
    runner.setRunOverrides(run);
    // The screen's safe area (notch, home indicator): nodes with `layout.safeArea` lay out inside
    // it. Measured from `env(safe-area-inset-*)` (the page has `viewport-fit=cover`), again on
    // every resize — a phone turned sideways moves the notch.
    trackSafeArea(runner);
    installBackButton(runner);
    // The save (`scene.storage`), read before the first `onStart`. The editor's Play keeps its own,
    // so playing from the editor never touches the player's save on this origin.
    if (runtimeStorageNamespace !== null) {
      const editorPlay = devPageLink() !== null;
      runner.setStorage({
        namespace: editorPlay ? `${runtimeStorageNamespace}:editor` : runtimeStorageNamespace,
      });
    }
    runner.setProjectFonts(runtimeFonts.length > 0 ? runtimeFonts : null);
    if (runtimeLocalization) {
      runner.setLocalizationConfig({
        defaultLocale: runtimeLocalization.defaultLocale,
        fallbackLocale: runtimeLocalization.fallbackLocale,
        locales: runtimeLocalization.locales,
      });
    }
    // No pre-packed atlas: nothing in 2.x writes `assets/.atlas/atlas-manifest.json` (the editor
    // packs into IndexedDB for its own play mode), so the player does not probe for one
    // (.plans/done/player-build.md P26).
    // A recording from the first tick, or a replay's settings and time (`pix3 play --record/--replay`).
    await installRunTape(runner, run);
    // `loadAndStartScene` reads, parses and runs the graph directly; `startScene` would clone it
    // through the serializer, which a player does not need (and must not bundle).
    await runner.loadAndStartScene(scenePath);
    state.status = 'running';
    return runner;
  } catch (error) {
    state.status = 'failed';
    state.errors.push(describe(error));
    console.error('[pix3] Failed to start the game:', error);
    throw error;
  }
}
