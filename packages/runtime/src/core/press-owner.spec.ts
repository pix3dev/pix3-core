import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Vector2 } from 'three';

import { createHeadlessGame, type HeadlessGame } from '../testing/headless-game';
import { GestureTracker, type Gesture } from './gestures';
import type { InputService } from './InputService';
import { Script } from './ScriptComponent';
import { ResourceManager } from './ResourceManager';
import { AssetLoader } from './AssetLoader';
import { AudioService } from './AudioService';
import { SceneLoader } from './SceneLoader';
import { SceneSaver } from './SceneSaver';
import { ScriptRegistry } from './ScriptRegistry';
import { Node2D } from '../nodes/Node2D';
import { CanvasLayer2D } from '../nodes/2D/CanvasLayer2D';
import { ColorRect2D } from '../nodes/2D/ColorRect2D';
import { Group2D } from '../nodes/2D/Group2D';
import { Button2D, type Button2DProps } from '../nodes/2D/UI/Button2D';
import { Checkbox2D } from '../nodes/2D/UI/Checkbox2D';
import { InventorySlot2D } from '../nodes/2D/UI/InventorySlot2D';
import { Joystick2D, type Joystick2DProps } from '../nodes/2D/UI/Joystick2D';
import { Label2D } from '../nodes/2D/UI/Label2D';
import { ScrollContainer2D, type ScrollContainer2DProps } from '../nodes/2D/UI/ScrollContainer2D';
import { Slider2D, type Slider2DProps } from '../nodes/2D/UI/Slider2D';

/**
 * Who owns a press, through the real runner: settled once, before anything ticks, from what is
 * drawn on top where the finger came down. Every case here needs the whole frame: which node ticks
 * first must not matter.
 *
 * The screen is 200×200 and one input unit is one world unit: world (0, 0) is its centre, y up.
 */
const SIZE = 200;
const scene = `version: 1.0.0
root:
  - id: root
    type: Group2D
    properties: { width: ${SIZE}, height: ${SIZE} }
`;

/** What a board's script sees: it ticks before every control, being first in the tree. */
class BoardScript extends Script {
  gestures: Gesture[] = [];
  readonly over: Array<[type: string, over: boolean, any: boolean]> = [];
  onDown: (() => void) | null = null;
  private readonly tracker = new GestureTracker();

  constructor() {
    super('board-script', 'BoardScript');
  }

  override onUpdate(): void {
    const input = this.input!;
    for (const event of input.pointerEvents) {
      this.over.push([event.type, input.isPointerOverUI(event.pointerId), input.isHoveringUI]);
      if (event.type === 'down') this.onDown?.();
    }
    this.gestures.push(...this.tracker.update(input.pointerEvents, this.scene));
  }
}

let game: HeadlessGame;
let root: Group2D;
let board: BoardScript;
let input: InputService;

type PointerType = 'down' | 'move' | 'up' | 'cancel';
interface PointerOptions {
  id?: number;
  button?: number;
  mouse?: boolean;
}
const pointer = (
  type: PointerType,
  worldX: number,
  worldY: number,
  { id = 1, button = 0, mouse = false }: PointerOptions = {}
): void =>
  game.input({
    kind: 'pointer',
    type,
    id,
    x: (worldX + SIZE / 2) / SIZE,
    y: (SIZE / 2 - worldY) / SIZE,
    pointerType: mouse ? 'mouse' : 'touch',
    button,
    buttons: type === 'up' || type === 'cancel' ? 0 : 1,
  });
const frame = (frames = 1): void => void game.runner.stepFrames(frames);
/** Pointer event and the frame that reads it. */
const act = (type: PointerType, x: number, y: number, options?: PointerOptions): void => {
  pointer(type, x, y, options);
  frame();
};
const wheel = (dy: number): void =>
  game.input({
    kind: 'wheel',
    dx: 0,
    dy,
    ctrl: false,
    meta: false,
    shift: false,
    alt: false,
  });

const add = <T extends Node2D>(node: T, x = 0, y = 0, parent: Node2D = root): T => {
  node.position.set(x, y, 0);
  parent.adoptChild(node);
  return node;
};
let nextId = 0;
const id = (): string => `n${(nextId += 1)}`;

interface Pressable {
  connect(signal: string, owner: object, handler: () => void): unknown;
}
const signalsOf = (node: Pressable): string[] => {
  const seen: string[] = [];
  for (const name of ['pressed', 'released', 'click'])
    node.connect(name, {}, () => seen.push(name));
  return seen;
};
const button = (props: Partial<Button2DProps> = {}): Button2D =>
  new Button2D({ id: id(), width: 60, height: 40, ...props });
