import type { SceneService } from './SceneService';

/** A line on the screen. */
export interface Subtitle {
  /** Its locale key. */
  readonly line: string;
  readonly text: string;
  /** Who says it, as the line names them; '' — nobody. */
  readonly speaker: string;
  /** The speaker's name in the current locale (`cast.<speaker>`), else {@link speaker}. */
  readonly speakerName: string;
}

export type SubtitleView = (subtitle: Subtitle | null) => void;

interface ShownLine {
  readonly line: string;
  readonly speaker: string;
}

/** Where the player's choice is kept in `scene.storage`. */
export const SUBTITLES_STORAGE_KEY = 'pix3.subtitles';

/**
 * `scene.subtitles`: the words of every spoken line. A clip's dialogue track shows its lines here by
 * itself, over the picture, with nothing to add to the scene; a view of the game's own
 * ({@link addView}, `core:Subtitles` on a `Label2D`) takes the place of the standard one.
 *
 * The player may turn subtitles off ({@link enabled}, kept in the save). A line without a recording
 * is shown all the same: its words are all there is of it.
 *
 * @example
 * this.scene.subtitles.enabled = checkbox.checked;
 */
export class SubtitlesApi {
  /** The lines being said, the newest last: it is the one shown. */
  private readonly lines: ShownLine[] = [];
  private readonly views = new Set<SubtitleView>();
  private box: HTMLDivElement | null = null;
  private stopListening: (() => void) | null = null;

  constructor(private readonly scene: SceneService) {}

  /** The player's choice; on until they turn it off. */
  get enabled(): boolean {
    return this.scene.storage.get<unknown>(SUBTITLES_STORAGE_KEY, true) !== false;
  }

  set enabled(on: boolean) {
    if (on === this.enabled) return;
    this.scene.storage.set(SUBTITLES_STORAGE_KEY, on);
    this.refresh();
  }

  /** What is on the screen now. */
  get current(): Subtitle | null {
    const shown = this.lines.at(-1);
    if (!shown) return null;
    const { line, speaker } = shown;
    const { localization } = this.scene;
    if (localization.trVoice(line) && !this.enabled) return null;
    const nameKey = `cast.${speaker}`;
    return {
      line,
      text: localization.tr(line),
      speaker,
      speakerName: speaker && localization.has(nameKey) ? localization.tr(nameKey) : speaker,
    };
  }

  /** Show a line (a locale key) until the returned function is called. */
  show(line: string, speaker = ''): () => void {
    const shown: ShownLine = { line, speaker };
    this.lines.push(shown);
    this.stopListening ??= this.scene.localization.onChange(() => this.refresh());
    this.refresh();
    return () => {
      const index = this.lines.indexOf(shown);
      if (index < 0) return;
      this.lines.splice(index, 1);
      this.refresh();
    };
  }

  /** Draw subtitles yourself, instead of the standard view; returns what gives it back. */
  addView(view: SubtitleView): () => void {
    this.views.add(view);
    this.refresh();
    return () => {
      if (!this.views.delete(view)) return;
      this.refresh();
    };
  }

  /** @internal The scene is over: nobody speaks. */
  clear(): void {
    this.lines.length = 0;
    this.stopListening?.();
    this.stopListening = null;
    this.refresh();
    this.box?.remove();
    this.box = null;
  }

  private refresh(): void {
    const subtitle = this.current;
    for (const view of this.views) view(subtitle);
    this.draw(this.views.size > 0 ? null : subtitle);
  }

  /** The standard view: a box over the canvas, over a fade to black too (voices in the dark). */
  private draw(subtitle: Subtitle | null): void {
    if (!subtitle) {
      if (this.box) this.box.style.display = 'none';
      return;
    }
    const box = (this.box ??= this.createBox());
    if (!box) return;
    const words = document.createElement('span');
    words.style.cssText =
      'background: rgba(0, 0, 0, 0.72); padding: 0.18em 0.5em; border-radius: 0.2em; box-decoration-break: clone; -webkit-box-decoration-break: clone';
    if (subtitle.speakerName) {
      const name = document.createElement('b');
      name.style.color = '#ffd76a';
      name.textContent = `${subtitle.speakerName}: `;
      words.append(name);
    }
    words.append(subtitle.text);
    box.replaceChildren(words);
    box.style.display = 'block';
  }

  private createBox(): HTMLDivElement | null {
    const parent = this.scene.getCanvas()?.parentElement;
    if (!parent) return null;
    if (getComputedStyle(parent).position === 'static') parent.style.position = 'relative';
    const box = document.createElement('div');
    box.dataset.pix3 = 'subtitles';
    box.style.cssText = [
      'position: absolute',
      'left: 6%',
      'right: 6%',
      'bottom: calc(12% + env(safe-area-inset-bottom, 0px))',
      'text-align: center',
      'font: 500 clamp(16px, 3.2vmin, 34px) / 1.5 system-ui, sans-serif',
      'color: #fff',
      'pointer-events: none',
      'z-index: 10001',
    ].join('; ');
    parent.appendChild(box);
    return box;
  }
}
