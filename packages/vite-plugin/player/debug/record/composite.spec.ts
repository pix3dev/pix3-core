import { describe, expect, it, vi } from 'vitest';

import { PointerTrack, type PointerId } from './composite';

const game = { x: 0, y: 0, width: 780, height: 1688 };
const screen = { width: 390, height: 844 };

/** Fingers (circles) and cursors (arrows) a track draws at `after` ms from now. */
const setup = (kind: PointerId) => {
  const canvas = document.createElement('canvas');
  document.body.append(canvas);
  canvas.getBoundingClientRect = () => ({ left: 100, top: 0, width: 195, height: 422 }) as DOMRect;
  const track = new PointerTrack(canvas, kind);
  const send = (type: string, id: number, x: number, target: EventTarget = canvas): void => {
    target.dispatchEvent(
      new PointerEvent(type, { pointerId: id, clientX: x, clientY: 211, bubbles: true })
    );
  };
  const drawn = (after = 0): { x: number; y: number }[] => {
    const at: { x: number; y: number }[] = [];
    const g = {
      arc: (x: number, y: number) => at.push({ x, y }),
      translate: (x: number, y: number) => at.push({ x, y }),
      ...Object.fromEntries(
        ['save', 'restore', 'beginPath', 'closePath', 'fill', 'stroke', 'scale', 'lineTo'].map(
          name => [name, vi.fn()]
        )
      ),
    } as unknown as CanvasRenderingContext2D;
    track.draw(g, game, screen, performance.now() + after);
    return at;
  };
  return { track, send, drawn };
};

describe('PointerTrack', () => {
  it('a finger shows where the game was touched, on a canvas scaled to the window, and fades', () => {
    const { track, send, drawn } = setup('touch');
    send('pointermove', 1, 150);
    expect(drawn()).toEqual([]);
    send('pointerdown', 1, 197.5);
    expect(drawn()).toEqual([{ x: 390, y: 844 }]);
    send('pointermove', 1, 295);
    expect(drawn()).toEqual([{ x: 780, y: 844 }]);
    send('pointerup', 1, 295);
    expect(drawn(1000)).toEqual([]);
    track.dispose();
  });

  it('the debug panel’s own clicks are not the game’s', () => {
    const { track, send, drawn } = setup('touch');
    send('pointerdown', 1, 150, document.body);
    expect(drawn()).toEqual([]);
    track.dispose();
  });

  it('there is one arrow, however many pointers moved it', () => {
    const { track, send, drawn } = setup('arrow');
    for (const id of [1, 2, 3]) {
      send('pointerdown', id, 100 + id * 39);
      send('pointerup', id, 100 + id * 39);
    }
    expect(drawn(1000)).toHaveLength(1);
    track.dispose();
  });
});