const wall = (width = SIZE, height = SIZE): ColorRect2D =>
  new ColorRect2D({ id: id(), width, height, blocksPointerInput: true });
const slider = (props: Partial<Slider2DProps> = {}): Slider2D =>
  new Slider2D({ id: id(), width: 100, height: 20, value: 0, ...props });
const stick = (props: Partial<Joystick2DProps> = {}): Joystick2D =>
  new Joystick2D({ id: id(), radius: 30, ...props });
/** A 120×120 window over 320 of content: 100 to scroll. */
const list = (props: Partial<ScrollContainer2DProps> = {}): ScrollContainer2D => {
  const container = new ScrollContainer2D({ id: id(), width: 120, height: 120, ...props });
  container.adoptChild(new Group2D({ id: id(), width: 120, height: 320 }));
  return container;
};
const contentOf = (container: ScrollContainer2D): Node2D => container.getContentNode()!;

beforeEach(async () => {
  game = await createHeadlessGame({
    files: { 'scenes/main.pix3scene': scene },
    viewport: { width: SIZE, height: SIZE },
  });
  await game.start('scenes/main.pix3scene');
  root = game.getNode('root') as Group2D;
  input = root.input!;
  board = new BoardScript();
  add(new Group2D({ id: 'board', width: SIZE, height: SIZE })).addComponent(board);
  frame();
});

afterEach(() => game.dispose());

describe('a press is settled before anything ticks', () => {
  const targets: Array<[string, () => Node2D]> = [
    ['a button', button],
    ['a wall', wall],
    ['a list', list],
    ['a fixed stick', stick],
  ];

  it.each(targets)('%s counts from the down frame to the up frame', (_name, make) => {
    add(make());
    // Fixed steps (physics, ECS) run before every script of the frame.
    const inFixed: boolean[] = [];
    const { ecsService } = game.runner as unknown as { ecsService: { fixedUpdate(): void } };
    vi.spyOn(ecsService, 'fixedUpdate').mockImplementation(
      () => void inFixed.push(input.isPointerOverUI(1))
    );
    act('down', 5, 5);
    frame();
    act('up', 5, 5);
    expect(board.over).toEqual([
      ['down', true, true],
      ['up', true, true],
    ]);
    expect(inFixed).toEqual([true, true, true]);
  });

  it.each(targets)('%s keeps a held tap, a flash and a swipe from the board', (_name, make) => {
    const node = add(make());
    act('down', 5, 5);
    act('up', 5, 5);
    pointer('down', 5, 5);
    act('up', 5, 5);
    act('down', 5, 5);
    act('move', 5, 55);
    act('up', 5, 55);
    expect(board.gestures).toEqual([]);

    node.visible = false;
    act('down', 5, 5);
    act('up', 5, 5);
    expect(board.gestures.map(gesture => gesture.type)).toEqual(['tap']);
  });

  it('a board drag is the board’s all the way, across a button too', () => {
    const pressed = signalsOf(add(button()));
    act('down', -80, 0);
    act('move', 0, 0);
    act('move', 80, 0);
    expect(board.over.every(([, over, any]) => !over && !any)).toBe(true);
    expect(board.gestures.map(gesture => gesture.type)).toEqual(['swipe']);
    expect(pressed).toEqual([]);
  });

  it('a script that opens or closes a panel on the down does not change whose press it is', () => {
    const panel = add(button());
    const pressed = signalsOf(panel);
    board.onDown = () => (panel.visible = !panel.visible);
    act('down', 0, 0); // closes it: the press was the panel's
    act('up', 0, 0);
    expect(board.gestures).toEqual([]);
    act('down', 0, 0); // opens it: the press was the board's
    frame(2);
    act('up', 0, 0);
    expect(board.gestures.map(gesture => gesture.type)).toEqual(['tap']);
    expect(pressed).toEqual([]);
  });

  it('asks the tree as a press begins, and not at all while it is held or in an idle frame', () => {
    add(list());
    add(button(), 70, 70);
    const pick = vi.spyOn(Node2D, 'pressTargetIn');
    act('move', 0, 0, { mouse: true }); // rests over the list
    frame(5);
    expect(pick).not.toHaveBeenCalled();
    act('down', 0, 0, { mouse: true });
    frame(5);
    // Whose it is, and what is on top as the list takes it.
    expect(pick).toHaveBeenCalledTimes(2);
    expect(input.isHoveringUI).toBe(true);
    pick.mockRestore();
  });

  it('a board tap stays one when the same mouse is down on a button before the next frame', () => {
    add(button());
    act('down', -80, 0, { mouse: true });
    pointer('up', -80, 0, { mouse: true });
    act('down', 0, 0, { mouse: true });
    act('up', 0, 0, { mouse: true });
    expect(board.gestures).toMatchObject([{ type: 'tap', at: { x: -80, y: 0 } }]);
  });

  it('a mouse that moves on after the release is over nothing, and the press is forgotten', () => {
    add(button());
    act('down', 0, 0, { mouse: true });
    pointer('up', 0, 0, { mouse: true });
    act('move', -40, 0, { mouse: true });
    expect(input.isPointerOverUI(1)).toBe(true);
    act('move', -80, 0, { mouse: true });
    expect(input.pointerEvents).toEqual([]);
    expect(input.isPointerOverUI(1)).toBe(false);
    expect(input.isHoveringUI).toBe(false);
  });

  it('answers isHoveringUI for a resting mouse, walls and lists included', () => {
    add(list(), 0, 0);
    act('move', 0, 0, { mouse: true });
    expect(input.isHoveringUI).toBe(true);
    act('move', 90, 90, { mouse: true });
    expect(input.isHoveringUI).toBe(false);
  });

  it('reports a hit test that throws, and the game goes on', () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const broken = add(button());
    broken.isPointInBounds = () => {
      throw new Error('no bounds');
    };
    act('down', 0, 0);
    expect(errors).toHaveBeenCalled();
    broken.visible = false;
    act('up', 0, 0);
    const pressed = signalsOf(add(button()));
    act('down', 0, 0);
    expect(pressed).toEqual(['pressed']);
    errors.mockRestore();
  });
});

