import type { Layout, Rect, Size } from './presets';

/** The picture that is encoded: the game, a background where the format is wider, the pointer. */

export type FillId = 'blur' | 'black';
export type PointerId = 'touch' | 'arrow' | 'none';

const BLUR_SCALE = 1 / 8;
const BLUR_EVERY = 3;
/** How long a lifted finger takes to fade. */
const RELEASE_MS = 220;

interface Finger {
  x: number;
  y: number;
  /** When it was lifted; null while it is down (a mouse: also while it only hovers). */
  liftedAt: number | null;
  pressed: boolean;
}

/** Where the pointers are on the canvas, 0..1: the player's own and a bot's alike. */
export class PointerTrack {
  private readonly fingers = new Map<number, Finger>();

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly kind: PointerId
  ) {
    if (kind === 'none') return;
    for (const type of TRACKED) addEventListener(type, this.onEvent, { capture: true });
  }

  dispose(): void {
    for (const type of TRACKED) removeEventListener(type, this.onEvent, { capture: true });
  }

  draw(g: CanvasRenderingContext2D, game: Rect, screen: Size, now: number): void {
    const unit = game.width / screen.width;
    for (const [id, finger] of this.fingers) {
      const x = game.x + finger.x * game.width;
      const y = game.y + finger.y * game.height;
      if (this.kind === 'arrow') {
        drawArrow(g, x, y, unit * (finger.pressed ? 0.9 : 1));
        continue;
      }
      const gone = finger.liftedAt === null ? 0 : (now - finger.liftedAt) / RELEASE_MS;
      if (gone >= 1) this.fingers.delete(id);
      else drawTouch(g, x, y, unit * (1 + gone * 0.4), 1 - gone);
    }
  }

  private readonly onEvent = (event: PointerEvent): void => {
    // Touches of the game only: the debug panel sits over it.
    if (event.type === 'pointerdown' && event.target !== this.canvas) return;
    const arrow = this.kind === 'arrow';
    // There is one cursor, whichever pointer moves it; a touch screen numbers every tap anew.
    const id = arrow ? 0 : event.pointerId;
    const known = this.fingers.get(id);
    if (event.type === 'pointermove' && !arrow && (!known || known.liftedAt !== null)) return;
    if (!known && event.type !== 'pointerdown' && event.target !== this.canvas) return;
    const rect = this.canvas.getBoundingClientRect();
    const finger = known ?? { x: 0, y: 0, liftedAt: null, pressed: false };
    finger.x = (event.clientX - rect.left) / (rect.width || 1);
    finger.y = (event.clientY - rect.top) / (rect.height || 1);
    if (event.type === 'pointerdown') {
      finger.pressed = true;
      finger.liftedAt = null;
    } else if (event.type !== 'pointermove') {
      finger.pressed = false;
      finger.liftedAt = performance.now();
    }
    this.fingers.set(id, finger);
  };
}

const TRACKED = ['pointerdown', 'pointermove', 'pointerup', 'pointercancel'] as const;

const drawTouch = (
  g: CanvasRenderingContext2D,
  x: number,
  y: number,
  unit: number,
  alpha: number
): void => {
  g.save();
  g.globalAlpha = alpha;
  g.beginPath();
  g.arc(x, y, 20 * unit, 0, Math.PI * 2);
  g.fillStyle = 'rgba(255,255,255,0.38)';
  g.fill();
  g.lineWidth = 2.5 * unit;
  g.strokeStyle = 'rgba(255,255,255,0.95)';
  g.shadowColor = 'rgba(0,0,0,0.45)';
  g.shadowBlur = 6 * unit;
  g.stroke();
  g.restore();
};

/** A 12 × 19 arrow whose tip is the pointer. */
const ARROW = [0, 0, 0, 16.5, 3.8, 13, 6.4, 19, 9, 17.9, 6.4, 12, 11.7, 12];

const drawArrow = (g: CanvasRenderingContext2D, x: number, y: number, unit: number): void => {
  g.save();
  g.translate(x, y);
  g.scale(unit * 1.4, unit * 1.4);
  g.beginPath();
  for (let i = 0; i < ARROW.length; i += 2) g.lineTo(ARROW[i], ARROW[i + 1]);
  g.closePath();
  g.fillStyle = '#fff';
  g.strokeStyle = '#000';
  g.lineWidth = 1.4;
  g.lineJoin = 'round';
  g.stroke();
  g.fill();
  g.restore();
};

const context2d = (canvas: HTMLCanvasElement): CanvasRenderingContext2D => {
  const g = canvas.getContext('2d', { alpha: false });
  if (!g) throw new Error('no 2D canvas to compose the video on');
  return g;
};

export class Composite {
  readonly canvas: HTMLCanvasElement = document.createElement('canvas');
  private readonly g: CanvasRenderingContext2D;
  private readonly backdrop: CanvasRenderingContext2D | null;
  private frames = 0;

  constructor(
    private readonly source: HTMLCanvasElement,
    private readonly layout: Layout,
    private readonly screen: Size,
    fill: FillId,
    private readonly pointers: PointerTrack
  ) {
    const { video, game } = layout;
    this.canvas.width = video.width;
    this.canvas.height = video.height;
    this.g = context2d(this.canvas);
    const framed = game.width < video.width || game.height < video.height;
    if (framed && fill === 'blur') {
      const small = document.createElement('canvas');
      small.width = Math.max(2, Math.round(video.width * BLUR_SCALE));
      small.height = Math.max(2, Math.round(video.height * BLUR_SCALE));
      this.backdrop = context2d(small);
    } else {
      this.backdrop = null;
    }
  }

  /**
   * Call in the task the game painted in: WebGL keeps its picture only until the browser shows it
   * (no `preserveDrawingBuffer`).
   */
  draw(now: number): void {
    const { g, source, backdrop } = this;
    const { game, video } = this.layout;
    if (backdrop) {
      if (this.frames % BLUR_EVERY === 0) drawBackdrop(backdrop, source);
      g.drawImage(backdrop.canvas, 0, 0, video.width, video.height);
    }
    g.drawImage(source, game.x, game.y, game.width, game.height);
    this.pointers.draw(g, game, this.screen, now);
    this.frames += 1;
  }
}

const drawBackdrop = (g: CanvasRenderingContext2D, source: HTMLCanvasElement): void => {
  const { width, height } = g.canvas;
  const scale = Math.max(width / source.width, height / source.height);
  const w = source.width * scale;
  const h = source.height * scale;
  g.filter = 'blur(3px)';
  g.drawImage(source, (width - w) / 2, (height - h) / 2, w, h);
  g.filter = 'none';
  g.fillStyle = 'rgba(0,0,0,0.42)';
  g.fillRect(0, 0, width, height);
};
