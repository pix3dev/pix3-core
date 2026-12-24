import { expect, it, vi } from 'vitest';

import { listen } from './sound-lab';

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