describe('who is on top', () => {
  const press = (node: Node2D): boolean => {
    act('down', 0, 0);
    act('up', 0, 0);
    return seen.get(node)!.includes('pressed');
  };
  const seen = new Map<Node2D, string[]>();
  const watched = (node: Button2D): Button2D => {
    seen.set(node, signalsOf(node));
    return node;
  };

  it('the overlay band, then z, then the tree', () => {
    const first = add(watched(button()));
    const second = add(watched(button()));
    expect(press(first)).toBe(false);
    expect(seen.get(second)).toContain('pressed');
    first.zIndex = 1;
    expect(press(first)).toBe(true);
    const layer = add(new CanvasLayer2D({ id: id() }));
    const inBand = add(watched(button({ zIndex: -5 })), 0, 0, layer);
    seen.get(first)!.length = 0;
    expect(press(inBand)).toBe(true);
    expect(seen.get(first)).toEqual([]);
  });

  it('a row stands in its list whatever its z; a list covers what is drawn before it', () => {
    const under = add(watched(button()));
    const container = add(list());
    expect(press(under)).toBe(false);
    under.visible = false;
    const row = add(watched(button({ zIndex: -1 })), 0, 0, contentOf(container));
    expect(press(row)).toBe(true);
    under.visible = true;
    container.visible = false;
    expect(press(under)).toBe(true);
  });

  it('a row goes before its list, over what the list covers, whatever the three z are', () => {
    const under = add(watched(button()));
    const container = add(list({ zIndex: 1 }));
    const lower = add(watched(button({ zIndex: -3 })), 0, 0, contentOf(container));
    expect(press(lower)).toBe(true);
    const row = add(watched(button({ zIndex: -2 })), 0, 0, contentOf(container));
    add(watched(button({ zIndex: -4 })), 0, 0, contentOf(container));
    expect(press(row)).toBe(true);
    expect(seen.get(under)).toEqual([]);
    under.zIndex = 2;
    expect(press(under)).toBe(true);
  });

  it('a wall over a list stops it; a wall that is a row of it scrolls with it', () => {
    const container = add(list({ inertiaEnabled: false }));
    const drag = (): number => {
      act('down', 0, 0);
      act('move', 0, 10);
      act('move', 0, 30);
      act('up', 0, 30);
      return container.scrollY;
    };
    const over = add(wall());
    expect(drag()).toBe(0);
    wheel(30);
    frame();
    expect(container.scrollY).toBe(0);
    over.visible = false;
    add(wall(120, 320), 0, 0, contentOf(container));
    expect(drag()).toBeCloseTo(20, 5);
  });
});

