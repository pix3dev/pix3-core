import { describe, expect, it } from 'vitest';
import { Mesh, MeshBasicMaterial, Texture, Vector2 } from 'three';

import type { Node2D } from '../../Node2D';
import { NodeBase } from '../../NodeBase';
import { Group2D } from '../Group2D';
import { Button2D } from './Button2D';
import { ScrollContainer2D, type ScrollContainer2DProps } from './ScrollContainer2D';
import { AudioService } from '../../../core/AudioService';
import { AssetLoader } from '../../../core/AssetLoader';
import { InputService } from '../../../core/InputService';
import { ResourceManager } from '../../../core/ResourceManager';
import { SceneLoader } from '../../../core/SceneLoader';
import { SceneSaver } from '../../../core/SceneSaver';
import type { SceneService } from '../../../core/SceneService';
import { Script } from '../../../core/ScriptComponent';
import { ScriptRegistry } from '../../../core/ScriptRegistry';
import { reactiveSchemaPropertyNames } from '../../../fw/reactive-schema-properties';

function createLoader(preloadTextures: string[] = []): SceneLoader {
  const assetLoader = new AssetLoader(new ResourceManager('/'), new AudioService());
  // Seed the texture cache so loadTexture() short-circuits before any network
  // fetch — res:// URLs 404 under happy-dom and would leak unhandled rejections.
  const cache = (assetLoader as unknown as { textureCache: Map<string, Texture> }).textureCache;
  for (const url of preloadTextures) {
    cache.set(url, new Texture());
  }
  return new SceneLoader(assetLoader, new ScriptRegistry(), new ResourceManager('/'));
}

function getScrollbarMaterials(container: ScrollContainer2D): {
  thumb: MeshBasicMaterial;
  track: MeshBasicMaterial;
} {
  const internals = container as unknown as {
    thumbMaterial: MeshBasicMaterial;
    trackMaterial: MeshBasicMaterial;
  };
  return { thumb: internals.thumbMaterial, track: internals.trackMaterial };
}

function baseOpacityOf(material: MeshBasicMaterial): number {
  return material.userData.__pix3BaseOpacity as number;
}

function createScrollContainer(): {
  container: ScrollContainer2D;
  content: Group2D;
  button: Button2D;
  input: InputService;
} {
  const container = new ScrollContainer2D({
    id: 'shop-scroll',
    name: 'Shop Scroll',
    width: 120,
    height: 120,
    showScrollbar: true,
    inertiaEnabled: true,
  });

  const content = new Group2D({
    id: 'shop-content',
    name: 'Shop Content',
    width: 120,
    height: 320,
    position: new Vector2(0, 0),
  });

  const button = new Button2D({
    id: 'upgrade-button',
    name: 'Upgrade Button',
    width: 80,
    height: 40,
    position: new Vector2(0, 0),
  });

  content.adoptChild(button);
  container.adoptChild(content);

  const input = new InputService();
  input.width = 200;
  input.height = 200;
  container.input = input;

  return { container, content, button, input };
}

function createDirectChildrenScrollContainer(): {
  container: ScrollContainer2D;
  topTool: Button2D;
  bottomTool: Button2D;
  input: InputService;
} {
  const container = new ScrollContainer2D({
    id: 'direct-scroll',
    name: 'Direct Scroll',
    width: 120,
    height: 120,
    showScrollbar: true,
  });

  const topTool = new Button2D({
    id: 'top-tool',
    name: 'Top Tool',
    width: 60,
    height: 40,
    position: new Vector2(0, 30),
  });
  const bottomTool = new Button2D({
    id: 'bottom-tool',
    name: 'Bottom Tool',
    width: 60,
    height: 40,
    position: new Vector2(0, -150),
  });

  container.adoptChild(topTool);
  container.adoptChild(bottomTool);

  const input = new InputService();
  input.width = 200;
  input.height = 200;
  container.input = input;

  return { container, topTool, bottomTool, input };
}

