import type { AudioTap, SceneRunner } from '@pix3/runtime';

import { Composite, PointerTrack, type FillId, type PointerId } from './composite';
import { openEncoder, type TakeEncoder } from './encoder';
import { slotAt, type Layout, type Size } from './presets';

export interface TakeOptions {
  readonly runner: SceneRunner;
  readonly canvas: HTMLCanvasElement;
  readonly screen: Size;
  readonly layout: Layout;
  readonly fps: number;
  readonly fill: FillId;
  readonly pointer: PointerId;
  readonly audio: AudioTap | null;
  /** After every captured frame, with the video's length so far. */
  readonly onFrame: (seconds: number) => void;
}

/** One recording: the game's painted frames, on the wall clock, into an MP4. */
export class Take {
  frames = 0;
  /** Slots of the video no frame came for: the picture before stands there longer. */
  dropped = 0;
  private readonly pointers: PointerTrack;
  private readonly composite: Composite;
  private encoder: TakeEncoder | null = null;
  private detach: (() => void) | null = null;
  private startedAt: number | null = null;
  private lastSlot = -1;
  private paints = 0;

  constructor(private readonly options: TakeOptions) {
    const { canvas, layout, screen, fill, pointer } = options;
    this.pointers = new PointerTrack(canvas, pointer);
    this.composite = new Composite(canvas, layout, screen, fill, this.pointers);
  }

  get audioCodec(): string | null {
    return this.encoder?.audioCodec ?? null;
  }

  get seconds(): number {
    return (this.lastSlot + 1) / this.options.fps;
  }

  get error(): Error | null {
    return this.encoder?.error ?? null;
  }

  /** Set the encoder up; nothing is recorded yet. */
  async prepare(): Promise<void> {
    const { audio, fps } = this.options;
    const track = audio?.stream.getAudioTracks()[0] ?? null;
    this.encoder = await openEncoder(this.composite.canvas, fps, track);
  }

  async start(): Promise<void> {
    const { runner } = this.options;
    await this.encoder?.start();
    this.paints = runner.getPaintCounts().paints;
    this.detach = runner.subscribeFrameStats(this.onTick);
    runner.requestPaint();
  }

  finish(): Promise<Blob> {
    this.release();
    if (!this.encoder || this.frames === 0) {
      return Promise.reject(new Error('no frame was recorded: is the game painting?'));
    }
    return this.encoder.finish();
  }

  async cancel(): Promise<void> {
    this.release();
    await this.encoder?.cancel();
  }

  private release(): void {
    this.detach?.();
    this.detach = null;
    this.pointers.dispose();
  }

  private readonly onTick = (): void => {
    const { runner, fps } = this.options;
    // A paint policy skips an unchanged picture, and then there is nothing to read either.
    runner.requestPaint();
    const { paints } = runner.getPaintCounts();
    if (paints === this.paints || !this.encoder) return;
    this.paints = paints;
    // The frame's own time where the browser tells it: `performance.now()` here carries the jitter
    // of the game's logic into the video.
    const frameTime = document.timeline?.currentTime;
    const now = typeof frameTime === 'number' ? frameTime : performance.now();
    this.startedAt ??= now;
    const slot = slotAt(now - this.startedAt, fps);
    if (slot <= this.lastSlot) return;
    this.composite.draw(performance.now());
    if (!this.encoder.add(slot)) return; // counted by the next frame that gets in
    this.dropped += slot - this.lastSlot - 1;
    this.lastSlot = slot;
    this.frames += 1;
    this.options.onFrame(this.seconds);
  };
}