describe('a control takes a press that began on it', () => {
  it('a drag let go over a button does not click it; off and back presses again', () => {
    const pressed = signalsOf(add(button()));
    act('down', -80, 0);
    act('move', 0, 0);
    act('up', 0, 0);
    expect(pressed).toEqual([]);

    act('down', 0, 0);
    act('move', 80, 0);
    expect(pressed).toEqual(['pressed']);
    act('move', 0, 0);
    act('up', 0, 0);
    expect(pressed).toEqual(['pressed', 'pressed', 'released', 'click']);
  });

  it('a menu that comes up under a held finger waits for the next press', () => {
    const menu = button();
    const pressed = signalsOf(menu);
    act('down', 0, 0);
    add(menu);
    frame(3);
    act('up', 0, 0);
    expect(pressed).toEqual([]);
    act('down', 0, 0);
    act('up', 0, 0);
    expect(pressed).toEqual(['pressed', 'released', 'click']);
  });

  it.each([1, 2])('mouse button %i presses nothing, hovers, and stays in the events', which => {
    const node = add(button());
    const pressed = signalsOf(node);
    const hovered = vi.fn();
    node.onHoverEnter = hovered;
    const container = add(list({ inertiaEnabled: false }), 0, -140);
    const pad = add(stick(), 0, 80);
    const mouse = { mouse: true, button: which };
    act('down', 0, 0, mouse);
    expect(input.pointerEvents.map(event => event.button)).toEqual([which]);
    expect(input.isPointerOverUI(1)).toBe(true);
    expect(hovered).toHaveBeenCalledTimes(1);
    act('up', 0, 0, mouse);
    act('down', 0, 80, mouse);
    act('move', 30, 80, mouse);
    expect(input.getAxis('Horizontal')).toBe(0);
    act('up', 30, 80, mouse);
    act('down', 0, -95, mouse);
    act('move', 0, -50, mouse);
    act('move', 0, -40, mouse);
    act('up', 0, -40, mouse);
    expect(container.scrollY).toBe(0);
    expect(pressed).toEqual([]);
    expect(pad.visible).toBe(true);
  });

  it('a slider keeps its drag over the backdrop of its own window', () => {
    add(wall());
    const volume = add(slider());
    act('down', 0, 0);
    act('move', 40, 60);
    expect(volume.value).toBeCloseTo(90, 5);
    act('up', 40, 60);
    expect(volume.isDragging).toBe(false);
  });

  it('a click and the next press in one frame are two presses', () => {
    const pressed = signalsOf(add(button()));
    act('down', 0, 0, { mouse: true });
    pointer('up', 0, 0, { mouse: true });
    act('down', 0, 0, { mouse: true });
    expect(pressed).toEqual(['pressed', 'released', 'click', 'pressed']);
    act('up', 0, 0, { mouse: true });
    expect(pressed.filter(name => name === 'click')).toHaveLength(2);
  });

  it('a slider does not follow a press that begins elsewhere under the same id', () => {
    const volume = add(slider());
    act('down', 0, 0, { mouse: true });
    pointer('up', 0, 0, { mouse: true });
    act('down', 40, 80, { mouse: true });
    frame();
    expect(volume.value).toBeCloseTo(50, 5);
    expect(volume.isDragging).toBe(false);
  });

  /** Hold `node`, take it out, and put it back under a press that began on the board. */
  const putBackUnderABoardPress = (node: Node2D, parent: Node2D = root): void => {
    act('down', 0, 0, { mouse: true });
    act('move', 0, 10, { mouse: true });
    act('move', 0, 20, { mouse: true });
    parent.disownChild(node);
    act('up', 0, 20, { mouse: true });
    act('down', 0, 80, { mouse: true });
    parent.adoptChild(node);
  };

  it('a button put back under another held press, or on its up, does not click', () => {
    const menu = add(button({ height: 60 }));
    const pressed = signalsOf(menu);
    putBackUnderABoardPress(menu);
    act('move', 0, 0, { mouse: true });
    act('up', 0, 0, { mouse: true });
    expect(pressed).toEqual(['pressed']);

    act('down', 0, 0, { mouse: true });
    root.disownChild(menu);
    act('up', 0, 0, { mouse: true });
    act('down', 0, 0, { mouse: true });
    root.adoptChild(menu);
    act('up', 0, 0, { mouse: true });
    expect(pressed).toEqual(['pressed', 'pressed']);
  });

  it('a slider, a list and a stick put back do not follow another press', () => {
    const volume = add(slider({ height: 60 }));
    putBackUnderABoardPress(volume);
    act('move', 40, 80, { mouse: true });
    expect(volume.value).toBeCloseTo(50, 5);
    expect(volume.isDragging).toBe(false);
    act('up', 40, 80, { mouse: true });
    volume.visible = false;

    const container = add(list({ inertiaEnabled: false }));
    putBackUnderABoardPress(container);
    const at = container.scrollY;
    act('move', 0, 40, { mouse: true });
    act('move', 0, 0, { mouse: true });
    expect(container.scrollY).toBe(at);
    act('up', 0, 0, { mouse: true });
    container.visible = false;

    const pad = add(stick());
    putBackUnderABoardPress(pad);
    act('move', 30, 0, { mouse: true });
    expect(input.getAxis('Horizontal')).toBe(0);
  });

  it('a disabled button lets the press through to what is below it', () => {
    const below = signalsOf(add(button()));
    add(button({ enabled: false }));
    act('down', 0, 0);
    expect(below).toEqual(['pressed']);
  });
});

