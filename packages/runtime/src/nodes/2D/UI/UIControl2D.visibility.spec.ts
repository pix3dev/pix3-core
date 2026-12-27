import { describe, expect, it } from 'vitest';

import { Button2D } from './Button2D';
import { ScrollContainer2D } from './ScrollContainer2D';
import { Slider2D } from './Slider2D';
import { ColorRect2D } from '../ColorRect2D';
import { Group2D } from '../Group2D';
import { InputService } from '../../../core/InputService';

/**
 * Hiding a panel must make the controls inside it inert — on BOTH channels.
 *
 * This is a regression suite for a shipped bug, so it asserts the mechanism rather than the
 * symptom. Nothing upstream filters hidden nodes out of input: `NodeBase.tick` recurses into
 * invisible children on purpose (a hidden spawner or timer has to keep running) and three.js only
 * skips a hidden subtree when it *renders*. So a control that gates on `enabled` alone stays fully
 * live under a hidden overlay — which is how a swipe across a hidden end screen, parked over the
 * middle of the playfield, opened its menu button in the middle of a run.
 *
 * The hover assertions matter as much as the click ones: a hidden control that registers hover
 * makes `isPointerOverUI` claim the finger is over UI nobody can see, and every game that checks it
 * before acting on a tap then ignores a tap on empty screen.
 */

// Input 200x200 with no scene → the logical camera equals the input size, so screen (100,100) is
// world (0,0), where these nodes sit.
function createInput(): InputService {
  const input = new InputService();
  input.width = 200;
  input.height = 200;
  return input;
}

interface Rig {
  button: Button2D;
  panel: Group2D;
  input: InputService;
  seen: string[];
}

/** A button inside a panel, both at the origin, with every funnel signal recorded. */
function createRig(): Rig {
  const panel = new Group2D({ id: 'panel', name: 'Panel', width: 200, height: 200 });
  const button = new Button2D({ id: 'btn', name: 'Button', width: 80, height: 40 });
  panel.add(button);
  const input = createInput();
  button.input = input;
  const seen: string[] = [];
  const listener = {};
  for (const name of ['pointerdown', 'pressed', 'pointerup', 'released', 'click']) {
    button.connect(name, listener, () => seen.push(name));
  }
  return { button, panel, input, seen };
}

/** One press-and-release over the control's centre, the way a finger delivers it. */
function tapCentre(rig: Rig): void {
  rig.input.pointerPosition.set(100, 100);
  rig.button.tick(1 / 60);
  rig.input.isPointerDown = true;
  rig.button.tick(1 / 60);
  rig.input.isPointerDown = false;
  rig.button.tick(1 / 60);
}

