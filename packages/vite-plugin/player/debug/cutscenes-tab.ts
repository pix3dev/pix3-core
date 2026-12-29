import type { CutsceneInfo, Cutscenes } from './cutscenes';
import { escapeHtml, section } from './markup';

/**
 * The overlay's Cutscenes tab: the clips of the live scene with their lines at the times they are
 * said, each a button to play from there; with Repeat, that line over and over.
 */
export class CutscenesTab {
  private shown = false;
  private repeat = false;

  constructor(
    private readonly cutscenes: Cutscenes,
    private readonly pane: HTMLElement
  ) {
    pane.innerHTML = `<div class="scene-bar draw"><label title="Play the picked line over and over"><input type="checkbox"> Repeat the line</label><button type="button" data-cutscene="stop">Stop</button><button type="button" data-cutscene="refresh" title="Read the live scene again">Refresh</button></div>
<div class="scene-count muted"></div>
<div class="cutscenes"></div>`;
    pane.querySelector('input')?.addEventListener('change', event => {
      this.repeat = (event.target as HTMLInputElement).checked;
    });
    pane.addEventListener('click', this.onClick);
  }

  show(shown: boolean): void {
    this.shown = shown;
    if (shown) this.refresh();
  }

  /** The line that is on, and the time (the overlay's text cadence). */
  render(): void {
    if (!this.shown) return;
    const status = this.cutscenes.status();
    this.message(status ? `${status.id} · ${status.time.toFixed(1)} s` : 'not playing');
    for (const row of this.pane.querySelectorAll<HTMLElement>('[data-start]')) {
      const { clip, start, end } = row.dataset;
      const on =
        !!status && status.id === clip && status.time >= Number(start) && status.time < Number(end);
      row.setAttribute('aria-pressed', String(on));
    }
  }

  private refresh(): void {
    const list = this.pane.querySelector('.cutscenes') as HTMLElement;
    list.innerHTML =
      this.cutscenes.list().map(renderClip).join('') ||
      '<div class="muted">The scene has no AnimationPlayer clips.</div>';
    this.render();
  }

  private readonly onClick = (event: Event): void => {
    const button = (event.target as Element).closest<HTMLElement>('[data-cutscene]');
    if (!button) return;
    const { cutscene: action, clip = '', start, end } = button.dataset;
    if (action === 'refresh') return this.refresh();
    if (action === 'stop') this.cutscenes.stop();
    else {
      const repeat = this.repeat;
      try {
        this.cutscenes.play(clip, {
          from: Number(start ?? 0),
          ...(repeat && end ? { to: Number(end) } : {}),
          repeat,
        });
      } catch (error) {
        // The scene changed since the list was read.
        this.refresh();
        return this.message(error instanceof Error ? error.message : String(error));
      }
    }
    this.render();
  };

  private message(text: string): void {
    (this.pane.querySelector('.scene-count') as HTMLElement).textContent = text;
  }
}

const renderClip = ({ id, node, clip, seconds, lines }: CutsceneInfo): string => {
  const of = `data-cutscene="play" data-clip="${escapeHtml(id)}"`;
  const rows = lines.map(
    ({ line, speaker, text, start, end }) =>
      `<button type="button" class="line" ${of} data-start="${start}" data-end="${end}" aria-pressed="false" title="${escapeHtml(line)}"><span class="muted">${start.toFixed(1)}</span><span>${escapeHtml(speaker ? `${speaker}: ${text}` : text)}</span></button>`
  );
  return section(
    `${node} / ${clip}`,
    `<button type="button" ${of}>Play, ${seconds.toFixed(1)} s</button>${rows.join('')}`
  );
};
