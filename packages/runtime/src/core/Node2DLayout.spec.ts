import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Mesh, Texture, Vector2 } from 'three';

import { AudioService } from './AudioService';
import { AssetLoader } from './AssetLoader';
import { ResourceManager } from './ResourceManager';
import { SceneLoader } from './SceneLoader';
import { SceneSaver } from './SceneSaver';
import { ScriptRegistry } from './ScriptRegistry';
import type { PropertySchema } from '../fw/property-schema';
import { Sprite2D, type Sprite2DProps } from '../nodes/2D/Sprite2D';
import { ColorRect2D } from '../nodes/2D/ColorRect2D';
import { Group2D } from '../nodes/2D/Group2D';
import { TiledSprite2D } from '../nodes/2D/TiledSprite2D';
import { Bar2D } from '../nodes/2D/UI/Bar2D';
import { Button2D } from '../nodes/2D/UI/Button2D';
import { Checkbox2D } from '../nodes/2D/UI/Checkbox2D';
import { InventorySlot2D } from '../nodes/2D/UI/InventorySlot2D';
import { Joystick2D } from '../nodes/2D/UI/Joystick2D';
import { Label2D } from '../nodes/2D/UI/Label2D';
import { Slider2D } from '../nodes/2D/UI/Slider2D';
import {
  Node2D,
  type Node2DHorizontalAlign,
  type Node2DLayoutConfig,
  type Node2DVerticalAlign,
} from '../nodes/Node2D';
import { installCanvas2DStub, type Canvas2DStubHandle } from '../testing/canvas-2d-stub';

function createLoader(): SceneLoader {
  return new SceneLoader(
    new AssetLoader(new ResourceManager('/'), new AudioService()),
    new ScriptRegistry(),
    new ResourceManager('/')
  );
}

describe('Node2D anchor layout', () => {
  it('serializes and parses the shared Node2D layout payload for Sprite2D', async () => {
    const sprite = new Sprite2D({
      id: 'sprite-anchor',
      name: 'Anchored Sprite',
      position: new Vector2(-810, -430),
      width: 200,
      height: 100,
      layout: {
        enabled: true,
        horizontalAlign: 'left',
        verticalAlign: 'bottom',
      },
    });

    const saver = new SceneSaver();
    const yaml = saver.serializeScene({
      version: '1.0.0',
      metadata: {},
      rootNodes: [sprite],
      nodeMap: new Map([[sprite.nodeId, sprite]]),
    });

    expect(yaml).toContain('layout:');
    expect(yaml).toContain('horizontalAlign: left');
    expect(yaml).toContain('verticalAlign: bottom');
    expect(yaml).not.toContain('offsetMin:');
    expect(yaml).not.toContain('offsetMax:');

    const graph = await createLoader().parseScene(yaml, {
      filePath: 'res://scenes/main.pix3scene',
    });
    const loaded = graph.rootNodes[0] as Sprite2D;

    expect(loaded.layoutEnabled).toBe(true);
    expect(loaded.horizontalAlign).toBe('left');
    expect(loaded.verticalAlign).toBe('bottom');
  });

  it('keeps authored left and bottom margins when the runtime viewport expands', () => {
    const sprite = new Sprite2D({
      id: 'sprite-runtime',
      name: 'Runtime Sprite',
      position: new Vector2(-810, -430),
      width: 200,
      height: 100,
      layout: {
        enabled: true,
        horizontalAlign: 'left',
        verticalAlign: 'bottom',
      },
    });

    sprite.applyAnchoredLayoutRecursive(
      { width: 2560, height: 1440 },
      { width: 1920, height: 1080 }
    );

    expect(sprite.position.x).toBeCloseTo(-1130);
    expect(sprite.position.y).toBeCloseTo(-610);
    expect(sprite.width).toBe(200);
    expect(sprite.height).toBe(100);
  });

  it('stretches Group2D using authored left and right margins', () => {
    const group = new Group2D({
      id: 'stretch-group',
      name: 'Stretch Group',
      position: new Vector2(0, 0),
      width: 200,
      height: 80,
      layout: {
        enabled: true,
        horizontalAlign: 'stretch',
        verticalAlign: 'center',
      },
    });

    group.applyAnchoredLayoutRecursive({ width: 600, height: 300 }, { width: 400, height: 300 });

    expect(group.position.x).toBeCloseTo(0);
    expect(group.position.y).toBeCloseTo(0);
    expect(group.width).toBeCloseTo(400);
    expect(group.height).toBeCloseTo(80);
  });
});

