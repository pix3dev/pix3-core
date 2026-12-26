/**
 * The image models `pix3 image` knows, best default first. Ids, limits and prices are a snapshot
 * of the official pages (2026-12-25); the editor's Asset Generator lists the same ids
 * (`editor-core/src/services/image-gen/`, held together by `image-gen.spec.ts`).
 *
 * @see https://aistudio.google.com/docs/pricing
 * @see https://developers.openai.com/api/docs/guides/image-generation
 */

export const PROVIDERS = ['gemini', 'openai'] as const;
export type Provider = (typeof PROVIDERS)[number];

export const BACKGROUNDS = ['transparent', 'opaque', 'auto'] as const;
export type Background = (typeof BACKGROUNDS)[number];

export interface ImageModel {
  readonly id: string;
  /** What `--model` also takes. */
  readonly alias: string;
  readonly provider: Provider;
  readonly title: string;
  /** Draws a real alpha channel on request. */
  readonly alpha: boolean;
  readonly maxRefs: number;
  /** `--size` tiers with the output price in USD at that tier (OpenAI: at `medium`). */
  readonly sizes: Readonly<Record<string, number>>;
  /** Takes `--size WxH`. */
  readonly exactSize: boolean;
  /** `--quality` tiers: price relative to `medium`. */
  readonly qualities?: Readonly<Record<string, number>>;
}

const GPT_26 = { low: 0.57, medium: 1, high: 1.21, xhigh: 2.15, max: 4.85 };
const GPT_25 = { low: 0.45, medium: 1, high: 4, xhigh: 7.11, max: 16 };

export const MODELS: readonly ImageModel[] = [
  {
    id: 'gemini-nano-banana-3',
    alias: 'nb3',
    provider: 'gemini',
    title: 'Nano Banana 3',
    alpha: true,
    maxRefs: 14,
    sizes: { '1K': 0.0336, '2K': 0.0504, '4K': 0.113, '8K': 0.3402 },
    exactSize: true,
  },
  {
    id: 'gemini-nano-banana-2.1',
    alias: 'nb2.1',
    provider: 'gemini',
    title: 'Nano Banana 2.1',
    alpha: false,
    maxRefs: 14,
    sizes: { '1K': 0.0336, '2K': 0.0504, '4K': 0.113 },
    exactSize: false,
  },
  {
    id: 'gemini-3.1-flash-lite-image',
    alias: 'lite',
    provider: 'gemini',
    title: 'Nano Banana 2 Lite',
    alpha: false,
    maxRefs: 14,
    sizes: { '1K': 0.0336 },
    exactSize: false,
  },
  {
    id: 'gemini-3-pro-image',
    alias: 'pro',
    provider: 'gemini',
    title: 'Nano Banana Pro',
    alpha: false,
    maxRefs: 11,
    sizes: { '1K': 0.134, '2K': 0.134, '4K': 0.24 },
    exactSize: false,
  },
  {
    id: 'gpt-image-2.6-flare',
    alias: 'flare',
    provider: 'openai',
    title: 'GPT Image 2.6 Flare',
    alpha: true,
    maxRefs: 16,
    sizes: { '1K': 0.0435, '2K': 0.174 },
    exactSize: true,
    qualities: GPT_26,
  },
  {
    id: 'gpt-image-2.6-sunburst',
    alias: 'sunburst',
    provider: 'openai',
    title: 'GPT Image 2.6 Sunburst',
    alpha: true,
    maxRefs: 16,
    sizes: { '1K': 0.0435, '2K': 0.174 },
    exactSize: true,
    qualities: GPT_26,
  },
  {
    id: 'gpt-image-2.5-flare',
    alias: 'flare2.5',
    provider: 'openai',
    title: 'GPT Image 2.5 Flare',
    alpha: true,
    maxRefs: 16,
    sizes: { '1K': 0.0132, '2K': 0.0528 },
    exactSize: true,
    qualities: GPT_25,
  },
];

export const findModel = (name: string): ImageModel | undefined =>
  MODELS.find(model => model.id === name || model.alias === name);

const TIER_EDGE: Readonly<Record<string, number>> = {
  '1K': 1024,
  '2K': 2048,
  '4K': 4096,
  '8K': 8192,
};

/** A size as asked for: a tier of the model, or exact pixels. */
export type ImageSize = string | { readonly width: number; readonly height: number };

/** About what one image costs, in USD: the output only (a prompt and references add little). */
export const estimatePrice = (model: ImageModel, size: ImageSize, quality?: string): number => {
  const tiers = Object.entries(model.sizes);
  const [, price] =
    typeof size === 'string'
      ? (tiers.find(([tier]) => tier === size) ?? tiers[0])
      : (tiers.find(([tier]) => size.width * size.height <= TIER_EDGE[tier] ** 2) ?? tiers.at(-1)!);
  return price * (quality === undefined ? 1 : (model.qualities?.[quality] ?? 1));
};

/** `16:9` at a tier in pixels, both edges a multiple of 16 (what OpenAI takes). */
export const pixelsFor = (aspect: string, tier: string): { width: number; height: number } => {
  const [w, h] = aspect.split(':').map(Number);
  const edge = TIER_EDGE[tier];
  const snap = (value: number): number => Math.floor(value / 16) * 16;
  return { width: snap(edge * Math.sqrt(w / h)), height: snap(edge * Math.sqrt(h / w)) };
};
