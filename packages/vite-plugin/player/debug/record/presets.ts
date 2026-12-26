/**
 * Record mode's screens, sizes and bitrates. The numbers are MY.GAMES JAM Studio's
 * (`web/src/components/studio.jsx`), so a take from here is what its video page expects.
 *
 * One difference: Studio enlarges the page of a game it does not own, so 2× there is a bigger
 * layout. Here the game keeps the phone's CSS layout and only the renderer's pixel ratio grows.
 */

export interface Size {
  readonly width: number;
  readonly height: number;
}
export interface Rect extends Size {
  readonly x: number;
  readonly y: number;
}

/** Screens by id, portrait, CSS px. `window` is the page as it is. */
export const SCREENS = {
  window: null,
  ip14: { label: 'iPhone 14', width: 390, height: 844 },
  ip14pm: { label: 'iPhone 14 Pro Max', width: 430, height: 932 },
  ipse: { label: 'iPhone SE', width: 375, height: 667 },
  px7p: { label: 'Pixel 7 Pro', width: 412, height: 892 },
  s23u: { label: 'Galaxy S23 Ultra', width: 384, height: 851 },
  androg: { label: 'Android 360 × 800', width: 360, height: 800 },
  ipadp: { label: 'iPad Pro 12.9', width: 1024, height: 1366 },
  ipada: { label: 'iPad Air', width: 820, height: 1180 },
  tabs8: { label: 'Galaxy Tab S8', width: 800, height: 1280 },
  tablg: { label: 'Tablet 768 × 1024', width: 768, height: 1024 },
} as const;
export type ScreenId = keyof typeof SCREENS;

/** `scale` is the pixel ratio, `max` the longest side of the video. */
export const QUALITIES = {
  standard: { scale: 1, max: 1280 },
  high: { scale: 2, max: 1920 },
  best: { scale: 3, max: 2560 },
} as const;
export type QualityId = keyof typeof QUALITIES;

/** Width over height; `screen` is the game's own. */
export type FormatId = 'screen' | '16x9' | '9x16' | '1x1';
export const FORMATS: Readonly<Record<FormatId, number | null>> = {
  screen: null,
  '16x9': 16 / 9,
  '9x16': 9 / 16,
  '1x1': 1,
};

export type Orientation = 'portrait' | 'landscape';

const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value));

export const screenSize = (id: ScreenId, orientation: Orientation, page: Size): Size => {
  const screen = SCREENS[id];
  if (!screen) return page;
  const { width, height } = screen;
  return orientation === 'portrait' ? { width, height } : { width: height, height: width };
};

/** Encoders want even sides, hardware ones a width in sixteens; the height follows the aspect. */
const encodable = (width: number, aspect: number): Size => {
  const even = Math.max(16, Math.round(width / 16) * 16);
  return { width: even, height: Math.max(2, Math.round(even / aspect / 2) * 2) };
};

export interface Layout {
  /** The video. */
  readonly video: Size;
  /** Where the game is in it; all of it in the game's own format. */
  readonly game: Rect;
  /** The renderer's pixel ratio that draws the game at that size. */
  readonly pixelRatio: number;
}

/** The video's size for a game laid out on `screen`, and the game's place in it. */
export const layoutTake = (screen: Size, quality: QualityId, format: FormatId): Layout => {
  const { scale, max } = QUALITIES[quality];
  const own = screen.width / screen.height;
  const aspect = FORMATS[format] ?? own;
  // The frame around the game drawn at `scale`, brought down to the longest side allowed.
  const width = Math.max(screen.width, screen.height * aspect) * scale;
  const video = encodable(width * Math.min(1, max / Math.max(width, width / aspect)), aspect);
  // A format within 2% of the screen's own shape is that shape: no hairline of background.
  if (Math.abs(aspect / own - 1) < 0.02) {
    return {
      video,
      game: { x: 0, y: 0, ...video },
      pixelRatio: video.width / screen.width,
    };
  }
  const fit = Math.min(video.width / screen.width, video.height / screen.height);
  const game = { width: Math.round(screen.width * fit), height: Math.round(screen.height * fit) };
  return {
    video,
    game: {
      x: Math.round((video.width - game.width) / 2),
      y: Math.round((video.height - game.height) / 2),
      ...game,
    },
    pixelRatio: fit,
  };
};

export const AUDIO_BITRATE = 128_000;

export const videoBitrate = ({ width, height }: Size, fps: number): number =>
  Math.round(clamp(width * height * fps * 0.18, 2_000_000, 14_000_000));

/** JAM's preview clip: short, small, silent. */
export const PREVIEW = { maxSeconds: 12, maxBytes: 8_388_608, width: 640, fps: 30 } as const;

export const previewBitrate = (seconds: number): number =>
  Math.round(clamp((PREVIEW.maxBytes * 0.8 * 8) / seconds, 200_000, 6_000_000));

/**
 * Which slot of a `fps` video a frame `elapsedMs` into the take fills. The 0.3 forgives a frame that
 * came a little early, without giving a 60 Hz screen's odd frames to a 30 fps video.
 */
export const slotAt = (elapsedMs: number, fps: number): number =>
  Math.floor((elapsedMs / 1000) * fps + 0.3);