/**
 * W21 (`.plans/done/write-model.md`): the `layout:` block stores the margins of the anchored axes, the
 * saver writes nothing they derive, and a file without them (every scene before W21) derives them
 * once from the rect against the parent's authored size — the same placement as before.
 */
describe('Node2D anchor margins in the scene file', () => {
  const PANEL = [
    'version: 1.0.0',
    'root:',
    '  - id: panel',
    '    type: Group2D',
    '    name: Panel',
    '    properties:',
    '      width: 400',
    '      height: 300',
    '    children:',
    '      - id: knob',
    '        type: Group2D',
    '        name: Knob',
    '        properties:',
    '          width: 20',
    '          height: 20',
    '          layout: { enabled: true, horizontalAlign: right, verticalAlign: top }',
    '          transform: { position: [170, 120], scale: [1, 1], rotation: 0 }',
    '      - id: bar',
    '        type: Group2D',
    '        name: Bar',
    '        properties:',
    '          width: 360',
    '          height: 20',
    '          layout: { enabled: true, horizontalAlign: stretch }',
    '          transform: { position: [0, -100], scale: [1, 1], rotation: 0 }',
    '',
  ].join('\n');

  const parsed = async (text: string) =>
    createLoader().parseScene(text, { filePath: 'res://scenes/p.pix3scene' });
  const layOut = (graph: Awaited<ReturnType<typeof parsed>>) => {
    for (const root of graph.rootNodes) {
      if (root instanceof Group2D) root.applyAnchoredLayoutRecursive({ width: 400, height: 300 });
    }
    return graph;
  };
  const save = (graph: Awaited<ReturnType<typeof parsed>>) =>
    new SceneSaver().serializeScene(graph);
  const docOf = (graph: Awaited<ReturnType<typeof parsed>>) =>
    JSON.parse(JSON.stringify(new SceneSaver().serializeSceneDocument(graph))) as {
      root: Array<{ children?: Array<{ id: string; properties?: Record<string, unknown> }> }>;
    };
  const child = (graph: Awaited<ReturnType<typeof parsed>>, id: string) =>
    docOf(graph).root[0].children!.find(c => c.id === id)!.properties!;

  it('a legacy file: margins derived from the rect, written in layout:, the derived rect left out', async () => {
    const graph = await parsed(PANEL);
    // Before any layout pass (the editor's baseline is taken here) and after one: the same file.
    const fresh = child(graph, 'knob');
    expect(fresh.layout).toEqual({
      enabled: true,
      horizontalAlign: 'right',
      verticalAlign: 'top',
      right: 20,
      top: 20,
    });
    expect(fresh.transform).toEqual({ position: [0, 0], scale: [1, 1], rotation: 0 });
    expect(fresh.width).toBe(20);
    const bar = child(graph, 'bar');
    expect(bar.layout).toEqual({ enabled: true, horizontalAlign: 'stretch', left: 20, right: 20 });
    expect(bar.transform).toEqual({ position: [0, -100], scale: [1, 1], rotation: 0 });
    expect(bar.width).toBeUndefined();
    expect(bar.height).toBe(20);
    const beforeLayout = save(graph);
    layOut(graph);
    expect(save(graph)).toBe(beforeLayout);
  });

  it('the margin file loads to the same rects as the legacy one, and is a fixed point', async () => {
    const legacy = layOut(await parsed(PANEL));
    const saved = save(await parsed(PANEL));
    const reloaded = layOut(await parsed(saved));
    for (const id of ['knob', 'bar']) {
      const a = legacy.nodeMap.get(id) as Group2D;
      const b = reloaded.nodeMap.get(id) as Group2D;
      expect([b.position.x, b.position.y, b.width, b.height]).toEqual([
        a.position.x,
        a.position.y,
        a.width,
        a.height,
      ]);
    }
    expect(save(reloaded)).toBe(saved);
  });

  it('a parent resize changes the parent only; the children keep their margins and their entries', async () => {
    const graph = layOut(await parsed(PANEL));
    const before = save(graph);
    (graph.nodeMap.get('panel') as Group2D).width = 500;
    const knob = graph.nodeMap.get('knob') as Group2D;
    const bar = graph.nodeMap.get('bar') as Group2D;
    expect(knob.position.x).toBe(250 - 20 - 10);
    expect(bar.width).toBe(460);
    const after = save(graph);
    const changed = before.split('\n').filter((line, i) => after.split('\n')[i] !== line);
    expect(changed).toEqual(['      width: 400']);
  });

  it('a drag re-derives the margins against the parent (the editor’s capture); a reflow does not', async () => {
    const graph = layOut(await parsed(PANEL));
    const knob = graph.nodeMap.get('knob') as Group2D;
    knob.position.x -= 30;
    knob.captureAuthoredLayoutRectFromCurrent(true);
    expect(knob.getLayoutMargin('right')).toBe(50);
    (graph.nodeMap.get('panel') as Group2D).width = 600;
    knob.captureAuthoredLayoutRectFromCurrent();
    expect(knob.getLayoutMargin('right')).toBe(50);
    expect(knob.position.x).toBe(300 - 50 - 10);
  });

  it('a margin set in the inspector places the node; switching the alignment keeps the node where it is', async () => {
    const graph = layOut(await parsed(PANEL));
    const knob = graph.nodeMap.get('knob') as Group2D;
    knob.setLayoutMargin('right', 100);
    layOut(graph);
    expect(knob.position.x).toBe(200 - 100 - 10);
    knob.horizontalAlign = 'left';
    expect(knob.getLayoutMargin('right')).toBeUndefined();
    layOut(graph);
    expect(knob.position.x).toBe(200 - 100 - 10);
    expect(knob.getLayoutMargin('left')).toBe(400 - 100 - 20);
    expect(child(graph, 'knob').layout).toEqual({
      enabled: true,
      horizontalAlign: 'left',
      verticalAlign: 'top',
      left: 280,
      top: 20,
    });
  });

  it('a root keeps its authored rect (its reference is the viewport, not a node)', async () => {
    const graph = await parsed(
      PANEL.replace(
        '    properties:\n      width: 400\n      height: 300\n',
        '    properties:\n      width: 400\n      height: 300\n      layout: { enabled: true, horizontalAlign: stretch, verticalAlign: stretch }\n'
      )
    );
    const root = docOf(graph).root[0] as unknown as { properties: Record<string, unknown> };
    expect(root.properties.layout).toEqual({
      enabled: true,
      horizontalAlign: 'stretch',
      verticalAlign: 'stretch',
    });
    expect(root.properties.width).toBe(400);
    const panel = graph.rootNodes[0] as Group2D;
    panel.applyAnchoredLayoutRecursive({ width: 800, height: 300 }, { width: 400, height: 300 });
    expect(panel.width).toBe(800);
    panel.applyAnchoredLayoutRecursive({ width: 400, height: 300 }, { width: 400, height: 300 });
    expect(panel.width).toBe(400);
  });

  it("a flow owns its main axis: the child's anchor there is neither applied nor written", async () => {
    const text = PANEL.replace(
      '      height: 300\n    children:',
      '      height: 300\n      flow: { enabled: true, gap: 10 }\n    children:'
    );
    const graph = layOut(await parsed(text));
    const knob = graph.nodeMap.get('knob') as Group2D;
    expect(knob.usesLayoutMargin('top')).toBe(false);
    expect(knob.usesLayoutMargin('right')).toBe(true);
    expect(child(graph, 'knob').layout).toEqual({
      enabled: true,
      horizontalAlign: 'right',
      verticalAlign: 'top',
      right: 20,
    });
    // The flow placed the knob at the top of the column; the anchor placed it at the right.
    expect(knob.position.y).toBe(150 - 10);
    expect(knob.position.x).toBe(200 - 20 - 10);
  });
});

