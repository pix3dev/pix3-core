import { expect, it, vi } from 'vitest';

import { LocalizationService, setActiveLocalization, type AssetLoader } from '@pix3/runtime';

import { listen, readAgain } from './sound-lab';

it('hears every sound the game starts, once, and lets go of the game', () => {
  const playback = { stop: () => undefined };
  const play = vi.fn(() => playback);
  const audio = { play } as unknown as Parameters<typeof listen>[0] & object;
  const heard = listen(audio);
  const buffer = {} as AudioBuffer;
  expect(audio.play(buffer, { resourcePath: 'res://audio/tap.wav' })).toBe(playback);
  audio.play(buffer);
  expect(heard.take()).toEqual(['res://audio/tap.wav']);
  expect(heard.take()).toEqual([]);
  heard.stop();
  expect(audio.play).toBe(play);
});

it('a changed table is read by the running game, a sound by its loader', async () => {
  const reloadAudio = vi.fn(() => Promise.resolve());
  const voices = { hi: { file: 'res://hi.wav', seconds: 2 } };
  const table = { $meta: { name: 'English' }, strings: { hi: 'Hi.' }, voices };
  const readText = () => Promise.resolve(JSON.stringify(table));
  const assets = { reloadAudio, getResourceManager: () => ({ readText }) };
  const localization = new LocalizationService();
  setActiveLocalization(localization);
  try {
    await readAgain(assets as unknown as AssetLoader, 'locales/en.json');
    expect(localization.trVoice('hi')).toMatchObject({ file: 'res://hi.wav', seconds: 2 });
    expect(localization.tr('hi')).toBe('Hi.');
    expect(reloadAudio).not.toHaveBeenCalled();
    await readAgain(assets as unknown as AssetLoader, 'audio/hi.wav');
    expect(reloadAudio).toHaveBeenCalledWith('res://audio/hi.wav');
  } finally {
    setActiveLocalization(null);
  }
});
