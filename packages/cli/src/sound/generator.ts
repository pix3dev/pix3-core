import { availableParallelism } from 'node:os';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { Tokenizer } from '@huggingface/tokenizers';

import type { SoundModel } from './catalog.ts';
import { SAMPLE_RATE } from './finish.ts';
import { modelDir, runtimeRequireBase } from './store.ts';

/**
 * Stable Audio 3 Small SFX on ONNX Runtime: the steps around the three graphs, as the export's
 * own `pipeline.py` does them (length with headroom, log-SNR schedule, ping-pong sampler, the
 * decoder's overlapping windows). No Python, no GPU.
 */

const SAMPLES_PER_FRAME = 4096;
const LATENT = 256;
const TEXT_TOKENS = 256;
/** Seconds generated past the asked ones and cut off: the model fades out into them. */
const HEADROOM = 6;
const STEPS = 8;
/** The decoder's window and overlap, in latent frames. */
const WINDOW = 128;
const OVERLAP = 32;
const NOISE_TOKENS = 16;
const NOISE_DIM = 768;

export interface SoundGenerator {
  /**
   * Mono samples, -1..1, `seconds` long. Deterministic on one machine: the same prompt, seconds
   * and seed give the same sound.
   */
  generate(prompt: string, seconds: number, seed: number): Promise<Float32Array>;
  close(): Promise<void>;
}

interface OrtTensor {
  readonly data: Float32Array;
  readonly dims: readonly number[];
}
interface OrtSession {
  run(feeds: Record<string, OrtTensor>): Promise<Record<string, OrtTensor>>;
  release(): Promise<void>;
}
/** The part of `onnxruntime-node` used here; it is loaded from `~/.pix3`, not a dependency. */
interface Ort {
  readonly InferenceSession: {
    create(path: string, options: { intraOpNumThreads: number }): Promise<OrtSession>;
  };
  readonly Tensor: new (
    type: 'float32' | 'int64' | 'bool',
    data: Float32Array | BigInt64Array | Uint8Array,
    dims: readonly number[]
  ) => OrtTensor;
}

/** Standard normal noise from a seed (mulberry32 + Box-Muller). */
export const seededNoise = (seed: number): ((length: number) => Float32Array) => {
  let state = seed >>> 0;
  const uniform = (): number => {
    state = (state + 0x6d2b79f5) | 0;
    let z = Math.imul(state ^ (state >>> 15), 1 | state);
    z = (z + Math.imul(z ^ (z >>> 7), 61 | z)) ^ z;
    return ((z ^ (z >>> 14)) >>> 0) / 4294967296;
  };
  return length => {
    const out = new Float32Array(length);
    for (let i = 0; i < length; i++)
      out[i] = Math.sqrt(-2 * Math.log(1 - uniform())) * Math.cos(2 * Math.PI * uniform());
    return out;
  };
};

/** Noise levels 1 → 0, evenly spaced in log-SNR from -6.2 to 2. */
export const noiseSchedule = (steps: number): number[] =>
  Array.from({ length: steps + 1 }, (_, i) => {
    if (i === 0) return 1;
    if (i === steps) return 0;
    return 1 / (1 + Math.exp(2 - (1 - i / steps) * 8.2));
  });

/** Latent frames for a sound: an even number, headroom included. */
export const frameCount = (seconds: number): number =>
  Math.ceil(((seconds + HEADROOM) * SAMPLE_RATE) / (2 * SAMPLES_PER_FRAME)) * 2;

export interface DecodeWindow {
  /** First frame given to the decoder, and how many. */
  readonly start: number;
  readonly length: number;
  /** The frames kept of it: neighbours meet in the middle of their overlap. */
  readonly keepFrom: number;
  readonly keepTo: number;
}

export const decodeWindows = (frames: number): DecodeWindow[] => {
  if (frames <= WINDOW) return [{ start: 0, length: frames, keepFrom: 0, keepTo: frames }];
  const starts: number[] = [];
  for (let at = 0; at < frames - WINDOW; at += WINDOW - OVERLAP) starts.push(at);
  starts.push(frames - WINDOW);
  return starts.map((start, i) => ({
    start,
    length: WINDOW,
    keepFrom: i === 0 ? 0 : start + OVERLAP / 2,
    keepTo: i === starts.length - 1 ? frames : starts[i + 1] + OVERLAP / 2,
  }));
};

