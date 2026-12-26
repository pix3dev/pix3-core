import { escapeHtml, section } from '../markup';
import {
  FORMATS,
  QUALITIES,
  SCREENS,
  type FormatId,
  type QualityId,
  type ScreenId,
} from './presets';
import type { RecordMode, SavedVideo } from './record-mode';

/**
 * The panel's Record tab: the developer's switch for the agent, and a Record button of their own
 * with the settings that matter by eye. Everything else is the agent's (`record.start`).
 */

const options = (entries: readonly (readonly [string, string])[], selected: string): string =>
  entries
    .map(
      ([value, label]) =>
        `<option value="${value}"${value === selected ? ' selected' : ''}>${escapeHtml(label)}</option>`
    )
    .join('');

const QUALITY_LABELS: Record<QualityId, string> = {
  standard: 'Standard, 1×',
  high: 'High, 2×',
  best: 'Best, 3×',
};
const FORMAT_LABELS: Record<FormatId, string> = {
  screen: 'As the screen',
  '16x9': '16:9',
  '9x16': '9:16',
  '1x1': '1:1',
};
const SHOWN = 6;

export class RecordTab {
  private shown = false;
  private message = '';
  private saved: readonly SavedVideo[] = [];

  constructor(
    private readonly record: RecordMode,
    private readonly pane: HTMLElement
  ) {
    const screens = Object.entries(SCREENS).map(
      ([id, screen]) => [id, screen?.label ?? 'This window'] as const
    );
    pane.innerHTML = `
<section><label class="switch"><input type="checkbox" data-record="mode"> Record mode</label>
<div class="muted">While it is on, an agent on this page may record the game: its picture and sound, nothing else on the screen.</div></section>
<div data-record="on" hidden>
  <section class="record-form">
    <label>Screen <select data-record="screen">${options(screens, 'ip14')}</select></label>
    <label>Quality <select data-record="quality">${options(
      Object.keys(QUALITIES).map(id => [id, QUALITY_LABELS[id as QualityId]] as const),
      'high'
    )}</select></label>
    <label>Format <select data-record="format">${options(
      Object.keys(FORMATS).map(id => [id, FORMAT_LABELS[id as FormatId]] as const),
      'screen'
    )}</select></label>
    <label class="switch"><input type="checkbox" data-record="audio" checked> Sound</label>
  </section>
  <section><button type="button" data-record="toggle">Record</button> <span class="muted" data-record="message"></span></section>
  <div data-record="takes"></div>
</div>`;
    this.input('mode').addEventListener('change', () => {
      record.setMode(this.input('mode').checked);
    });
    this.find('toggle').addEventListener('click', () => void this.toggle());
  }

  /** Shown: read the saved takes once; the state follows {@link RecordMode.onChange}. */
  show(shown: boolean): void {
    this.shown = shown;
    if (!shown) return;
    void this.readTakes();
    this.render();
  }

  render(): void {
    if (!this.shown) return;
    const { mode } = this.record;
    this.input('mode').checked = mode;
    this.find('on').hidden = !mode;
    if (!mode) return;
    void this.record.status().then(({ state }) => {
      const button = this.find('toggle') as HTMLButtonElement;
      button.textContent = state === 'recording' ? 'Stop' : 'Record';
      button.disabled = state === 'starting' || state === 'saving';
      this.find('message').textContent = state === 'saving' ? 'Saving…' : this.message;
    });
  }

  /** A take was saved. */
  async readTakes(): Promise<void> {
    const listed = await this.record.list();
    this.saved = 'videos' in listed ? listed.videos : [];
    this.find('takes').innerHTML = this.saved.length
      ? section('Takes', this.saved.slice(0, SHOWN).map(takeRow(this.record)).join(''))
      : '';
  }

  private async toggle(): Promise<void> {
    const { state } = await this.record.status();
    this.message = '';
    const result = await (state === 'recording'
      ? this.record.stop()
      : this.record.start({
          screen: this.select('screen').value as ScreenId,
          quality: this.select('quality').value as QualityId,
          format: this.select('format').value as FormatId,
          audio: this.input('audio').checked,
        }));
    if ('detail' in result) this.message = String(result.detail);
    this.render();
  }

  private find(name: string): HTMLElement {
    return this.pane.querySelector(`[data-record="${name}"]`) as HTMLElement;
  }
  private input(name: string): HTMLInputElement {
    return this.find(name) as HTMLInputElement;
  }
  private select(name: string): HTMLSelectElement {
    return this.find(name) as HTMLSelectElement;
  }
}

const takeRow =
  (record: RecordMode) =>
  (video: SavedVideo): string => {
    const seconds = typeof video.seconds === 'number' ? `${video.seconds.toFixed(1)} s · ` : '';
    const url = escapeHtml(record.urlOf(video.file) ?? '');
    return `<div class="row"><a href="${url}" target="_blank" title="${escapeHtml(video.path)}">${escapeHtml(video.file)}</a><span>${seconds}${(video.bytes / 1024 / 1024).toFixed(1)} MB</span></div>`;
  };