describe('ScrollContainer2D', () => {
  it('scrolls with wheel input, clamps to content height, and updates the content offset', () => {
    const { container, content, input } = createScrollContainer();

    expect(container.type).toBe('ScrollContainer2D');

    input.pointerPosition.set(100, 100);
    input.wheelDelta.set(0, 48);
    container.tick(1 / 60);

    expect(container.scrollY).toBeCloseTo(48, 5);
    expect(content.position.y).toBeCloseTo(48, 5);

    input.wheelDelta.set(0, 400);
    container.tick(1 / 60);

    expect(container.scrollY).toBe(100);
    expect(content.position.y).toBe(100);
  });

  it('supports drag scrolling with inertia after release', () => {
    const { container, input } = createScrollContainer();

    input.pointerPosition.set(100, 100);
    input.isPointerDown = true;
    container.tick(1 / 60);

    input.pointerPosition.set(100, 70);
    container.tick(1 / 60);

    input.pointerPosition.set(100, 20);
    container.tick(1 / 60);

    expect(container.scrollY).toBeGreaterThan(40);

    input.isPointerDown = false;
    container.tick(1 / 60);
    const releasedScrollY = container.scrollY;

    container.tick(1 / 60);
    container.tick(1 / 60);

    expect(container.scrollY).toBeGreaterThan(releasedScrollY);
  });

  it('blocks descendant UI interaction when the pointer is outside the viewport or the container is dragging', () => {
    const { container, button, input } = createScrollContainer();
    let pressCount = 0;
    button.onPressed = () => {
      pressCount += 1;
    };

    input.pointerPosition.set(100, 100);
    input.isPointerDown = true;
    container.tick(1 / 60);

    expect(pressCount).toBe(1);

    input.isPointerDown = false;
    container.tick(1 / 60);

    container.scrollY = 120;
    input.pointerPosition.set(100, 100);
    input.isPointerDown = true;
    container.tick(1 / 60);

    expect(pressCount).toBe(1);

    container.scrollY = 0;
    input.pointerPosition.set(100, 100);
    input.isPointerDown = true;
    container.tick(1 / 60);
    input.pointerPosition.set(100, 40);
    container.tick(1 / 60);
    container.tick(1 / 60);

    expect(container.hasActivePointerCapture()).toBe(true);
    expect(pressCount).toBe(2);
  });

  it('applies clipping planes to descendant materials while the content overflows', () => {
    const { container, button } = createScrollContainer();

    container.tick(1 / 60);

    const buttonMesh = button.children[0] as unknown as Mesh;
    const buttonMaterial = buttonMesh.material as MeshBasicMaterial;
    expect(buttonMaterial.clippingPlanes).toHaveLength(4);
  });

  it('applies a thumb texture, forces full base opacity, and keeps the map through a sync', () => {
    const { container } = createScrollContainer();
    const { thumb } = getScrollbarMaterials(container);
    const thumbTexture = new Texture();

    container.setScrollbarThumbTexture(thumbTexture);
    expect(thumb.map).toBe(thumbTexture);
    expect(baseOpacityOf(thumb)).toBe(1);

    // A tick runs syncScrollbarVisuals, which re-applies the tint color; the
    // map must survive it.
    container.tick(1 / 60);
    expect(thumb.map).toBe(thumbTexture);
  });

  it('keeps the thumb texture map when the scrollbar geometry is rebuilt on width change', () => {
    const { container } = createScrollContainer();
    const { thumb } = getScrollbarMaterials(container);
    const thumbTexture = new Texture();
    container.setScrollbarThumbTexture(thumbTexture);

    container.scrollbarWidth = 16;
    container.tick(1 / 60); // triggers a geometry rebuild inside syncScrollbarVisuals

    expect(thumb.map).toBe(thumbTexture);
  });

  it('applies a track texture and restores base opacities when cleared', () => {
    const { container } = createScrollContainer();
    const { thumb, track } = getScrollbarMaterials(container);
    const trackTexture = new Texture();

    container.setScrollbarTrackTexture(trackTexture);
    expect(track.map).toBe(trackTexture);
    expect(baseOpacityOf(track)).toBe(1);

    container.setScrollbarTrackTexture(null);
    expect(track.map).toBeNull();
    expect(baseOpacityOf(track)).toBeCloseTo(0.18, 5);

    container.setScrollbarThumbTexture(null);
    expect(baseOpacityOf(thumb)).toBeCloseTo(0.92, 5);
  });

  it('serializes and restores scrollbar thumb and track texture refs', async () => {
    const container = new ScrollContainer2D({
      id: 'tex-scroll',
      name: 'Tex Scroll',
      width: 120,
      height: 120,
      scrollbarThumbTexture: { type: 'texture', url: 'res://ui/thumb.png' },
      scrollbarTrackTexture: 'res://ui/track.png',
    });
    const content = new Group2D({
      id: 'tex-content',
      name: 'Tex Content',
      width: 120,
      height: 320,
    });
    container.adoptChild(content);

    const saver = new SceneSaver();
    const yaml = saver.serializeScene({
      version: '1.0.0',
      metadata: {},
      rootNodes: [container],
      nodeMap: new Map([
        [container.nodeId, container],
        [content.nodeId, content],
      ]),
    });

    expect(yaml).toContain('res://ui/thumb.png');
    expect(yaml).toContain('res://ui/track.png');

    const graph = await createLoader(['res://ui/thumb.png', 'res://ui/track.png']).parseScene(
      yaml,
      { filePath: 'res://scenes/scroll.pix3scene' }
    );
    const loaded = graph.rootNodes[0] as ScrollContainer2D;

    expect(loaded.scrollbarThumbTexture?.url).toBe('res://ui/thumb.png');
    expect(loaded.scrollbarTrackTexture?.url).toBe('res://ui/track.png');
  });

  it('serializes and parses the node with its scroll properties', async () => {
    const container = new ScrollContainer2D({
      id: 'scroll-container',
      name: 'Scroll Container',
      width: 220,
      height: 140,
      scrollY: 42,
      dragScrollEnabled: true,
      wheelScrollEnabled: false,
      inertiaEnabled: true,
      showScrollbar: true,
      scrollbarWidth: 12,
      scrollbarInset: 6,
      scrollbarMinHeight: 18,
      scrollbarColor: '#ffeeaa',
      scrollbarTrackColor: '#222244',
      position: new Vector2(40, -30),
    });

    const content = new Group2D({
      id: 'scroll-content',
      name: 'Scroll Content',
      width: 220,
      height: 300,
    });
    container.adoptChild(content);

    const saver = new SceneSaver();
    const yaml = saver.serializeScene({
      version: '1.0.0',
      metadata: {},
      rootNodes: [container],
      nodeMap: new Map([
        [container.nodeId, container],
        [content.nodeId, content],
      ]),
    });

    expect(yaml).toContain('type: ScrollContainer2D');
    expect(yaml).toContain('scrollY: 42');
    expect(yaml).toContain('wheelScrollEnabled: false');

    const graph = await createLoader().parseScene(yaml, {
      filePath: 'res://scenes/scroll.pix3scene',
    });
    const loaded = graph.rootNodes[0] as ScrollContainer2D;

    expect(loaded).toBeInstanceOf(ScrollContainer2D);
    expect(loaded.type).toBe('ScrollContainer2D');
    expect(loaded.scrollY).toBe(42);
    expect(loaded.width).toBe(220);
    expect(loaded.height).toBe(140);
    expect(loaded.wheelScrollEnabled).toBe(false);
    expect(loaded.scrollbarWidth).toBe(12);
    expect(loaded.scrollbarInset).toBe(6);
  });

  it('scrolls multiple direct Node2D children together for the scene authoring pattern used in DeepCore', () => {
    const { container, topTool, bottomTool, input } = createDirectChildrenScrollContainer();

    expect(container.getContentNode()).toBe(null);
    expect(container.getMaxScrollY()).toBe(110);

    input.pointerPosition.set(100, 100);
    input.wheelDelta.set(0, 70);
    container.tick(1 / 60);

    expect(container.scrollY).toBe(70);
    expect(topTool.position.y).toBeCloseTo(100, 5);
    expect(bottomTool.position.y).toBeCloseTo(-80, 5);

    input.wheelDelta.set(0, 200);
    container.tick(1 / 60);

    expect(container.scrollY).toBe(110);
    expect(topTool.position.y).toBeCloseTo(140, 5);
    expect(bottomTool.position.y).toBeCloseTo(-40, 5);
  });

  it('does not mutate authored child transforms when scrollY is assigned outside the game loop', () => {
    const { container, topTool, bottomTool } = createDirectChildrenScrollContainer();

    // Editor-style assignment (inspector edit, prefab instance override):
    // children keep their authored positions until the game loop runs.
    container.scrollY = 70;

    expect(container.scrollY).toBe(70);
    expect(container.properties.scrollY).toBe(70);
    expect(topTool.position.y).toBe(30);
    expect(bottomTool.position.y).toBe(-150);

    container.tick(1 / 60);

    expect(topTool.position.y).toBeCloseTo(100, 5);
    expect(bottomTool.position.y).toBeCloseTo(-80, 5);
  });

  it('maps button hit testing through the logical camera size instead of raw input resolution', () => {
    const { container, button, input } = createScrollContainer();
    const logicalSize = { width: 1000, height: 1000 };
    let pressCount = 0;

    container.scene = {
      getLogicalCameraSize: () => logicalSize,
      getAssetLoader: () => null,
      getRootNodes: () => [container],
      // No UI camera in this fixture → pointer mapping falls back to the
      // logical-size path these tests exercise (matches the pre-Camera2D setup).
      getUICamera: () => null,
    } as unknown as SceneService;

    button.position.set(40, 40, 0);
    button.onPressed = () => {
      pressCount += 1;
    };

    input.pointerPosition.set(
      ((button.position.x + logicalSize.width / 2) / logicalSize.width) * input.width,
      ((logicalSize.height / 2 - button.position.y) / logicalSize.height) * input.height
    );
    input.isPointerDown = true;

    container.tick(1 / 60);

    expect(pressCount).toBe(1);
  });

  it('uses logical camera coordinates when deciding whether wheel scrolling is inside the viewport', () => {
    const { container, input } = createScrollContainer();
    const logicalSize = { width: 1000, height: 1000 };

    container.scene = {
      getLogicalCameraSize: () => logicalSize,
      getAssetLoader: () => null,
      getRootNodes: () => [container],
      getUICamera: () => null,
    } as unknown as SceneService;
    container.position.set(-120, 150, 0);

    input.pointerPosition.set(
      ((container.position.x + logicalSize.width / 2) / logicalSize.width) * input.width,
      ((logicalSize.height / 2 - container.position.y) / logicalSize.height) * input.height
    );
    input.wheelDelta.set(0, 32);

    container.tick(1 / 60);

    expect(container.scrollY).toBeCloseTo(32, 5);
  });
});