describe('UIControl2D visibility gate', () => {
  it('clicks normally while the panel is visible', () => {
    const rig = createRig();

    tapCentre(rig);

    expect(rig.seen).toEqual(['pointerdown', 'pressed', 'pointerup', 'released', 'click']);
    expect(rig.button.isVisibleInTree()).toBe(true);
  });

  it('takes no input when the control itself is hidden', () => {
    const rig = createRig();
    rig.button.visible = false;

    tapCentre(rig);

    expect(rig.seen).toEqual([]);
    expect(rig.input.isHoveringUI).toBe(false);
  });

  it('takes no input when an ANCESTOR is hidden — the shipped bug', () => {
    const rig = createRig();
    // The control's own flag stays true: this is exactly the case a per-node `visible` check misses.
    rig.panel.visible = false;
    expect(rig.button.visible).toBe(true);
    expect(rig.button.isVisibleInTree()).toBe(false);

    tapCentre(rig);

    expect(rig.seen).toEqual([]);
    expect(rig.input.isHoveringUI).toBe(false);
  });

  it('takes no input where a clipping group cuts it away', () => {
    const rig = createRig();
    // The panel's rect ends at x = 60 of the world; the button spans -40…40 round 50.
    rig.panel.setSize(120, 200);
    rig.button.position.x = 50;
    const tapAt = (worldX: number): string[] => {
      rig.seen.length = 0;
      rig.input.pointerPosition.set(100 + worldX, 100);
      rig.input.isPointerDown = true;
      rig.button.tick(1 / 60);
      rig.input.isPointerDown = false;
      rig.button.tick(1 / 60);
      return [...rig.seen];
    };
    expect(tapAt(75)).toContain('click');

    rig.panel.clipChildren = true;
    expect(tapAt(75)).toEqual([]);
    expect(tapAt(30)).toContain('click');

    // A clip inside a clip: the inner one alone decides what is drawn, and what is pressed.
    const inner = new Group2D({ id: 'inner', width: 200, height: 200, clipChildren: true });
    rig.panel.add(inner);
    inner.add(rig.button);
    expect(tapAt(75)).toContain('click');

    // Not so in a list: what a card with a clip draws past the window lies under a header.
    const list = new ScrollContainer2D({ id: 'list', width: 120, height: 200 });
    list.add(inner);
    expect(tapAt(75)).toEqual([]);
    expect(tapAt(30)).toContain('click');
    rig.button.position.x = 75;
    expect(rig.button.invokeInteraction('click')).toBe(false);
  });

  it.each([
    ['clipping group', new Group2D({ id: 'window', width: 200, height: 100, clipChildren: true })],
    ['list', new ScrollContainer2D({ id: 'window', width: 200, height: 100 })],
  ])('a slider dragged by its interaction follows the point out of the %s', (_, window) => {
    const slider = new Slider2D({ id: 'slider', width: 180, value: 50 });
    slider.position.x = 40; // its last fifth is cut away
    window.add(slider);
    expect(slider.invokeInteraction('dragTo', { value: 100 })).toBe(true);
    expect([slider.value, slider.isDragging]).toEqual([100, false]);
    // There is its handle now: nothing to take hold of.
    expect(slider.invokeInteraction('dragTo', { value: 0 })).toBe(false);
    expect([slider.value, slider.isDragging]).toEqual([100, false]);
  });

  it('a wall takes the press only where a clipping group shows it', () => {
    const root = new Group2D({ id: 'root', width: 200, height: 200 });
    const rig = createRig();
    root.add(rig.button);
    const list = new Group2D({ id: 'list', width: 20, height: 200, clipChildren: true });
    const wall = new ColorRect2D({ id: 'row', width: 200, height: 200, blocksPointerInput: true });
    wall.input = rig.input;
    list.add(wall);
    root.add(list); // painted over the button
    tapCentre(rig);
    expect(rig.seen).toEqual([]);

    list.position.x = 90; // the wall still spans the button, cut away there
    rig.input.beginFrame();
    tapCentre(rig);
    expect(rig.seen).toContain('click');
  });

  it.each([
    ['a clipping group', new Group2D({ id: 'g', width: 200, height: 40, clipChildren: true })],
    ['a list', new ScrollContainer2D({ id: 'l', width: 200, height: 40 })],
  ])('a slider held inside %s follows the finger out of it', (_where, panel) => {
    const slider = new Slider2D({ id: 'volume', width: 100, height: 20, minValue: 0, maxValue: 1 });
    panel.add(slider);
    const input = createInput();
    slider.input = input;
    input.pointerPosition.set(100, 100);
    input.isPointerDown = true;
    slider.tick(1 / 60);
    input.pointerPosition.set(150, 180); // far below the panel's rect
    slider.tick(1 / 60);
    expect(slider.value).toBe(1);
  });

  it('comes back to life when the panel is shown again', () => {
    const rig = createRig();
    rig.panel.visible = false;
    tapCentre(rig);
    expect(rig.seen).toEqual([]);

    rig.panel.visible = true;
    tapCentre(rig);

    expect(rig.seen).toEqual(['pointerdown', 'pressed', 'pointerup', 'released', 'click']);
  });

  it('cancels a held press when the panel is hidden mid-gesture, and never clicks', () => {
    const rig = createRig();
    rig.input.pointerPosition.set(100, 100);
    rig.input.isPointerDown = true;
    rig.button.tick(1 / 60);
    expect(rig.seen).toEqual(['pointerdown', 'pressed']);

    rig.panel.visible = false;
    rig.button.tick(1 / 60);
    // The press is dropped through the cancel path, which emits nothing — the same silence a
    // control that gets disabled mid-press produces. What matters is the absence of `click`: the
    // player never saw the control they are supposedly finishing a gesture on.
    expect(rig.seen).toEqual(['pointerdown', 'pressed']);

    rig.input.isPointerDown = false;
    rig.button.tick(1 / 60);
    expect(rig.seen).not.toContain('click');
    expect(rig.seen).not.toContain('pointerup');
  });

  it('refuses a semantic invocation on a hidden control instead of reporting success', () => {
    const rig = createRig();
    rig.panel.visible = false;

    // The semantic channel bypasses exactly one premise — that a finger can reach the control on
    // screen. Whether it is on screen at all is a different claim, and it must fail honestly.
    expect(rig.button.invokeInteraction('click')).toBe(false);
    expect(rig.button.invokeInteraction('press')).toBe(false);
    expect(rig.button.invokeInteraction('hover')).toBe(false);
    expect(rig.seen).toEqual([]);

    rig.panel.visible = true;
    expect(rig.button.invokeInteraction('click')).toBe(true);
    expect(rig.seen).toContain('click');
  });
});
