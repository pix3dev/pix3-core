import { getGameDebug, type AudioTap } from '@pix3/runtime';

import type { Pix3DebugContext } from '../context';
import type { FillId, PointerId } from './composite';
import { cutTake, sheetOf } from './encoder';
import {
  FORMATS,
  layoutTake,
  QUALITIES,
  SCREENS,
  screenSize,
  type FormatId,
  type Orientation,
  type QualityId,
  type ScreenId,
} from './presets';
import { mountStage } from './stage';
import { Take } from './take';

/**
 * Record mode (`/?debug` → Record): the developer switches it on, an agent on the page makes the
 * takes through `__PIX3_PLAYER__.debug.record`. The game's canvas and mix are recorded directly, so
 * there is no screen-sharing prompt and nothing but the game in the video; HTML a game lays over its
 * canvas is not in it either. A take goes to `.pix3/videos/` (`src/server/videos.ts`).
 */

export interface RecordOptions {
  /** The take's file name: letters, digits, `.`, `_`, `-`. The scene's name by default. */
  readonly name?: string;
  readonly screen?: ScreenId;
  /** The project's own (`viewportBaseSize`) by default. */
  readonly orientation?: Orientation;
  /** `standard` 1× ≤ 1280, `high` 2× ≤ 1920 (default), `best` 3× ≤ 2560 px on the longest side. */
  readonly quality?: QualityId;
  readonly fps?: 30 | 60;
  /** The video's shape; `screen` (default) is the game's. Else the game stands in the middle. */
  readonly format?: FormatId;
  readonly fill?: FillId;
  readonly audio?: boolean;
  /** How the pointer shows: `touch` (default), `arrow`, `none`. */
  readonly pointer?: PointerId;
  /** Passed to the game's `registerGameDebug` `reset(seed)` before the first frame. */
  readonly seed?: number;
  /** A policy of `design/tests/bots/`; the take ends a second after its verdict. */
  readonly bot?: string | { readonly name: string; readonly args?: Record<string, unknown> };
  readonly maxSeconds?: number;
}

export interface ExportOptions {
  /** A `file` of {@link RecordMode.list}. */
  readonly take: string;
  readonly from?: number;
  readonly to?: number;
  /** `preview`: JAM's silent clip; `sheet`: eight frames as a PNG, to look at. */
  readonly target?: 'video' | 'preview' | 'sheet';
}

/** A saved file: `path` on the dev server's machine, and everything the recorder knows of it. */
export interface SavedVideo extends Record<string, unknown> {
  readonly file: string;
  readonly path: string;
  readonly bytes: number;
}

interface Refusal {
  readonly ok: false;
  readonly reason: string;
  readonly detail: string;
}

export type RecordState = 'idle' | 'starting' | 'recording' | 'saving';

export interface RecordStatus {
  readonly ok: true;
  /** Whether the developer allows recording on this page. */
  readonly mode: boolean;
  readonly state: RecordState;
  readonly seconds: number;
  readonly maxSeconds: number;
  /** How the last take ended. */
  readonly last: SavedVideo | Refusal | null;
}

const MODE_KEY = 'pix3:record-mode';
/** The permission is for a working day, and for every page of the project: the agent opens its own. */
const MODE_MS = 12 * 60 * 60 * 1000;
const DEFAULT_SECONDS = 60;
/** The file grows in memory until the take ends. */
const MAX_SECONDS = 180;
const TAIL_SECONDS = 1;
const SETTLE_MS = 400;
const MAX_WAIT_SECONDS = 25;
const WATCH_MS = 250;

const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));
const refuse = (reason: string, detail: string): Refusal => ({ ok: false, reason, detail });
const sentence = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const readMode = (): boolean => {
  try {
    return Date.now() - Number(localStorage.getItem(MODE_KEY) ?? 0) < MODE_MS;
  } catch {
    return false;
  }
};