/**
 * W21 for a square (`size`: Checkbox2D, `radius`: Joystick2D): under `stretch` its side is the
 * stretched span, placed on the other axis with that side, so the one size key is the margins'
 * and is not written — a parent resize leaves the child's entry alone, as for `width`/`height`.
 */
describe('a square node under stretch: its size is the margins’', () => {
  const PANEL = [
    'version: 1.0.0',
    'root:',
    '  - id: panel',
    '    type: Group2D',
    '    name: Panel',
    '    properties:',
    '      width: 400',
    '      height: 300',
    '    children:',
    '      - id: check',
    '        type: Checkbox2D',
    '        name: Check',
    '        properties:',
    '          size: 40',
    '          layout: { enabled: true, horizontalAlign: stretch, verticalAlign: top }',
    '          transform: { position: [0, 110], scale: [1, 1], rotation: 0 }',
    '      - id: stick',
    '        type: Joystick2D',
    '        name: Stick',
    '        properties:',
    '          radius: 30',
    '          layout: { enabled: true, horizontalAlign: left, verticalAlign: stretch }',
    '          transform: { position: [-150, 0], scale: [1, 1], rotation: 0 }',
    '',
  ].join('\n');

  type Graph = Awaited<ReturnType<SceneLoader['parseScene']>>;
  const parsed = async (text: string) =>
    createLoader().parseScene(text, { filePath: 'res://scenes/p.pix3scene' });
  const layOut = (graph: Graph) => {
    for (const root of graph.rootNodes) {
      if (root instanceof Group2D) root.applyAnchoredLayoutRecursive({ width: 400, height: 300 });
    }
    return graph;
  };
  const save = (graph: Graph) => new SceneSaver().serializeScene(graph);
  const props = (graph: Graph, id: string) =>
    (
      JSON.parse(JSON.stringify(new SceneSaver().serializeSceneDocument(graph))) as {
        root: Array<{ children: Array<{ id: string; properties: Record<string, unknown> }> }>;
      }
    ).root[0].children.find(c => c.id === id)!.properties;
  /** What the editor does after a parent resize: the children keep the rects the margins gave. */
  const resize = (graph: Graph, axis: 'width' | 'height', value: number) => {
    const panel = graph.nodeMap.get('panel') as Group2D;
    panel[axis] = value;
    for (const child of panel.children) {
      if (child instanceof Checkbox2D || child instanceof Joystick2D) {
        child.captureAuthoredLayoutRectFromCurrent();
      }
    }
  };
  const rects = (graph: Graph) => {
    const check = graph.nodeMap.get('check') as Checkbox2D;
    const stick = graph.nodeMap.get('stick') as Joystick2D;
    return [
      check.position.x,
      check.position.y,
      check.size,
      stick.position.x,
      stick.position.y,
      stick.radius,
    ];
  };
  const changedLines = (before: string, after: string) => {
    const a = after.split('\n');
    expect(a.length).toBe(before.split('\n').length);
    return before.split('\n').filter((line, i) => a[i] !== line);
  };

  it('a legacy file: the margins come from the square, `size`/`radius` are not written', async () => {
    const graph = await parsed(PANEL);
    const check = props(graph, 'check');
    expect(check.layout).toEqual({
      enabled: true,
      horizontalAlign: 'stretch',
      verticalAlign: 'top',
      left: 180,
      right: 180,
      top: 20,
    });
    expect(check.size).toBeUndefined();
    const stick = props(graph, 'stick');
    expect(stick.layout).toEqual({
      enabled: true,
      horizontalAlign: 'left',
      verticalAlign: 'stretch',
      left: 20,
      bottom: 120,
      top: 120,
    });
    expect(stick.radius).toBeUndefined();
    const beforeLayout = save(graph);
    layOut(graph);
    expect(save(graph)).toBe(beforeLayout);
  });

  it('the margin file loads to the same squares as the legacy one, and is a fixed point', async () => {
    const legacy = layOut(await parsed(PANEL));
    expect(rects(legacy)).toEqual([0, 110, 40, -150, 0, 30]);
    const saved = save(await parsed(PANEL));
    const reloaded = layOut(await parsed(saved));
    expect(rects(reloaded)).toEqual(rects(legacy));
    expect(save(reloaded)).toBe(saved);
  });

  it('a parent resize writes the parent’s line only; a fresh load reproduces the squares', async () => {
    const graph = layOut(await parsed(PANEL));
    const before = save(graph);
    resize(graph, 'width', 500);
    // The checkbox's side is its stretched span (500 − 180 − 180), hung 20 below the top.
    expect(rects(graph)).toEqual([0, 150 - 20 - 70, 140, -250 + 20 + 30, 0, 30]);
    const wide = save(graph);
    expect(changedLines(before, wide)).toEqual(['      width: 400']);
    resize(graph, 'height', 400);
    // The joystick's diameter is its stretched span (400 − 120 − 120).
    expect((graph.nodeMap.get('stick') as Joystick2D).radius).toBe(80);
    const tall = save(graph);
    expect(changedLines(before, tall)).toEqual(['      width: 400', '      height: 300']);
    const reloaded = await parsed(tall);
    (reloaded.rootNodes[0] as Group2D).applyAnchoredLayoutRecursive({ width: 500, height: 400 });
    expect(rects(reloaded)).toEqual(rects(graph));
    // And back: the side follows the span both ways (no ratchet through the re-captured rect).
    resize(graph, 'width', 400);
    resize(graph, 'height', 300);
    expect(rects(graph)).toEqual([0, 110, 40, -150, 0, 30]);
    expect(save(graph)).toBe(before);
  });

  it('an explicit size edit writes: the margins follow the new side, and reload keeps it', async () => {
    const graph = layOut(await parsed(PANEL));
    const before = save(graph);
    const check = graph.nodeMap.get('check') as Checkbox2D;
    // The inspector's `size` edit (UpdateObjectPropertyOperation): set, re-derive, lay out.
    check.size = 60;
    check.captureAuthoredLayoutRectFromCurrent(true);
    layOut(graph);
    expect([check.position.x, check.position.y, check.size]).toEqual([0, 110, 60]);
    const after = save(graph);
    expect(props(graph, 'check').layout).toEqual({
      enabled: true,
      horizontalAlign: 'stretch',
      verticalAlign: 'top',
      left: 170,
      right: 170,
      top: 10,
    });
    expect(changedLines(before, after).length).toBeGreaterThan(0);
    const reloaded = layOut(await parsed(after));
    expect(rects(reloaded)).toEqual(rects(graph));
  });

  it('not stretched: the size is the node’s own and is written', async () => {
    const graph = layOut(
      await parsed(PANEL.replace('horizontalAlign: stretch', 'horizontalAlign: left'))
    );
    expect(props(graph, 'check').size).toBe(40);
    expect((graph.nodeMap.get('check') as Checkbox2D).marginDerivedSizeKeys()).toEqual([]);
    expect((graph.nodeMap.get('stick') as Joystick2D).marginDerivedSizeKeys()).toEqual(['radius']);
  });
});

