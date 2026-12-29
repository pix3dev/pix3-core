import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SubtitlesBehavior } from '../behaviors/SubtitlesBehavior';
import { Label2D } from '../nodes/2D/UI/Label2D';
import { LocalizationService } from './localization/LocalizationService';
import type { SceneService } from './SceneService';
import { SUBTITLES_STORAGE_KEY, SubtitlesApi, type Subtitle } from './SubtitlesApi';

let parent: HTMLElement;
let saved: Map<string, unknown>;
let localization: LocalizationService;
let subtitles: SubtitlesApi;

const box = () => parent.querySelector<HTMLElement>('[data-pix3="subtitles"]');
/** The words on the screen, '' when there are none. */
const words = () => (box() && box()?.style.display !== 'none' ? box()?.textContent : '');

beforeEach(() => {
  parent = document.createElement('div');
  const canvas = document.createElement('canvas');
  parent.append(canvas);
  document.body.append(parent);
  saved = new Map();
  localization = new LocalizationService();
  localization.configure({ defaultLocale: 'en', fallbackLocale: 'en', locales: ['en', 'ru'] });
  const voices = { a: { file: 'res://a.wav', seconds: 1 } };
  localization.setTable({
    locale: 'en',
    strings: { a: 'Hello', b: 'Unvoiced', 'cast.ann': 'Ann' },
    sprites: {},
    voices,
  });
  localization.setTable({ locale: 'ru', strings: { a: 'Привет', 'cast.ann': 'Аня' }, sprites: {} });
  subtitles = new SubtitlesApi({
    localization,
    storage: {
      get: (key: string, fallback: unknown) => saved.get(key) ?? fallback,
      set: (key: string, value: unknown) => saved.set(key, value),
    },
    getCanvas: () => canvas,
  } as unknown as SceneService);
});

afterEach(() => parent.remove());

describe('scene.subtitles', () => {
  it('shows a line with the name of who says it, and takes it off', () => {
    const hide = subtitles.show('a', 'ann');
    expect(words()).toBe('Ann: Hello');
    hide();
    hide();
    expect(words()).toBe('');
  });

  it('of two lines at once the newer is on the screen, then the older again', () => {
    subtitles.show('a');
    const hide = subtitles.show('b');
    expect(words()).toBe('Unvoiced');
    hide();
    expect(words()).toBe('Hello');
  });

  it('turned off by the player: kept, and only a line nobody recorded is still shown', () => {
    subtitles.show('a');
    subtitles.enabled = false;
    expect(saved.get(SUBTITLES_STORAGE_KEY)).toBe(false);
    expect(words()).toBe('');
    subtitles.show('b');
    expect(words()).toBe('Unvoiced');
  });

  it('follows the language while the line is said', async () => {
    subtitles.show('a', 'ann');
    await localization.setLocale('ru');
    expect(words()).toBe('Аня: Привет');
  });

  it('a view of the game takes the place of the box, until it is gone', () => {
    const seen: (Subtitle | null)[] = [];
    subtitles.show('a');
    const remove = subtitles.addView(subtitle => seen.push(subtitle));
    expect(words()).toBe('');
    expect(seen.map(subtitle => subtitle?.text)).toEqual(['Hello']);
    remove();
    expect(words()).toBe('Hello');
  });

  it('nothing is left of it after the scene', () => {
    subtitles.show('a');
    subtitles.clear();
    expect(box()).toBeNull();
    expect(subtitles.current).toBeNull();
  });
});

describe('core:Subtitles', () => {
  it('writes the line on its Label2D and hides it when nobody speaks', () => {
    const label = new Label2D({ id: 'l', name: 'Words' });
    const setText = vi.spyOn(label, 'setText').mockImplementation(() => undefined);
    const behavior = new SubtitlesBehavior('s', 'core:Subtitles');
    behavior.scene = { subtitles } as unknown as SceneService;
    label.addComponent(behavior);
    behavior.onStart();
    expect(label.visible).toBe(false);
    const hide = subtitles.show('a', 'ann');
    expect(setText).toHaveBeenLastCalledWith('Ann: Hello');
    expect([label.visible, words()]).toEqual([true, '']);
    hide();
    expect(label.visible).toBe(false);
  });
});