/** The page's bot, as `bot_start` leaves it (`page-test-host.ts`). */
interface PageBot {
  readonly finished: boolean;
  stop(): {
    readonly name: string;
    readonly done?: { readonly pass: boolean; readonly reason: string };
    readonly error?: { readonly message: string };
  };
}
const pageBot = (): PageBot | undefined =>
  (window as unknown as { __PIX3_PAGE_BOT__?: PageBot }).__PIX3_PAGE_BOT__;

type Settings = Required<Omit<RecordOptions, 'seed' | 'bot'>> & {
  readonly seed: number | null;
  readonly bot: { readonly name: string; readonly args: Record<string, unknown> } | null;
};

interface Running {
  readonly take: Take;
  readonly settings: Settings;
  readonly size: string;
  readonly warnings: string[];
  readonly tap: AudioTap | null;
  bot: PageBot | null;
  /** The take's length at which it ends by itself. */
  endsAt: number;
}

export class RecordMode {
  private state: RecordState = 'idle';
  private running: Running | null = null;
  private ending: Promise<SavedVideo | Refusal> | null = null;
  private last: SavedVideo | Refusal | null = null;
  private disposed = false;
  /** What a take changed on the page, undone in reverse. */
  private readonly undo: (() => void)[] = [];
  /** The panel redraws on it. */
  onChange: () => void = () => {};

  constructor(
    private readonly context: Pix3DebugContext,
    private readonly options: {
      /** `<base>__pix3/api/`, or null without the plugin's server. */
      readonly api: string | null;
      readonly orientation: Orientation;
      /** `?mute`: a take with sound lifts it for its length. */
      readonly muted: boolean;
    }
  ) {}

  get mode(): boolean {
    return readMode();
  }

  /** The developer's switch (the panel's button): off ends a running take. */
  setMode(on: boolean): void {
    try {
      if (on) localStorage.setItem(MODE_KEY, String(Date.now()));
      else localStorage.removeItem(MODE_KEY);
    } catch {
      // Without storage the mode cannot be on.
    }
    if (on) this.context.audio.unlock();
    else if (this.state === 'recording') void this.stop();
    this.onChange();
  }

  /** Where the recorder is; `waitSec` (≤ 25) answers when the take is saved, or then. */
  async status(params: { readonly waitSec?: number } = {}): Promise<RecordStatus> {
    const until = Date.now() + Math.min(params.waitSec ?? 0, MAX_WAIT_SECONDS) * 1000;
    while (this.state !== 'idle' && Date.now() < until) await sleep(100);
    return {
      ok: true,
      mode: this.mode,
      state: this.state,
      seconds: this.running?.take.seconds ?? 0,
      maxSeconds: this.running?.settings.maxSeconds ?? DEFAULT_SECONDS,
      last: this.last,
    };
  }

  async start(params: RecordOptions = {}): Promise<Record<string, unknown> | Refusal> {
    const { runner, state } = this.context;
    if (!this.mode) {
      return refuse(
        'record_mode_off',
        'Ask the developer to open this page with ?debug and switch on Record → Record mode.'
      );
    }
    if (this.state !== 'idle') return refuse('busy', `A take is ${this.state}: stop() it first.`);
    if (state.status !== 'running') return refuse('no_game', `The game is ${state.status}.`);
    if (document.hidden) {
      return refuse('page_hidden', 'A hidden tab paints nothing: bring this page to the front.');
    }
    if (runner.paused || runner.getTimeMode().mode !== 'realtime') {
      return refuse('paused', 'The game is paused, or a test run holds it.');
    }
    if (typeof VideoEncoder === 'undefined') {
      return refuse('unsupported', 'No WebCodecs: open the game in Chrome on localhost or https.');
    }
    const settings = this.settings(params);
    if ('ok' in settings) return settings;

    this.setState('starting');
    try {
      return await this.begin(settings);
    } catch (error) {
      await this.running?.take.cancel().catch(() => undefined);
      this.release();
      this.setState('idle');
      return refuse('failed', sentence(error));
    }
  }

