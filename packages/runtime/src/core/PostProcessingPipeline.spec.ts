import * as postprocessing from 'postprocessing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ACESFilmicToneMapping,
  AgXToneMapping,
  CineonToneMapping,
  CustomToneMapping,
  LinearToneMapping,
  NeutralToneMapping,
  NoToneMapping,
  OrthographicCamera,
  PerspectiveCamera,
  ReinhardToneMapping,
  Scene,
  type ToneMapping,
} from 'three';
import { PostProcess, type PostProcessProps } from '../nodes/PostProcess';
import { realRenderer } from '../testing/real-renderer';
import { PostProcessingPipeline, setPostprocessingModuleLoader } from './PostProcessingPipeline';

const { ToneMappingMode } = postprocessing;
const TONE = 'ToneMappingEffect';
const ALL: Partial<PostProcessProps> = {
  aoMode: 'realtime',
  vignetteEnabled: true,
  chromaticAberrationEnabled: true,
};

/** The pipeline with the real library on three's real renderer; only the GL draws nothing. */
async function setup() {
  const gl = realRenderer();
  const pipeline = new PostProcessingPipeline(gl);
  pipeline.ensureLoading();
  await vi.waitFor(() => expect(pipeline.isReady()).toBe(true));
  const scene = new Scene();
  const camera3D = new PerspectiveCamera();
  const camera2D = new OrthographicCamera();
  const internals = pipeline as unknown as {
    composer: postprocessing.EffectComposer;
    structuralSignature: string;
  };
  return {
    gl,
    scene,
    internals,
    render: (props: Partial<PostProcessProps>, { world = true, draw2D = true } = {}) =>
      pipeline.render(
        scene,
        world ? camera3D : null,
        camera2D,
        new PostProcess({ id: 'post', aoMode: 'off', ...props }).getConfig(),
        { draw2D }
      ),
    /** `3D`, `2D`, the class of another pass or the effects of an `EffectPass`. */
    passes: () =>
      internals.composer.passes.map(pass => {
        const { effects, camera } = pass as unknown as {
          effects?: { name: string }[];
          camera: unknown;
        };
        if (effects) return effects.map(effect => effect.name).join('+');
        if (!(pass instanceof postprocessing.RenderPass)) return pass.name;
        return camera === camera3D ? '3D' : '2D';
      }),
    effect: <T>(name: string): T =>
      internals.composer.passes
        .flatMap(pass => (pass as unknown as { effects?: { name: string }[] }).effects ?? [])
        .find(effect => effect.name === name) as T,
  };
}