describe('slideInPress', () => {
  const pad = (x: number, props: Partial<Button2DProps> = {}): string[] =>
    signalsOf(add(button({ width: 40, slideInPress: true, ...props }), x, 0));

  it('takes a finger from the free board and hands it to its neighbour and back', () => {
    const left = pad(-20);
    const right = pad(20);
    act('down', -20, 80);
    act('move', -20, 0);
    expect([left, right]).toEqual([['pressed'], []]);
    act('move', 20, 0);
    expect([left, right]).toEqual([['pressed'], ['pressed']]);
    act('move', -20, 0);
    act('up', -20, 0);
    expect(left).toEqual(['pressed', 'pressed', 'released', 'click']);
    // Whose the press was at the start does not change.
    expect(board.over.every(([, over]) => !over)).toBe(true);
  });

  it.each([false, true])(
    'a key that shrinks when pressed keeps a still finger from the key under it (added last: %s)',
    underLast => {
      const under = button({ width: 100, slideInPress: true });
      const key = button({ slideInPress: true, zIndex: 1 });
      for (const node of underLast ? [key, under] : [under, key]) add(node);
      const white = signalsOf(under);
      const black = signalsOf(key);
      key.onPressed = () => key.scale.setScalar(0.8);
      key.onReleased = () => key.scale.setScalar(1);
      act('down', 29, 0);
      frame(6);
      act('up', 29, 0);
      expect([black, white]).toEqual([['pressed', 'released', 'click'], []]);
      act('down', 29, 0);
      act('move', 40, 0);
      frame(3);
      expect(white).toEqual(['pressed']);
    }
  );

  const origins: Array<[string, () => Node2D]> = [
    ['a wall', () => wall(40, 40)],
    ['a list', () => list({ width: 40, height: 40 })],
    ['a plain button', () => button({ width: 40 })],
    ['a slider', () => slider({ width: 40 })],
    ['a fixed stick', () => stick({ radius: 20 })],
  ];
  it.each(origins)('takes nothing from %s', (_name, make) => {
    const pressed = pad(0);
    add(make(), 0, 70);
    act('down', 0, 70);
    act('move', 0, 0);
    act('up', 0, 0);
    expect(pressed).toEqual([]);
  });

  it('takes nothing from a floating stick, and a fixed one may take a thumb that lands beside it', () => {
    const pressed = pad(0);
    const floating = add(stick({ floating: true }));
    act('down', -70, 0);
    act('move', 0, 0);
    expect(pressed).toEqual([]);
    expect(input.getAxis('Horizontal')).toBeCloseTo(1, 5);
    act('up', 0, 0);
    floating.visible = false;

    add(stick({ slideInPress: true, axisHorizontal: 'Aim' }), 0, -60);
    act('down', -60, -60);
    act('move', -10, -60);
    act('move', 30, -60);
    expect(input.getAxis('Aim')).toBeCloseTo(1, 5);
  });

  it('survives a save and a load', async () => {
    const nodes = [
      button({ slideInPress: true }),
      button(),
      stick({ slideInPress: true }),
      stick(),
    ];
    const off = button({ slideInPress: true, properties: { slideInPress: true } });
    off.slideInPress = false;
    nodes.push(off);
    const yaml = new SceneSaver().serializeScene({
      version: '1.0.0',
      metadata: {},
      rootNodes: nodes,
      nodeMap: new Map(nodes.map(node => [node.nodeId, node])),
    });
    const resources = new ResourceManager('/');
    const loader = new SceneLoader(
      new AssetLoader(resources, new AudioService()),
      new ScriptRegistry(),
      resources
    );
    const graph = await loader.parseScene(yaml, { filePath: 'res://scenes/pad.pix3scene' });
    expect(graph.rootNodes.map(node => (node as Button2D | Joystick2D).slideInPress)).toEqual([
      true,
      false,
      true,
      false,
      false,
    ]);
    expect(yaml.match(/slideInPress/g)).toHaveLength(2);
  });
});