  /** End the take and save it; `discard` drops it. */
  async stop(
    params: { readonly discard?: boolean } = {}
  ): Promise<SavedVideo | Refusal | { ok: true; discarded: true }> {
    if (this.ending) return this.ending;
    const { running } = this;
    if (!running || this.state !== 'recording') return refuse('idle', 'Nothing is being recorded.');
    if (params.discard) {
      this.release();
      await running.take.cancel();
      this.setState('idle');
      return { ok: true, discarded: true };
    }
    this.setState('saving');
    this.ending = this.save(running)
      .catch((error: unknown) => refuse('failed', sentence(error)))
      .then(result => {
        this.last = result;
        this.ending = null;
        this.setState('idle');
        return result;
      });
    return this.ending;
  }

  /** `{videos}` of `.pix3/videos/`, newest first. */
  async list(): Promise<{ videos: SavedVideo[] } | Refusal> {
    try {
      return (await this.request('videos')) as unknown as { videos: SavedVideo[] };
    } catch (error) {
      return refuse('failed', sentence(error));
    }
  }

  /** A cut of a saved take, JAM's preview clip, or its contact sheet, as a new file. */
  async export(params: ExportOptions): Promise<SavedVideo | Refusal> {
    const { take, from, to, target = 'video' } = params ?? {};
    if (typeof take !== 'string') {
      return refuse('invalid_params', 'export takes {take, from?, to?, target?}.');
    }
    if (!['video', 'preview', 'sheet'].includes(target)) {
      return refuse('invalid_params', 'target: video, preview or sheet.');
    }
    if (this.state !== 'idle') {
      return refuse('busy', 'Encoding during a take would cost it frames: stop() it first.');
    }
    try {
      const listed = await this.list();
      if ('ok' in listed) return listed;
      const source = listed.videos.find(video => video.file === take);
      const blob = source ? await this.fetchTake(take) : null;
      if (!source || !blob) return refuse('not_found', `No take "${take}": see list().`);
      const name = `${take.replace(/\.mp4$/, '').slice(0, 50)}-${target === 'video' ? 'cut' : target}`;
      const cut = { from, to };
      if (target === 'sheet') {
        return await this.upload(name, 'png', await sheetOf(blob, cut), { of: take });
      }
      const fps = typeof source.fps === 'number' ? source.fps : 30;
      const made = await cutTake(blob, cut, target, fps);
      return await this.upload(name, 'mp4', made.blob, {
        of: take,
        ...made.cut,
        seconds: made.cut.to - made.cut.from,
        ...made.size,
        fps: made.fps,
        audio: made.audio,
      });
    } catch (error) {
      return refuse('failed', sentence(error));
    }
  }

  /** Where the panel opens a file of {@link list}; null without a server. */
  urlOf(file: string): string | null {
    return this.options.api && `${this.options.api}videos/file?file=${encodeURIComponent(file)}`;
  }

  dispose(): void {
    this.disposed = true;
    if (this.state === 'recording') void this.stop({ discard: true });
  }