/**
 * A frame of the runner: the nodes tick, then the layout pass places every row that stands in a flow
 * or hangs on anchors, then the picture is drawn. The scroll has to survive that pass.
 */
describe('ScrollContainer2D with rows placed by the layout', () => {
  const screen = { width: 1000, height: 500 };
  const layOut = (root: Node2D): void => root.applyAnchoredLayoutRecursive(screen, screen);
  const frame = (root: Node2D): void => {
    root.tick(1 / 60);
    layOut(root);
  };
  const row = (id: string): Group2D => new Group2D({ id, width: 200, height: 40 });
  /** Six rows of 40 with gaps of 10 in a window of 100: 290 of content, 190 to scroll. */
  const flowList = (props: Partial<ScrollContainer2DProps> = {}) => {
    const flow = { enabled: true, gap: 10 };
    const list = new ScrollContainer2D({ id: 'list', width: 200, height: 100, flow, ...props });
    const rows = [0, 1, 2, 3, 4, 5].map(i => row(`${list.nodeId}-${i}`));
    for (const each of rows) list.adoptChild(each);
    return { list, rows };
  };
  const ys = (rows: readonly Node2D[]): number[] => rows.map(each => each.position.y);
  const places = [30, -20, -70, -120, -170, -220];
  const scrolledBy = (scroll: number): number[] => places.map(y => y + scroll);

  it('a flow: the rows follow the wheel to the end of the list, and stay there', () => {
    const { list, rows } = flowList();
    const input = new InputService();
    input.width = screen.width;
    input.height = screen.height;
    input.pointerPosition.set(screen.width / 2, screen.height / 2);
    list.input = input;
    const wheel = (delta: number): void => {
      input.wheelDelta.set(0, delta);
      frame(list);
      input.wheelDelta.set(0, 0);
    };

    layOut(list);
    frame(list);
    expect(ys(rows)).toEqual(places);
    expect(list.getMaxScrollY()).toBe(190);

    wheel(60);
    expect(ys(rows)).toEqual(scrolledBy(60));
    frame(list);
    expect(ys(rows)).toEqual(scrolledBy(60));

    wheel(1000);
    for (let i = 0; i < 5; i++) {
      frame(list);
      expect(ys(rows)).toEqual(scrolledBy(190));
      expect([list.scrollY, list.getMaxScrollY()]).toEqual([190, 190]);
    }
  });

  it('a content group pinned to the top and stretched scrolls the same way', () => {
    const list = new ScrollContainer2D({ id: 'list', width: 200, height: 100 });
    const content = new Group2D({
      id: 'content',
      width: 180,
      height: 290,
      position: new Vector2(0, -95),
      layout: { enabled: true, horizontalAlign: 'stretch', verticalAlign: 'top' },
    });
    list.adoptChild(content);
    layOut(list);
    frame(list);
    list.scrollY = 120;
    for (let i = 0; i < 3; i++) {
      frame(list);
      expect([content.position.y, content.width]).toEqual([-95 + 120, 180]);
      expect(list.getMaxScrollY()).toBe(190);
    }
  });

  it('rows placed by hand are not touched: base plus scroll, or where their own script put them', () => {
    const list = new ScrollContainer2D({ id: 'list', width: 200, height: 100 });
    const authored = [30.1, -20.2, -300.7];
    const rows = authored.map((y, i) => {
      const each = row(`row-${i}`);
      each.position.y = y;
      list.adoptChild(each);
      return each;
    });
    layOut(list);
    frame(list);
    list.scrollY = 98.1;
    for (let i = 0; i < 3; i++) {
      frame(list);
      layOut(list);
      expect(ys(rows)).toEqual(authored.map(y => y + 98.1));
    }
    list.tick(1 / 60);
    rows[0].position.y = 3.8; // to the last bit: 3.8 - 98.1 + 98.1 is not 3.8
    layOut(list);
    expect(rows[0].position.y).toBe(3.8);
  });

  it('a background stretched over the window stays behind the rows; taller than it, it scrolls', () => {
    const plate = (id: string, bottom: number): Group2D => {
      const layout = { horizontalAlign: 'stretch', verticalAlign: 'stretch', bottom } as const;
      return new Group2D({ id, layout: { enabled: true, left: 0, right: 0, top: 0, ...layout } });
    };
    const list = new ScrollContainer2D({ id: 'list', width: 200, height: 100 });
    const back = plate('back', 0);
    const content = plate('content', -190); // 290 of rows in a window of 100
    const byHand = row('by-hand');
    for (const child of [back, content, byHand]) list.adoptChild(child);
    layOut(list);
    frame(list);
    for (const scroll of [0, 80, 190, 80]) {
      list.scrollY = scroll;
      for (let i = 0; i < 2; i++) {
        frame(list);
        expect([back.position.y, back.height]).toEqual([0, 100]);
        expect([content.position.y, content.height]).toEqual([-95 + scroll, 290]);
        expect(byHand.position.y).toBe(scroll);
        expect([list.getMaxScrollY(), list.getContentHeight()]).toEqual([190, 290]);
      }
    }
  });

  it.each<[string, boolean, (row: Node2D) => void]>([
    ['another alignment', true, each => (each.verticalAlign = 'center')],
    [
      'other anchors',
      true,
      each =>
        each.setLayoutConfig({ enabled: true, horizontalAlign: 'left', verticalAlign: 'top' }),
    ],
    [
      'anchors for a row placed by hand',
      false,
      each =>
        each.setLayoutConfig({ enabled: true, horizontalAlign: 'left', verticalAlign: 'top' }),
    ],
    ['anchors switched on', false, each => (each.layoutEnabled = true)],
  ])(
    '%s, given to a row while the list is scrolled, leave it in its place',
    (_, anchored, give) => {
      const list = new ScrollContainer2D({ id: 'list', width: 200, height: 100 });
      const rows = places.map((y, i) => {
        const position = new Vector2(0, y);
        const layout = { enabled: anchored, verticalAlign: 'top' } as const;
        return new Group2D({ id: `row-${i}`, width: 200, height: 40, position, layout });
      });
      for (const each of rows) list.adoptChild(each);
      layOut(list);
      frame(list);
      list.scrollY = 60;
      frame(list);
      give(rows[1]);
      frame(list);
      expect(ys(rows)).toEqual(scrolledBy(60));
      list.scrollY = 0;
      frame(list);
      expect(ys(rows)).toEqual(places);
    }
  );

  it('a row put into a scrolled list by hand stands among the others', () => {
    const list = new ScrollContainer2D({ id: 'list', width: 200, height: 100 });
    const rows = places.map((y, i) => Object.assign(row(`row-${i}`), { y }));
    for (const each of rows) {
      each.position.y = each.y;
      list.adoptChild(each);
    }
    frame(list);
    list.scrollY = 60;
    frame(list);
    const add = (y: number): void => {
      const each = row(`row${y}`);
      list.adoptChild(each);
      each.position.y = y;
      rows.push(Object.assign(each, { y }));
    };
    class More extends Script {
      override onStart(): void {
        add(-270);
      }
    }
    list.addComponent(new More('more', 'user:More'));
    frame(list);
    add(-320);
    frame(list);
    const at = [...places, -270, -320];
    expect(ys(rows)).toEqual(at.map(y => y + 60));
    list.scrollY = 0;
    frame(list);
    expect(ys(rows)).toEqual(at);
  });

  it('rows taken off a scrolled list come back by their place in the content', () => {
    const { list, rows } = flowList({ flow: { enabled: false } });
    const put = (each: Node2D, i: number): void => {
      each.position.y = places[i];
      list.adoptChild(each);
    };
    rows.forEach(put);
    frame(list);
    list.scrollY = 60;
    frame(list);

    // Built again under the same ids, in one frame.
    list.remove(...rows);
    const again = rows.map(each => row(each.nodeId));
    again.forEach(put);
    frame(list);
    expect([ys(again), list.getMaxScrollY()]).toEqual([scrolledBy(60), 190]);

    // The same nodes, from a pool, in another order.
    list.remove(...again);
    frame(list);
    const turned = [...again].reverse();
    list.scrollY = 60;
    turned.forEach(put);
    frame(list);
    expect([ys(turned), list.getMaxScrollY()]).toEqual([scrolledBy(60), 190]);

    // One that nobody moved while it was away goes on with the others.
    const [, second] = turned;
    list.disownChild(second);
    list.scrollY = 100;
    frame(list);
    list.adoptChild(second);
    frame(list);
    expect(ys(turned)).toEqual(scrolledBy(100));
  });

  it('a row added again, to come to the front, is where its script puts it', () => {
    const { list, rows } = flowList({ flow: { enabled: false } });
    rows.forEach((each, i) => (each.position.y = places[i]));
    frame(list);
    list.scrollY = 60;
    frame(list);
    const at = scrolledBy(60);

    // Two rows trade places, and the tree follows.
    const [first, second, third, fourth] = rows;
    [first.position.y, second.position.y] = [at[1], at[0]];
    list.adoptChild(first);
    frame(list);
    expect(ys(rows)).toEqual([at[1], at[0], ...at.slice(2)]);
    [first.position.y, second.position.y] = [at[0], at[1]];
    list.add(second, third, first);
    frame(list);
    expect(ys(rows)).toEqual(at);

    // One is raised by the finger that drags it.
    list.adoptChild(fourth);
    for (const moved of [3, 6, 9]) {
      fourth.position.y += 3;
      frame(list);
      expect(fourth.position.y).toBe(at[3] + moved);
    }

    // Taken off and put back twice, it is a new one all the same.
    list.remove(fourth);
    fourth.position.y = places[3];
    list.add(fourth);
    list.add(fourth);
    frame(list);
    expect(ys(rows)).toEqual(at);
  });

  it('attach() keeps a node where it shows: a row dragged out and dropped back, or a new one', () => {
    const screenRoot = new Group2D({ id: 'screen', width: 1000, height: 500 });
    const overlay = new Group2D({ id: 'overlay', position: new Vector2(10, 20) });
    const { list, rows } = flowList({ flow: { enabled: false } });
    screenRoot.add(list, overlay);
    rows.forEach((each, i) => (each.position.y = places[i]));
    frame(screenRoot);
    list.scrollY = 60;
    frame(screenRoot);

    const [first, second] = rows;
    overlay.attach(second);
    second.position.y += 7;
    frame(screenRoot);
    list.attach(second);
    const card = new Group2D({ id: 'card', width: 200, height: 40, position: new Vector2(0, -50) });
    overlay.add(card);
    list.attach(card);
    first.position.y += 5; // one of the list's own, moved and brought to the front
    list.attach(first);
    const at = [places[0] + 5, places[1] + 7, -30 - 60];
    for (const scroll of [60, 60, 100, 0]) {
      list.scrollY = scroll;
      frame(screenRoot);
      [first, second, card].forEach((each, i) =>
        expect(each.position.y).toBeCloseTo(at[i] + scroll, 6)
      );
      expect(ys(rows.slice(2))).toEqual(places.slice(2).map(y => y + scroll));
    }
  });

  it('attach() keeps the rows where they show when all of them were out for some frames', () => {
    const screenRoot = new Group2D({ id: 'screen', width: 1000, height: 500 });
    const overlay = new Group2D({ id: 'overlay' });
    const { list, rows } = flowList({ flow: { enabled: false } });
    screenRoot.add(list, overlay);
    rows.forEach((each, i) => (each.position.y = places[i]));
    frame(screenRoot);
    list.scrollY = 60;
    frame(screenRoot);
    // A shuffle: over the clip, trade places, and back.
    rows.forEach(each => overlay.attach(each));
    frame(screenRoot);
    const shuffled = [...places].reverse();
    rows.forEach((each, i) => (each.position.y = shuffled[i] + 60));
    frame(screenRoot);
    rows.forEach(each => list.attach(each));
    for (const scroll of [60, 60, 100, 0]) {
      list.scrollY = scroll;
      frame(screenRoot);
      expect(ys(rows)).toEqual(shuffled.map(y => y + scroll));
    }
  });

  it('a row anchored right after it is put into a scrolled list stands among the others', () => {
    const list = new ScrollContainer2D({ id: 'list', width: 200, height: 100 });
    const top = { enabled: true, horizontalAlign: 'left', verticalAlign: 'top' } as const;
    const add = (y: number): Group2D => {
      const each = row(`row${y}`);
      list.adoptChild(each);
      each.position.y = y;
      each.setLayoutConfig(top);
      return each;
    };
    const rows = places.map(add);
    frame(list);
    list.scrollY = 60;
    frame(list);
    rows.push(add(-270));
    frame(list);
    expect(ys(rows)).toEqual([...places, -270].map(y => y + 60));
  });

  it('a list in a list: each keeps its own scroll', () => {
    const outer = flowList({ id: 'outer' });
    const inner = flowList({ id: 'inner' });
    outer.list.adoptChild(inner.list); // below its six rows: 390 of content
    layOut(outer.list);
    frame(outer.list);
    expect(outer.list.getMaxScrollY()).toBe(300);
    outer.list.scrollY = 200;
    inner.list.scrollY = 50;
    for (let i = 0; i < 3; i++) {
      frame(outer.list);
      expect(ys(outer.rows)).toEqual(scrolledBy(200));
      expect(inner.list.position.y).toBe(-300 + 200);
      expect(ys(inner.rows)).toEqual(scrolledBy(50));
      expect([outer.list.getMaxScrollY(), inner.list.getMaxScrollY()]).toEqual([300, 190]);
    }
  });

  it('a second pass without a tick between changes nothing, and inside one the list is as long', () => {
    const { list, rows } = flowList();
    layOut(list);
    frame(list);
    list.scrollY = 60;
    frame(list);
    const inside: number[] = [];
    const placeInFlow = list.applyFlowLayout.bind(list);
    list.applyFlowLayout = () => {
      placeInFlow();
      inside.push(list.getMaxScrollY());
    };
    layOut(list);
    layOut(list);
    expect(ys(rows)).toEqual(scrolledBy(60));
    expect([...inside, list.getMaxScrollY()]).toEqual([190, 190, 190]);
  });

  it('an authored scrollY is there on the first frame, which lays out before it ticks', () => {
    const { list, rows } = flowList({ scrollY: 70 });
    layOut(list);
    expect(ys(rows)).toEqual(places);
    list.tick(0);
    frame(list);
    expect(list.scrollY).toBe(70);
    expect(ys(rows)).toEqual(scrolledBy(70));
  });

  it.each(['before', 'after'])(
    'refilled by a script %s its tick, a list keeps its scroll',
    when => {
      const { list, rows } = flowList();
      layOut(list);
      frame(list);
      list.scrollY = 190;
      frame(list);
      const fresh = [0, 1, 2, 3, 4, 5, 6].map(i => row(`fresh-${i}`));
      const refill = (): void => {
        for (const each of rows) each.queueFree();
        for (const each of fresh) list.adoptChild(each);
      };
      if (when === 'before') refill();
      list.tick(1 / 60);
      if (when === 'after') refill();
      NodeBase.flushFreeQueue();
      layOut(list);
      const expected = [...places, -270].map(y => y + 190);
      expect(ys(fresh)).toEqual(expected);
      frame(list);
      expect(ys(fresh)).toEqual(expected);
      expect([list.scrollY, list.getMaxScrollY()]).toEqual([190, 240]);
    }
  );

  it('a scrolled list stretched over the screen keeps its scroll when the screen changes', () => {
    const list = new ScrollContainer2D({
      id: 'list',
      width: 1000,
      height: 500,
      layout: { enabled: true, horizontalAlign: 'stretch', verticalAlign: 'stretch' },
    });
    const content = new Group2D({
      id: 'content',
      width: 1000,
      height: 900,
      position: new Vector2(0, -200),
      layout: { enabled: true, horizontalAlign: 'stretch', verticalAlign: 'top' },
    });
    list.adoptChild(content);
    layOut(list);
    frame(list);
    list.scrollY = 150;
    frame(list);
    const wide = { width: 1200, height: 600 };
    for (let i = 0; i < 3; i++) {
      list.tick(1 / 60);
      list.applyAnchoredLayoutRecursive(wide, screen);
      expect([list.width, list.height, content.width]).toEqual([1200, 600, 1200]);
      expect(content.position.y).toBe(300 - 450 + 150);
      expect([list.scrollY, list.getMaxScrollY()]).toEqual([150, 300]);
    }
  });

  it('a list that grows at the end of its scroll shows no gap under the last row', () => {
    const list = new ScrollContainer2D({ id: 'list', width: 200, height: 100 });
    const content = new Group2D({
      id: 'content',
      width: 200,
      height: 290,
      position: new Vector2(0, -95),
      layout: { enabled: true, verticalAlign: 'top' },
    });
    list.adoptChild(content);
    layOut(list);
    frame(list);
    list.scrollY = 190;
    frame(list);
    for (const height of [120, 140, 160]) {
      list.height = height; // a tween: ahead of the nodes' ticks
      frame(list);
      expect(list.scrollY).toBe(290 - height);
      expect(content.position.y - content.height / 2).toBe(-height / 2);
    }
  });
});