describe('lists and sticks', () => {
  const dragUp = (travel = 40): void => {
    act('down', 0, 0);
    act('move', 0, 10);
    act('move', 0, 10 + travel);
  };

  it('a hidden list takes no finger, no wheel and no scripted scroll', () => {
    const shop = add(new Group2D({ id: id() }));
    const container = add(list(), 0, 0, shop);
    shop.visible = false;
    dragUp();
    wheel(50);
    act('up', 0, 50);
    expect(container.scrollY).toBe(0);
    expect(container.invokeInteraction('scrollBy', { delta: 30 })).toBe(false);
    expect(container.hasActivePointerCapture()).toBe(false);
  });

  it('a list hidden in mid-drag drops it and stands still when shown again', () => {
    const container = add(list());
    dragUp();
    const at = container.scrollY;
    expect(at).toBeGreaterThan(0);
    container.visible = false;
    act('move', 0, -60);
    expect(container.hasActivePointerCapture()).toBe(false);
    act('up', 0, -60);
    container.visible = true;
    frame(10);
    expect(container.scrollY).toBe(at);
  });

  it('a drag that began before the wall runs on', () => {
    const container = add(list());
    dragUp(20);
    add(wall());
    act('move', 0, 50);
    expect(container.scrollY).toBeCloseTo(40, 5);
  });

  it('a second finger on a row in the frame the first ends its scroll presses the row', () => {
    const container = add(list({ inertiaEnabled: false }));
    const row = signalsOf(add(button(), 0, -40, contentOf(container)));
    dragUp(40);
    expect(container.hasActivePointerCapture()).toBe(true);
    pointer('up', 0, 50);
    act('down', 0, 0, { id: 2 });
    expect(row.at(-1)).toBe('pressed');
    act('up', 0, 0, { id: 2 });
    expect(row.at(-1)).toBe('click');
  });

  it('a hidden or walled fixed stick moves no axis; hidden in mid-drag it lets go', () => {
    const pad = add(stick());
    const cover = add(wall());
    const push = (): number => {
      act('down', 0, 0);
      act('move', 30, 0);
      return input.getAxis('Horizontal');
    };
    expect(push()).toBe(0);
    act('up', 30, 0);
    cover.visible = false;
    expect(push()).toBeCloseTo(1, 5);
    pad.visible = false;
    frame();
    expect(input.getAxis('Horizontal')).toBe(0);
    expect(pad.invokeInteraction('setStick', { dir: 'left' })).toBe(false);
    act('up', 30, 0);
    expect(push()).toBe(0);
  });

  it('a floating stick keeps off a button, a wall and a hidden state, whoever ticks first', () => {
    const floating = add(stick({ floating: true }), -50, -50);
    const fire = add(button(), 50, 0);
    act('down', 50, 0);
    act('move', 80, 0);
    expect(input.getAxis('Horizontal')).toBe(0);
    act('up', 80, 0);
    fire.visible = false;
    floating.visible = false;
    act('down', 50, 0);
    act('move', 80, 0);
    expect(input.getAxis('Horizontal')).toBe(0);
    act('up', 80, 0);
    floating.visible = true;
    const cover = add(wall());
    act('down', 50, 0);
    act('move', 80, 0);
    expect(input.getAxis('Horizontal')).toBe(0);
    act('up', 80, 0);
    cover.visible = false;
    act('down', 50, 0);
    act('move', 80, 0);
    expect(input.getAxis('Horizontal')).toBeCloseTo(1, 5);
    expect(input.isPointerOverUI(1)).toBe(false);
  });

  it.each([
    ['a slider', slider, (node: Node2D) => (node as Slider2D).value],
    ['a list', list, (node: Node2D) => (node as ScrollContainer2D).scrollY],
    ['a fixed stick', stick, () => input.getAxis('Horizontal')],
  ])('%s that let go of a press does not take it back under a wall', (_name, make, valueOf) => {
    const node = add<Node2D>(make());
    const read = (): number => valueOf(node);
    act('down', 0, 0);
    node.visible = false;
    frame();
    const at = read();
    const cover = add(wall());
    node.visible = true;
    act('move', 20, 10);
    act('move', 30, 30);
    act('move', 20, 50);
    expect(read()).toBe(at);
    // The wall gone, the press is still its own.
    cover.visible = false;
    act('move', 20, 0);
    act('move', 30, 30);
    act('move', 20, 50);
    expect(read()).not.toBe(at);
  });

  it('a thumb that leaves the base in its first frame has the stick', () => {
    add(stick());
    pointer('down', 20, 0);
    act('move', 60, 0);
    frame();
    expect(input.getAxis('Horizontal')).toBeCloseTo(1, 5);
  });

  it('a floating stick takes the next press in the frame the last one ends', () => {
    add(stick({ floating: true }));
    for (const next of [1, 2]) {
      act('down', 0, 0);
      act('move', 30, 0);
      pointer('up', 30, 0);
      act('down', -50, 0, { id: next });
      expect(input.getAxis('Horizontal')).toBe(0);
      act('move', -80, 0, { id: next });
      expect(input.getAxis('Horizontal')).toBeCloseTo(-1, 5);
      act('up', -80, 0, { id: next });
    }
  });

  it('a stick taken out or left behind with its scene lets go of its axes', async () => {
    const hud = add(new Group2D({ id: id() }));
    add(stick(), 0, 0, hud);
    const push = (): void => {
      act('down', 0, 0);
      act('move', 30, 0);
      frame(3);
      expect(input.getAxis('Horizontal')).toBeCloseTo(1, 5);
    };
    push();
    root.disownChild(hud);
    frame(2);
    expect(input.getAxis('Horizontal')).toBe(0);
    act('up', 30, 0);
    root.adoptChild(hud);
    push();
    await game.scene.changeScene('scenes/main.pix3scene');
    frame(2);
    expect(input.getAxis('Horizontal')).toBe(0);
    // What a script sets stays.
    input.setAxis('Horizontal', 0.5);
    frame(3);
    expect(input.getAxis('Horizontal')).toBe(0.5);
  });

  it('a slide-in stick asks the tree only about a finger on its base', () => {
    add(stick({ slideInPress: true }));
    act('down', 80, 80);
    const pick = vi.spyOn(Node2D, 'pressTargetIn');
    frame(10);
    expect(pick).not.toHaveBeenCalled();
    pick.mockRestore();
  });

  it('one finger summons one of two floating sticks', () => {
    add(stick({ floating: true, axisHorizontal: 'A' }));
    add(stick({ floating: true, axisHorizontal: 'B' }));
    act('down', 0, 0);
    act('down', 50, 50, { id: 2 });
    act('move', 30, 0);
    expect(input.getAxis('A')).toBeCloseTo(1, 5);
    expect(input.getAxis('B')).toBe(0);
    act('move', 20, 50, { id: 2 });
    expect(input.getAxis('B')).toBeCloseTo(-1, 5);
  });
});