  private settings(params: RecordOptions): Settings | Refusal {
    const oneOf = <T extends string | number>(
      key: keyof RecordOptions,
      allowed: readonly T[],
      fallback: T
    ): T => {
      const value = params[key] ?? fallback;
      if (!allowed.includes(value as T)) {
        throw new Error(`${key}: ${JSON.stringify(value)} is not one of ${allowed.join(', ')}.`);
      }
      return value as T;
    };
    try {
      const { bot, seed } = params;
      const maxSeconds = params.maxSeconds ?? DEFAULT_SECONDS;
      if (!(maxSeconds > 0 && maxSeconds <= MAX_SECONDS)) {
        throw new Error(`maxSeconds is up to ${MAX_SECONDS}.`);
      }
      const scene = this.context.state.scene?.split('/').pop()?.split('.')[0];
      const name = params.name ?? scene ?? 'take';
      if (!/^[a-z0-9][a-z0-9._-]{0,59}$/i.test(name)) {
        throw new Error(`name: "${name}" may hold letters, digits, ".", "_" and "-".`);
      }
      return {
        name,
        screen: oneOf('screen', Object.keys(SCREENS) as ScreenId[], 'ip14'),
        orientation: oneOf(
          'orientation',
          ['portrait', 'landscape'] as const,
          this.options.orientation
        ),
        quality: oneOf('quality', Object.keys(QUALITIES) as QualityId[], 'high'),
        fps: oneOf('fps', [30, 60] as const, 30),
        format: oneOf('format', Object.keys(FORMATS) as FormatId[], 'screen'),
        fill: oneOf('fill', ['blur', 'black'] as const, 'blur'),
        pointer: oneOf('pointer', ['touch', 'arrow', 'none'] as const, 'touch'),
        audio: params.audio ?? true,
        maxSeconds,
        seed: seed ?? null,
        bot: bot
          ? {
              name: typeof bot === 'string' ? bot : bot.name,
              args: (typeof bot === 'object' && bot.args) || {},
            }
          : null,
      };
    } catch (error) {
      return refuse('invalid_params', sentence(error));
    }
  }

  private async begin(settings: Settings): Promise<Record<string, unknown>> {
    const { runner, renderer, audio, state } = this.context;
    const warnings: string[] = [];
    if (settings.bot && !state.tools) await state.loadTools?.();

    const page = { width: innerWidth, height: innerHeight };
    const screen = screenSize(settings.screen, settings.orientation, page);
    const layout = layoutTake(screen, settings.quality, settings.format);
    this.undo.push(mountStage(renderer, screen, layout.pixelRatio));

    let tap: AudioTap | null = null;
    if (settings.audio) {
      audio.unlock();
      tap = audio.openTap();
      if (tap) {
        this.undo.push(() => tap?.close());
        if (this.options.muted) {
          audio.unmute();
          this.undo.push(() => audio.mute());
        }
      } else warnings.push('No sound: this browser has no Web Audio stream.');
    }
    // The new size reaches the layout through observers, and textures may load for it.
    await sleep(SETTLE_MS);
    if (tap && !tap.running) {
      warnings.push('No sound: the browser holds it until somebody clicks on the page.');
    }

    const take = new Take({
      runner,
      canvas: renderer.domElement,
      screen,
      layout,
      fps: settings.fps,
      fill: settings.fill,
      pointer: settings.pointer,
      audio: tap,
      onFrame: seconds => this.onFrame(seconds),
    });
    const size = `${layout.video.width}x${layout.video.height}`;
    const running: Running = {
      take,
      settings,
      size,
      warnings,
      tap,
      bot: null,
      endsAt: settings.maxSeconds,
    };
    this.running = running;
    await take.prepare();
    if (tap && take.audioCodec === null) {
      warnings.push('No sound: this browser encodes neither AAC nor Opus.');
    } else if (take.audioCodec === 'opus') {
      warnings.push('The sound is Opus (this browser has no AAC encoder): Safari may not play it.');
    }
    if (settings.seed !== null) {
      const reset = getGameDebug()?.reset;
      if (reset) await reset.call(getGameDebug(), settings.seed);
      else warnings.push('seed ignored: the game registers no reset(seed) (registerGameDebug).');
    }
    const onHidden = (): void => {
      if (document.hidden) warnings.push('The page was hidden during the take: the picture stood.');
    };
    document.addEventListener('visibilitychange', onHidden);
    this.undo.push(() => document.removeEventListener('visibilitychange', onHidden));

    await take.start();
    if (settings.bot) {
      const started = (await state.tools?.call('bot_start', {
        ...settings.bot,
        pace: 'realtime',
      })) as { ok: boolean; detail?: string } | undefined;
      if (!started?.ok) throw new Error(started?.detail ?? 'the page has no test tools');
      running.bot = pageBot() ?? null;
      this.undo.push(() => running.bot?.stop());
    }
    // Either may have happened while the take was being set up.
    if (this.disposed) throw new Error('The page is going away.');
    if (!this.mode) throw new Error('Record mode was switched off.');
    this.watch(running);
    this.setState('recording');
    return {
      ok: true,
      recording: settings.name,
      video: size,
      screen: `${screen.width}x${screen.height}`,
      fps: settings.fps,
      audio: tap !== null && take.audioCodec !== null,
      endsAfterSeconds: settings.maxSeconds,
      warnings,
    };
  }