export const openGenerator = async (
  model: SoundModel,
  env: NodeJS.ProcessEnv
): Promise<SoundGenerator> => {
  const ort = createRequire(runtimeRequireBase(env))('onnxruntime-node') as Ort;
  const dir = modelDir(model, env);
  // More threads than this stop helping on a model of this size.
  const options = { intraOpNumThreads: Math.min(availableParallelism(), 8) };
  const open = (file: string): Promise<OrtSession> =>
    ort.InferenceSession.create(join(dir, file), options);
  const tokenizer = new Tokenizer(
    JSON.parse(readFileSync(join(dir, 'tokenizer.json'), 'utf8')) as object,
    {}
  );
  const textEncoder = await open('text_encoder.onnx');
  const transformer = await open('dit.onnx');
  const decoder = await open('decoder.onnx');
  const float = (data: Float32Array, dims: readonly number[]): OrtTensor =>
    new ort.Tensor('float32', data, dims);

  const encode = async (prompt: string, seconds: number): Promise<Record<string, OrtTensor>> => {
    const tokens = tokenizer.encode(prompt, { add_special_tokens: false }).ids;
    const ids = new BigInt64Array(TEXT_TOKENS);
    const mask = new BigInt64Array(TEXT_TOKENS);
    tokens.slice(0, TEXT_TOKENS).forEach((id, i) => {
      ids[i] = BigInt(id);
      mask[i] = 1n;
    });
    return textEncoder.run({
      input_ids: new ort.Tensor('int64', ids, [1, TEXT_TOKENS]),
      attention_mask: new ort.Tensor('int64', mask, [1, TEXT_TOKENS]),
      seconds: float(new Float32Array([seconds]), [1]),
    });
  };

  const sample = async (
    prompt: string,
    seconds: number,
    noise: (length: number) => Float32Array
  ): Promise<Float32Array> => {
    const frames = frameCount(seconds);
    const { cross_attn_cond, global_cond } = await encode(prompt, seconds);
    const local_add_cond = float(new Float32Array((LATENT + 1) * frames), [1, LATENT + 1, frames]);
    const padding_mask = new ort.Tensor('bool', new Uint8Array(frames).fill(1), [1, frames]);
    const levels = noiseSchedule(STEPS);
    let latents = noise(LATENT * frames);
    for (let step = 0; step < STEPS; step++) {
      const { v } = await transformer.run({
        x: float(latents, [1, LATENT, frames]),
        t: float(new Float32Array([levels[step]]), [1]),
        cross_attn_cond,
        global_cond,
        local_add_cond,
        padding_mask,
      });
      const next = levels[step + 1];
      const fresh = next > 0 ? noise(latents.length) : null;
      const from = latents;
      latents = from.map((value, i) => {
        const clean = value - levels[step] * v.data[i];
        return fresh ? (1 - next) * clean + next * fresh[i] : clean;
      });
    }
    return latents;
  };

  const decode = async (
    latents: Float32Array,
    noise: (length: number) => Float32Array
  ): Promise<Float32Array> => {
    const frames = latents.length / LATENT;
    const out = new Float32Array(frames * SAMPLES_PER_FRAME);
    for (const { start, length, keepFrom, keepTo } of decodeWindows(frames)) {
      const window = new Float32Array(LATENT * length);
      for (let c = 0; c < LATENT; c++)
        window.set(latents.subarray(c * frames + start, c * frames + start + length), c * length);
      const { audio } = await decoder.run({
        latents: float(window, [1, LATENT, length]),
        noise_latents: float(noise(window.length), [1, LATENT, length]),
        noise_tokens: float(noise(length * NOISE_TOKENS * NOISE_DIM), [
          length,
          NOISE_TOKENS,
          NOISE_DIM,
        ]),
      });
      const samples = length * SAMPLES_PER_FRAME;
      const from = (keepFrom - start) * SAMPLES_PER_FRAME;
      const to = (keepTo - start) * SAMPLES_PER_FRAME;
      const at = keepFrom * SAMPLES_PER_FRAME;
      // The decoder gives left, then right: a game's effect is mono (and half the bytes).
      for (let i = from; i < to; i++)
        out[at + i - from] = (audio.data[i] + audio.data[samples + i]) / 2;
    }
    return out;
  };

  return {
    generate: async (prompt, seconds, seed) => {
      const noise = seededNoise(seed);
      const sound = await decode(await sample(prompt, seconds, noise), noise);
      return sound.subarray(0, Math.round(seconds * SAMPLE_RATE));
    },
    close: async () => {
      await textEncoder.release();
      await transformer.release();
      await decoder.release();
    },
  };
};