describe('ScrollContainer2D script assignments (reactive schema properties)', () => {
  it('repaints the scrollbar materials immediately, without waiting for a tick', () => {
    // syncScrollbarVisuals() self-heals colours every tick — but only inside the game loop; a
    // script (or the agent, outside play mode) assigning them must not need one.
    const { container } = createScrollContainer();
    const { thumb, track } = getScrollbarMaterials(container);

    container.scrollbarColor = '#ff0000';
    container.scrollbarTrackColor = '#00ff00';

    expect(thumb.color.getHex()).toBe(0xff0000);
    expect(track.color.getHex()).toBe(0x00ff00);
  });

  it('applies the schema clamps to script-assigned numbers', () => {
    const { container } = createScrollContainer();

    container.wheelSensitivity = 0;
    container.scrollbarWidth = 0;
    container.scrollbarMinHeight = 1;

    expect(container.wheelSensitivity).toBe(0.1);
    expect(container.scrollbarWidth).toBe(2);
    expect(container.scrollbarMinHeight).toBe(8);
  });

  it('drops the loaded thumb texture when a script clears the ref, and keeps the field null', () => {
    const { container } = createScrollContainer();
    const { thumb } = getScrollbarMaterials(container);
    const thumbTexture = new Texture();
    container.scrollbarThumbTexture = { type: 'texture', url: 'res://ui/thumb.png' };
    container.setScrollbarThumbTexture(thumbTexture);
    expect(thumb.map).toBe(thumbTexture);

    container.scrollbarThumbTexture = null;

    expect(container.scrollbarThumbTexture).toBeNull();
    expect(thumb.map).toBeNull();
    expect(baseOpacityOf(thumb)).toBeCloseTo(0.92, 5);
  });

  it('installs reactive accessors for every own schema field', () => {
    const { container } = createScrollContainer();
    const names = reactiveSchemaPropertyNames(container);
    for (const expected of [
      'dragScrollEnabled',
      'wheelScrollEnabled',
      'inertiaEnabled',
      'showScrollbar',
      'wheelSensitivity',
      'dragThreshold',
      'inertiaDamping',
      'scrollbarWidth',
      'scrollbarMinHeight',
      'scrollbarInset',
      'scrollbarColor',
      'scrollbarTrackColor',
      'scrollbarThumbTexture',
      'scrollbarTrackTexture',
    ]) {
      expect(names.has(expected), `${expected} should be reactive`).toBe(true);
    }
    // scrollY and the Group2D width/height are class accessors — already reactive by design.
    expect(names.has('scrollY')).toBe(false);
    expect(names.has('width')).toBe(false);
  });
});
