import { describe, expect, it, vi } from 'vitest';
import {
  ACESFilmicToneMapping,
  Fog,
  NoToneMapping,
  Scene,
  type Camera,
  type ToneMapping,
} from 'three';
import { AssetLoader } from './AssetLoader';
import { AudioService } from './AudioService';
import { flatPass } from './flat-pass';
import { PostProcessingPipeline, setPostprocessingModuleLoader } from './PostProcessingPipeline';
import { ResourceManager } from './ResourceManager';
import { RuntimeRenderer } from './RuntimeRenderer';
import type { SceneManager } from './SceneManager';
import { SceneRunner } from './SceneRunner';
import { CanvasLayer2D } from '../nodes/2D/CanvasLayer2D';
import { Camera3D } from '../nodes/3D/Camera3D';
import { PostProcess } from '../nodes/PostProcess';

const look = (gl: { toneMapping?: ToneMapping }, scene: Scene): unknown => ({
  fog: scene.fog,
  tone: gl.toneMapping,
});
const FLAT = { fog: null, tone: NoToneMapping };

describe('flatPass', () => {
  it('draws without fog and tone mapping and puts both back, also after a throw', () => {
    const scene = new Scene();
    const fog = (scene.fog = new Fog('#fff'));
    const gl = { toneMapping: ACESFilmicToneMapping as ToneMapping };
    expect(flatPass(gl, scene, () => look(gl, scene))).toEqual(FLAT);
    expect(look(gl, scene)).toEqual({ fog, tone: ACESFilmicToneMapping });
    expect(() =>
      flatPass(gl, scene, () => {
        throw new Error('lost');
      })
    ).toThrow('lost');
    expect(scene.fog).toBe(fog);
    expect(gl.toneMapping).toBe(ACESFilmicToneMapping);
  });

  it('writes nothing when there is nothing to take away', () => {
    const scene = Object.freeze(new Scene());
    const gl = Object.freeze({ toneMapping: NoToneMapping as ToneMapping });
    const nullRenderer = Object.freeze({}); // headless and smoke: no tone mapping to speak of
    const draw = vi.fn();
    flatPass(gl, scene, draw);
    flatPass(nullRenderer, scene, draw);
    expect(draw).toHaveBeenCalledTimes(2);
  });

  it('takes the fog away on a renderer that has no tone mapping to write', () => {
    const scene = new Scene();
    const fog = (scene.fog = new Fog('#fff'));
    expect(flatPass(Object.freeze({}), scene, () => scene.fog)).toBeNull();
    expect(scene.fog).toBe(fog);
  });

  it('reaches the WebGL renderer through RuntimeRenderer', () => {
    const gl = { toneMapping: ACESFilmicToneMapping as ToneMapping };
    const renderer = Object.create(RuntimeRenderer.prototype, {
      renderer: { value: gl },
    }) as RuntimeRenderer;
    expect(flatPass(renderer, new Scene(), () => gl.toneMapping)).toBe(NoToneMapping);
    expect(gl.toneMapping).toBe(ACESFilmicToneMapping);
  });
});

describe('the passes of a frame', () => {
  it.each(['perspective', 'orthographic'] as const)(
    'keep fog and tone mapping on a %s Camera3D and off the 2D layer and the HUD overlay',
    projection => {
      const drawn: { camera: Camera; state: unknown }[] = [];
      const renderer = {
        domElement: document.createElement('canvas'),
        toneMapping: ACESFilmicToneMapping as ToneMapping,
        beginStatsFrame: () => {},
        setAutoClear: () => {},
        clear: () => {},
        clearDepth: () => {},
        getStatsSnapshot: () => ({}),
        render: (scene: Scene, camera: Camera) =>
          drawn.push({ camera, state: look(renderer, scene) }),
      };
      const runner = new SceneRunner(
        {} as SceneManager,
        renderer as unknown as RuntimeRenderer,
        new AudioService(),
        new AssetLoader(new ResourceManager('/'), new AudioService())
      );
      const camera = new Camera3D({ id: 'camera', projection });
      const hud = new CanvasLayer2D({ id: 'hud' });
      const inner = runner as unknown as {
        runtimeGraph: unknown;
        scene: Scene;
        overlay2DActive: boolean;
        orthographicCamera: Camera;
        overlayCamera: Camera;
        drawPasses(): void;
        resolveActiveCamera(): void;
      };
      inner.runtimeGraph = { rootNodes: [camera, hud] };
      inner.overlay2DActive = true;
      const fog = (inner.scene.fog = new Fog('#fff'));
      inner.resolveActiveCamera();
      inner.drawPasses();
      expect(drawn).toEqual([
        { camera: camera.camera, state: { fog, tone: ACESFilmicToneMapping } },
        { camera: inner.orthographicCamera, state: FLAT },
        { camera: inner.overlayCamera, state: FLAT },
      ]);
    }
  );

  it('keep fog off the 2D pass of the composer', async () => {
    const drawn: { camera: Camera; state: unknown }[] = [];
    const gl = {
      toneMapping: ACESFilmicToneMapping as ToneMapping,
      getSize: () => ({ width: 1, height: 1 }),
      setScissorTest: () => {},
      setViewport: () => {},
    };
    class RenderPass {
      clearPass = { enabled: true };
      ignoreBackground = false;
      constructor(
        private readonly scene: Scene,
        private readonly camera: Camera
      ) {}
      render(): void {
        drawn.push({ camera: this.camera, state: look(gl, this.scene) });
      }
    }
    class EffectComposer {
      private passes: { render?(): void }[] = [];
      setSize(): void {}
      removeAllPasses(): void {
        this.passes = [];
      }
      addPass(pass: { render?(): void }): void {
        this.passes.push(pass);
      }
      render(): void {
        for (const pass of this.passes) pass.render?.();
      }
    }
    const fake = {
      RenderPass,
      EffectComposer,
      ClearPass: class {},
      EffectPass: class {},
      ToneMappingEffect: class {},
      ToneMappingMode: {},
    };
    setPostprocessingModuleLoader(() => Promise.resolve(fake as never));
    const pipeline = new PostProcessingPipeline(gl as never);
    pipeline.ensureLoading();
    await vi.waitFor(() => expect(pipeline.isReady()).toBe(true));
    const scene = new Scene();
    const fog = (scene.fog = new Fog('#fff'));
    const [camera3D, camera2D] = [{}, {}] as Camera[];
    const config = new PostProcess({ id: 'post', affect2D: true, bloomEnabled: false }).getConfig();
    pipeline.render(scene, camera3D, camera2D, config);
    expect(drawn).toEqual([
      { camera: camera3D, state: { fog, tone: ACESFilmicToneMapping } },
      { camera: camera2D, state: FLAT },
    ]);
  });
});