describe('Sprite2D fills only the axis the file leaves out', () => {
  it('an authored width survives a texture with another size', () => {
    const sprite = new Sprite2D({ id: 's', name: 'S', width: 200, height: undefined });
    sprite.setTexture(new Texture({ width: 64, height: 32 } as unknown as HTMLImageElement));
    expect([sprite.width, sprite.height]).toEqual([200, 32]);
  });
});

describe('an anchored Sprite2D that takes its size from its picture', () => {
  const screen = { width: 1000, height: 500 };
  const wide = { width: 1200, height: 600 };
  const size = { width: 200, height: 100 };
  const land = (sprite: Sprite2D): void =>
    sprite.setTexture(new Texture({ ...size } as unknown as HTMLImageElement));
  /** The rect the layout gives `node`: on the authored screen, then on a bigger one. */
  const placed = (root: Node2D, node: Sprite2D | ColorRect2D): unknown =>
    [screen, wide].map(current => {
      root.applyAnchoredLayoutRecursive(current, screen);
      return [node.position.x, node.position.y, node.width, node.height];
    });

  type Props = Partial<Sprite2DProps>;
  const at = (
    horizontalAlign: Node2DHorizontalAlign,
    verticalAlign: Node2DVerticalAlign,
    margins: Node2DLayoutConfig = {}
  ): Props => ({ layout: { enabled: true, horizontalAlign, verticalAlign, ...margins } });
  const cases: Record<string, Props> = {
    'right / top': at('right', 'top', { right: 10, top: 20 }),
    'stretch / top': at('stretch', 'top', { left: 5, right: 5, top: 20 }),
    'left / stretch': at('left', 'stretch', { left: 5, top: 0, bottom: 0 }),
    'stretch / top, 40 high': {
      ...at('stretch', 'top', { left: 5, right: 5, top: 9 }),
      height: 40,
    },
    'center / center': { ...at('center', 'center'), position: new Vector2(30, 40) },
    'right / top, no margins': { ...at('right', 'top'), position: new Vector2(350, 150) },
    'stretch / bottom, no margins': { ...at('stretch', 'bottom'), position: new Vector2(0, -150) },
  };

  it.each(
    Object.keys(cases).flatMap(name => [
      [name, 'a root'],
      [name, 'in a group'],
    ])
  )('%s, %s: once the picture is there it stands like one of that size', (name, where) => {
    const make = (given: Props): [root: Node2D, sprite: Sprite2D] => {
      const sprite = new Sprite2D({ id: 's', ...given, ...cases[name] });
      if (where === 'a root') return [sprite, sprite];
      const group = new Group2D({ id: 'group', ...screen, ...at('stretch', 'stretch') });
      group.adoptChild(sprite);
      return [group, sprite];
    };
    const late = make({});
    placed(...late);
    land(late[1]);
    expect(placed(...late)).toEqual(placed(...make(size)));
  });

  it.each([
    ['right / top', 64, 64],
    ['stretch / top', 1190, 64],
    ['left / stretch', 64, 600],
  ])('%s, no picture: the placeholder fills the axes nobody gave', (name, width, height) => {
    const sprite = new Sprite2D({ id: 's', ...cases[name] });
    placed(sprite, sprite);
    const quad = sprite.children[0];
    expect([quad.scale.x, quad.scale.y]).toEqual([width, height]);
  });

  it('a height of its own and a stretched width are a whole rect: it needs no picture', () => {
    const sprite = new Sprite2D({ id: 's', color: '#336699', ...cases['stretch / top, 40 high'] });
    expect(placed(sprite, sprite)).toEqual([
      [0, 221, 990, 40],
      [0, 271, 1190, 40],
    ]);
  });

  it('a child anchored to it without margins waits for the picture, too', () => {
    const make = (given: Props): [icon: Sprite2D, badge: ColorRect2D] => {
      const icon = new Sprite2D({ id: 'icon', ...given });
      const rect = { width: 20, height: 20, position: new Vector2(80, 30) };
      const badge = new ColorRect2D({ id: 'badge', ...rect, ...at('right', 'top') });
      icon.adoptChild(badge);
      return [icon, badge];
    };
    const late = make({});
    placed(...late);
    land(late[0]);
    const given = make(size);
    expect(placed(...late)).toEqual(placed(...given));
    late[0].width = given[0].width = 300;
    expect(placed(...late)).toEqual(placed(...given));
  });
});