  /**
   * What ends a take no frame ends: a broken encoder takes none, a paused game or a hidden page
   * paints none, and the sound would go on for ever.
   */
  private watch({ take, settings }: Running): void {
    const deadline = performance.now() + (settings.maxSeconds + TAIL_SECONDS) * 1000;
    const timer = setInterval(() => {
      if (take.error || performance.now() > deadline) void this.stop();
    }, WATCH_MS);
    this.undo.push(() => clearInterval(timer));
  }

  private onFrame(seconds: number): void {
    const { running } = this;
    if (!running) return;
    if (running.bot?.finished) running.endsAt = Math.min(running.endsAt, seconds + TAIL_SECONDS);
    if (seconds >= running.endsAt) void this.stop();
  }

  private async save(running: Running): Promise<SavedVideo> {
    const { take, settings, warnings } = running;
    const report = running.bot?.stop();
    const heard = running.tap?.running === true && take.audioCodec !== null;
    const finished = take.finish();
    this.release();
    const blob = await finished;
    const { seconds, frames, dropped } = take;
    if (dropped > (frames + dropped) * 0.05) {
      warnings.push(
        `${dropped} of ${frames + dropped} frames were late: try a lower quality or 30 fps.`
      );
    }
    const [width, height] = running.size.split('x').map(Number);
    return this.upload(settings.name, 'mp4', blob, {
      seconds,
      width,
      height,
      frames,
      dropped,
      fps: settings.fps,
      audio: heard,
      screen: settings.screen,
      orientation: settings.orientation,
      quality: settings.quality,
      format: settings.format,
      scene: this.context.state.scene,
      seed: settings.seed,
      ...(report
        ? {
            bot: {
              name: report.name,
              args: settings.bot?.args,
              ...(report.done ? { pass: report.done.pass, reason: report.done.reason } : {}),
              ...(report.error ? { error: report.error.message } : {}),
            },
          }
        : {}),
      warnings,
    });
  }

  private release(): void {
    this.running = null;
    for (const undo of this.undo.splice(0).reverse()) undo();
  }

  private setState(state: RecordState): void {
    this.state = state;
    this.onChange();
  }

  private async upload(
    name: string,
    type: 'mp4' | 'png',
    body: Blob,
    meta: Record<string, unknown>
  ): Promise<SavedVideo> {
    const query = new URLSearchParams({ name, type, meta: JSON.stringify(meta) });
    const saved = await this.request(`videos?${query}`, {
      method: 'PUT',
      headers: { 'X-Pix3': '1' },
      body,
    });
    return saved as SavedVideo;
  }

  private async fetchTake(file: string): Promise<Blob | null> {
    const url = this.urlOf(file);
    const response = url ? await fetch(url) : null;
    return response?.ok ? response.blob() : null;
  }

  private async request(path: string, init?: RequestInit): Promise<Record<string, unknown>> {
    if (!this.options.api) throw new Error('Record mode needs the plugin: pix3({ editor: true }).');
    const response = await fetch(this.options.api + path, init);
    const body = (await response.json()) as Record<string, unknown>;
    if (!response.ok) throw new Error(`the dev server refused: ${String(body.message)}`);
    return body;
  }
}