describe('a press area is the picture', () => {
  /** A group that carries the transform: the control itself is authored at its own size. */
  const scaled = (x: number, y = x, degrees = 0): Group2D => {
    const group = add(new Group2D({ id: id() }), 10, -10);
    group.scale.set(x, y, 1);
    group.rotation.z = (degrees * Math.PI) / 180;
    return group;
  };
  type Control = Node2D & { isPointInBounds(point: Vector2): boolean };
  // Each with the point of its own right edge.
  const controls: Array<[string, () => Control, number, number]> = [
    ['Button2D', () => button(), 30, 20],
    ['Slider2D', () => slider({ width: 60, height: 40 }), 30, 20],
    ['Checkbox2D', () => new Checkbox2D({ id: id(), size: 40 }), 20, 20],
    ['InventorySlot2D', () => new InventorySlot2D({ id: id(), width: 60, height: 40 }), 30, 20],
    ['Label2D', () => new Label2D({ id: id(), label: 'x', width: 60, height: 40 }), 30, 20],
  ];
  const transforms: Array<[string, number, number, number]> = [
    ['×2', 2, 2, 0],
    ['×0.7', 0.7, 0.7, 0],
    ['90°', 1, 1, 90],
    ['2×0.5 at 30°', 2, 0.5, 30],
  ];

  describe.each(controls)('%s', (_name, make, halfWidth, halfHeight) => {
    it.each(transforms)('at %s', (_case, x, y, degrees) => {
      const group = scaled(x, y, degrees);
      const control = add(make(), 0, 0, group);
      const inside = (ownX: number, ownY: number): boolean => {
        group.updateWorldMatrix(true, true);
        const world = group.localToWorld(control.position.clone().set(ownX, ownY, 0));
        return control.isPointInBounds(new Vector2(world.x, world.y));
      };
      for (const side of [-1, 1]) {
        expect(inside(side * (halfWidth - 1), 0)).toBe(true);
        expect(inside(side * (halfWidth + 1), 0)).toBe(false);
        expect(inside(0, side * (halfHeight - 1))).toBe(true);
        expect(inside(0, side * (halfHeight + 1))).toBe(false);
      }
    });

    it('at 0 answers to nothing', () => {
      const control = add(make(), 0, 0, scaled(0));
      expect(control.isPointInBounds(new Vector2(10, -10))).toBe(false);
    });
  });

  it('a button popping in takes what is drawn of it in that frame', () => {
    const node = add(button());
    const pressed = signalsOf(node);
    node.scale.setScalar(0);
    act('down', 0, 0);
    act('up', 0, 0);
    expect(pressed).toEqual([]);
    expect(node.invokeInteraction('click')).toBe(false);
    node.scale.setScalar(0.5);
    act('down', 25, 0);
    act('up', 25, 0);
    expect(pressed).toEqual([]);
    act('down', 10, 0);
    act('up', 10, 0);
    expect(pressed).toEqual(['pressed', 'released', 'click']);
  });

  it('a button that shrinks when pressed keeps a finger at its edge', () => {
    const node = add(button());
    const pressed = signalsOf(node);
    node.onPressed = () => node.scale.setScalar(0.8);
    node.onReleased = () => node.scale.setScalar(1);
    act('down', 29, 0);
    frame(3);
    act('up', 29, 0);
    expect(pressed).toEqual(['pressed', 'released', 'click']);
  });

  it('a second finger beside a button that shrank gets what is drawn there', () => {
    const below = signalsOf(add(button({ width: 100 })));
    const node = add(button());
    const pressed = signalsOf(node);
    node.onPressed = () => node.scale.setScalar(0.5);
    act('down', 29, 0);
    act('down', -25, 0, { id: 2 });
    expect(below).toEqual(['pressed']);
    act('up', -25, 0, { id: 2 });
    act('up', 29, 0);
    expect(pressed).toEqual(['pressed', 'released', 'click']);
  });

  it('a row of a list that shrinks when pressed keeps a finger at its edge', () => {
    const row = add(button(), 0, 0, contentOf(add(list())));
    const pressed = signalsOf(row);
    row.onPressed = () => row.scale.setScalar(0.8);
    act('down', 29, 0);
    frame(3);
    act('up', 29, 0);
    expect(pressed).toEqual(['pressed', 'released', 'click']);
  });

  it('a slider under a scale or a turn: tap, drag and dragTo land on the value', () => {
    const group = scaled(0.5);
    const volume = add(slider({ width: 200 }), 0, 0, group);
    act('down', 10 + 25, -10);
    expect(volume.value).toBeCloseTo(75, 5);
    act('move', 10 - 25, 40);
    expect(volume.value).toBeCloseTo(25, 5);
    act('up', 10 - 25, 40);
    expect(volume.invokeInteraction('dragTo', { value: 80 })).toBe(true);
    expect(volume.value).toBeCloseTo(80, 5);
    group.rotation.z = Math.PI / 2;
    act('down', 10, -10 + 25);
    expect(volume.value).toBeCloseTo(75, 5);
    act('up', 10, -10 + 25);
    expect(volume.invokeInteraction('dragTo', { value: 10 })).toBe(true);
    expect(volume.value).toBeCloseTo(10, 5);
  });

  it.each([
    ['×2', 2, 1],
    ['mirrored', 2, -1],
  ])('a fixed stick %s: its base, its reach, the finger’s direction', (_name, size, mirror) => {
    const group = scaled(size * mirror, size);
    add(stick({ radius: 20 }), 0, 0, group);
    act('down', 10 + 35, -10); // outside the authored 20, inside the drawn 40
    act('move', 10 + 20, -10);
    expect(input.getAxis('Horizontal')).toBeCloseTo(0.5, 5);
    act('move', 10 + 80, -10);
    expect(input.getAxis('Horizontal')).toBeCloseTo(1, 5);
    act('up', 10 + 80, -10);
    act('down', 10 + 45, -10);
    act('move', 10, -10);
    act('move', 10 + 20, -10);
    expect(input.getAxis('Horizontal')).toBe(0);
  });

  it('setStick reaches the same axes under a scale', () => {
    const pad = add(stick({ radius: 20 }), 0, 0, scaled(2));
    expect(pad.invokeInteraction('setStick', { dir: 'left', magnitude: 0.5 })).toBe(true);
    expect(input.getAxis('Horizontal')).toBeCloseTo(-0.5, 5);
  });

  it('a floating stick comes to the finger in a moved and scaled parent', () => {
    const pad = add(stick({ floating: true }), 5, 5, scaled(2));
    act('down', -40, 30);
    const at = pad.getWorldPosition(pad.position.clone());
    expect(at.x).toBeCloseTo(-40, 5);
    expect(at.y).toBeCloseTo(30, 5);
    act('move', -40 + 30, 30);
    expect(input.getAxis('Horizontal')).toBeCloseTo(0.5, 5);
  });
});

describe('the un-addressed pointer (tests and harnesses write two fields)', () => {
  it.each(['position first', 'down first'])('%s', order => {
    const pressed = signalsOf(add(button()));
    const place = (): unknown => input.pointerPosition.set(100, 100);
    if (order === 'position first') place();
    input.isPointerDown = true;
    if (order === 'down first') place();
    frame();
    input.isPointerDown = false;
    frame();
    expect(pressed).toEqual(['pressed', 'released', 'click']);
  });

  it('two taps without beginFrame are two presses, each where it came down', () => {
    const node = add(button());
    const pressed = signalsOf(node);
    for (const x of [100, 10, 100]) {
      input.pointerPosition.set(x, 100);
      input.isPointerDown = true;
      node.tick(1 / 60);
      input.isPointerDown = false;
      node.tick(1 / 60);
    }
    expect(pressed.filter(name => name === 'click')).toHaveLength(2);
  });
});