describe('the layout pass on a still screen', () => {
  // The runner lays out every frame; a rebuilt patch or a repainted caption is a new picture for
  // the paint policy's `onChange`, and garbage for the GPU either way.
  let canvas: Canvas2DStubHandle;
  beforeAll(() => {
    canvas = installCanvas2DStub();
  });
  afterAll(() => canvas.uninstall());

  const sliceBorder = { left: 8, right: 8, top: 8, bottom: 8 };
  const makers: Record<string, (layout: object) => Node2D> = {
    Button2D: layout => new Button2D({ id: 'n', width: 200, height: 80, sliceBorder, layout }),
    Bar2D: layout => new Bar2D({ id: 'n', width: 200, height: 24, sliceBorder, layout }),
    Slider2D: layout => new Slider2D({ id: 'n', width: 200, height: 24, sliceBorder, layout }),
    TiledSprite2D: layout =>
      new TiledSprite2D({ id: 'n', width: 200, height: 80, sliceBorder, layout }),
    InventorySlot2D: layout => new InventorySlot2D({ id: 'n', width: 80, height: 80, layout }),
    Checkbox2D: layout => new Checkbox2D({ id: 'n', size: 40, checked: true, layout }),
    Label2D: layout => new Label2D({ id: 'n', width: 200, height: 60, label: 'Score', layout }),
  };
  /** Every mesh's geometry and the version of its picture. */
  const drawn = (node: Node2D): string[] => {
    const out: string[] = [];
    node.traverse(object => {
      if (!(object instanceof Mesh)) return;
      const map = (object.material as { map?: Texture | null }).map;
      out.push(`${object.geometry.uuid} ${map?.uuid ?? '-'} ${map?.version ?? 0}`);
    });
    return out;
  };
  const screen = { width: 1000, height: 500 };

  it.each(
    Object.keys(makers).flatMap(type => [
      [type, 'right', 'top'],
      [type, 'stretch', 'center'],
    ])
  )('%s anchored %s / %s is not rebuilt', (type, horizontalAlign, verticalAlign) => {
    const node = makers[type]({ enabled: true, horizontalAlign, verticalAlign });
    node.applyAnchoredLayoutRecursive(screen, screen);
    const before = drawn(node);
    expect(before.length).toBeGreaterThan(0);
    node.applyAnchoredLayoutRecursive(screen, screen);
    node.applyAnchoredLayoutRecursive(screen, screen);
    expect(drawn(node)).toEqual(before);
  });

  // A flow grows a width and a height; a checkbox has one side.
  const growing = Object.keys(makers).filter(type => type !== 'Checkbox2D');
  it.each(growing)('%s that grew with its flow is not rebuilt', type => {
    const node = makers[type]({ enabled: false });
    node.setFlow({ enabled: true, autoSize: true });
    node.add(new ColorRect2D({ id: 'row', width: 50, height: 48 }));
    node.applyAnchoredLayoutRecursive(screen, screen);
    const before = drawn(node);
    node.applyAnchoredLayoutRecursive(screen, screen);
    node.applyAnchoredLayoutRecursive(screen, screen);
    expect(drawn(node)).toEqual(before);
  });

  it("a game's own node class gets its size through its schema, and none without one", () => {
    const layout = { enabled: true, horizontalAlign: 'stretch', verticalAlign: 'top' } as const;
    /** Its size follows from its level. */
    class Gem extends Node2D {
      size = 3;
      get width(): number {
        return this.size * 10;
      }
      get height(): number {
        return 40;
      }
    }
    const gem = new Gem({ id: 'gem', layout });
    gem.applyAnchoredLayoutRecursive(screen, screen);
    gem.applyAnchoredLayoutRecursive({ width: 1200, height: 500 }, screen);
    expect([gem.size, gem.width]).toEqual([3, 30]);

    const given: string[] = [];
    class Panel extends Node2D {
      width = 200;
      height = 80;
      static override getPropertySchema(): PropertySchema {
        const base = Node2D.getPropertySchema();
        const own = (['width', 'height'] as const).map(name => ({
          name,
          type: 'number' as const,
          getValue: (node: unknown) => (node as Panel)[name],
          setValue: (node: unknown, value: unknown) => {
            (node as Panel)[name] = Number(value);
            given.push(`${name} ${String(value)}`);
          },
        }));
        return { ...base, properties: [...base.properties, ...own] };
      }
    }
    const panel = new Panel({ id: 'panel', layout });
    panel.applyAnchoredLayoutRecursive(screen, screen);
    expect(given).toEqual([]);
    panel.applyAnchoredLayoutRecursive({ width: 1200, height: 500 }, screen);
    panel.applyAnchoredLayoutRecursive({ width: 1200, height: 500 }, screen);
    expect([panel.width, given]).toEqual([400, ['width 400', 'height 80']]);
  });

  it('a stretched control follows a new screen, and a size a script changed is put back', () => {
    const button = makers.Button2D({
      enabled: true,
      horizontalAlign: 'stretch',
      verticalAlign: 'top',
    }) as Button2D;
    button.applyAnchoredLayoutRecursive(screen, screen);
    expect(button.width).toBe(200);
    const before = drawn(button);
    button.applyAnchoredLayoutRecursive({ width: 1200, height: 500 }, screen);
    expect(button.width).toBe(400);
    expect(drawn(button)).not.toEqual(before);
    button.width = 300;
    button.applyAnchoredLayoutRecursive({ width: 1200, height: 500 }, screen);
    expect(button.width).toBe(400);
  });
});
