import { describe, expect, it } from 'vitest';

import { layoutTake, previewBitrate, screenSize, slotAt, videoBitrate } from './presets';

const page = { width: 900, height: 700 };
const ip14 = screenSize('ip14', 'portrait', page);

describe('layoutTake', () => {
  it('films a phone at its CSS layout, only the pixel ratio grows', () => {
    const { video, game, pixelRatio } = layoutTake(ip14, 'high', 'screen');
    expect(video).toEqual({ width: 784, height: 1696 });
    expect(game).toEqual({ x: 0, y: 0, width: 784, height: 1696 });
    expect(pixelRatio).toBeCloseTo(2, 1);
  });

  it('holds the longest side of each quality, in both orientations', () => {
    const tablet = screenSize('ipadp', 'landscape', page);
    expect(tablet).toEqual({ width: 1366, height: 1024 });
    for (const [quality, max] of [
      ['standard', 1280],
      ['high', 1920],
      ['best', 2560],
    ] as const) {
      expect(layoutTake(tablet, quality, 'screen').video.width).toBe(max);
      const { video } = layoutTake(ip14, quality, '16x9');
      expect(video.width / video.height).toBeCloseTo(16 / 9, 1);
      expect(video.width).toBeLessThanOrEqual(max);
    }
  });

  it('stands a game of another shape in the middle, whole and undistorted', () => {
    const { video, game, pixelRatio } = layoutTake(ip14, 'high', '16x9');
    expect(video).toEqual({ width: 1920, height: 1080 });
    expect(game.height).toBe(1080);
    expect(game.width / game.height).toBeCloseTo(ip14.width / ip14.height, 2);
    expect(game.x * 2 + game.width).toBeCloseTo(video.width, -1);
    expect(game.width / ip14.width).toBeCloseTo(pixelRatio, 1);
  });

  it('gives sides an H.264 encoder takes, whatever the window', () => {
    for (const width of [333, 501, 977]) {
      const { video } = layoutTake({ width, height: 700 }, 'high', 'screen');
      expect(video.width % 16).toBe(0);
      expect(video.height % 2).toBe(0);
    }
  });
});

it('bitrates stay within what JAM takes', () => {
  expect(videoBitrate({ width: 320, height: 240 }, 30)).toBe(2_000_000);
  expect(videoBitrate({ width: 2560, height: 1440 }, 60)).toBe(14_000_000);
  expect((previewBitrate(12) * 12) / 8).toBeLessThan(8 * 1024 * 1024);
});

describe('slotAt', () => {
  const slots = (hz: number, fps: number): number[] =>
    [...new Set(Array.from({ length: hz }, (_, i) => slotAt((i * 1000) / hz, fps)))].filter(
      slot => slot < fps
    );
  it('fills every frame of a second, at the screen rates there are', () => {
    for (const hz of [60, 120, 144]) {
      for (const fps of [30, 60]) expect(slots(hz, fps), `${hz} → ${fps}`).toHaveLength(fps);
    }
  });
  it('a frame a little early or late keeps its slot', () => {
    expect(slotAt(1000 - 4, 60)).toBe(60);
    expect(slotAt(1000 + 8, 60)).toBe(60);
  });
});