describe('the passes of the post-processing', () => {
  beforeEach(() => setPostprocessingModuleLoader(() => Promise.resolve(postprocessing)));

  it('are the ones before tone mapping and antialiasing when both are off', async () => {
    const { render, passes, internals } = await setup();
    render({});
    expect(passes()).toEqual(['3D', 'ClearPass', '2D', 'BloomEffect']);
    expect(internals.structuralSignature).toBe('3d|2d|bloom:0.9:0.025:0.85|vig-|ca-|ssao-|lut-');
    render({ ...ALL, affect2D: false });
    expect(passes()).toEqual([
      '3D',
      'NormalPass',
      'DepthDownsamplingPass',
      'SSAOEffect',
      'ChromaticAberrationEffect+BloomEffect+VignetteEffect',
    ]);
  });

  it('map and smooth the 3D before the 2D is drawn, which the effects then cover', async () => {
    const { gl, render, passes } = await setup();
    gl.toneMapping = NeutralToneMapping;
    render({ antialias: 'fxaa' });
    expect(passes()).toEqual(['3D', TONE, 'FXAAEffect', 'ClearPass', '2D', 'BloomEffect']);
    render({ ...ALL, antialias: 'fxaa' });
    expect(passes()).toEqual([
      '3D',
      'NormalPass',
      'DepthDownsamplingPass',
      `SSAOEffect+${TONE}`,
      'FXAAEffect',
      'ClearPass',
      '2D',
      'ChromaticAberrationEffect+BloomEffect+VignetteEffect',
    ]);
  });

  it('map last and smooth after it when the 2D stays out', async () => {
    const { gl, render, passes } = await setup();
    gl.toneMapping = NeutralToneMapping;
    render({ ...ALL, affect2D: false, antialias: 'fxaa' });
    expect(passes()).toEqual([
      '3D',
      'NormalPass',
      'DepthDownsamplingPass',
      'SSAOEffect',
      // The library puts an effect that reads its neighbours first; the rest keep our order.
      `ChromaticAberrationEffect+BloomEffect+VignetteEffect+${TONE}`,
      'FXAAEffect',
    ]);
  });

  it('treat the 3D alike when the caller draws the 2D itself, as the editor does', async () => {
    const { gl, render, passes } = await setup();
    gl.toneMapping = NeutralToneMapping;
    render({ antialias: 'fxaa' });
    const play = passes();
    render({ antialias: 'fxaa' }, { draw2D: false });
    expect(passes()).toEqual(play.filter(pass => pass !== 'ClearPass' && pass !== '2D'));
    render({ antialias: 'fxaa', affect2D: false }, { draw2D: false });
    expect(passes()).toEqual(['3D', `BloomEffect+${TONE}`, 'FXAAEffect']);
  });

  it('leave a scene without a 3D camera alone', async () => {
    const { gl, render, passes } = await setup();
    gl.toneMapping = NeutralToneMapping;
    render({ antialias: 'fxaa' }, { world: false });
    expect(passes()).toEqual(['2D', 'BloomEffect']);
  });

  it.each<[ToneMapping, number]>([
    [LinearToneMapping, ToneMappingMode.LINEAR],
    [ReinhardToneMapping, ToneMappingMode.REINHARD],
    [CineonToneMapping, ToneMappingMode.CINEON],
    [ACESFilmicToneMapping, ToneMappingMode.ACES_FILMIC],
    [AgXToneMapping, ToneMappingMode.AGX],
    [NeutralToneMapping, ToneMappingMode.NEUTRAL],
  ])('take the operator of the renderer, whoever set it: %i', async (operator, mode) => {
    const { gl, render, effect } = await setup();
    render({});
    gl.toneMapping = operator;
    render({});
    expect(effect<postprocessing.ToneMappingEffect>(TONE).mode).toBe(mode);
  });

  it('drop the mapping when the operator goes, or is not one of the library', async () => {
    const { gl, render, passes } = await setup();
    for (const none of [NoToneMapping, CustomToneMapping]) {
      gl.toneMapping = AgXToneMapping;
      render({});
      expect(passes()).toContain(TONE);
      gl.toneMapping = none;
      render({});
      expect(passes()).not.toContain(TONE);
    }
  });

  it('draw with the exposure of the renderer and rebuild nothing for it', async () => {
    const { gl, render, effect } = await setup();
    gl.toneMapping = LinearToneMapping;
    const sent: unknown[] = [];
    Object.assign(gl.getContext(), {
      getProgramParameter: () => 1, // linked, with one uniform
      getActiveAttrib: () => ({ name: 'position', type: 35665, size: 1 }),
      getActiveUniform: () => ({ name: 'toneMappingExposure', type: 5126, size: 1 }),
      uniform1f: (_at: unknown, value: unknown) => sent.push(value),
    });
    gl.toneMappingExposure = 0.625;
    render({});
    const first = effect(TONE);
    expect(new Set(sent)).toEqual(new Set([0.625]));
    sent.length = 0;
    gl.toneMappingExposure = 0.375;
    render({});
    expect(effect(TONE)).toBe(first);
    expect(new Set(sent)).toEqual(new Set([0.375]));
  });

  it('look for edges in the dark too: the buffer holds linear light', async () => {
    const { render, effect } = await setup();
    render({ antialias: 'fxaa' });
    const fxaa = effect<postprocessing.FXAAEffect>('FXAAEffect');
    expect(fxaa.minEdgeThreshold).toBeLessThan(0.0312 / 12);
  });
});
