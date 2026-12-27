import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  AdditiveBlending,
  NormalBlending,
  Vector3,
  type Material,
  type Mesh,
  type Object3D,
} from 'three';

import { SceneService, type SceneServiceDelegate } from './SceneService';
import { GameTime } from './GameTime';
import { InputService } from './InputService';
import {
  BURST_MAX_PARTICLES,
  FloatText2D,
  JUICE_EFFECT_Z_INDEX,
  ParticleBurst2D,
} from './juice-transients';
import { NodeBase } from '../nodes/NodeBase';
import { Camera2D } from '../nodes/2D/Camera2D';
import { Group2D } from '../nodes/2D/Group2D';
import { CanvasLayer2D } from '../nodes/2D/CanvasLayer2D';
import { Sprite2D } from '../nodes/2D/Sprite2D';
import { ColorRect2D } from '../nodes/2D/ColorRect2D';
import { assign2DRenderOrder } from './render-order-2d';
import { LAYER_2D } from '../constants';
import { SeededRandom } from './seeded-random';
import type { AudioService } from './AudioService';
import type { AssetLoader } from './AssetLoader';
import type { ResourceManager } from './ResourceManager';

interface Harness {
  service: SceneService;
  root: Group2D;
  hud: CanvasLayer2D;
  target: Sprite2D;
}

function makeHarness(scene?: NodeBase[]): Harness {
  const gameTime = new GameTime();
  const root = new Group2D({ id: 'world', name: 'World' });
  const target = new Sprite2D({ id: 'bumper', name: 'bumper' });
  target.position.set(120, -40, 0);
  root.adoptChild(target);
  const hud = new CanvasLayer2D({ id: 'hud', name: 'HUD' });
  const roots = scene ?? [root, hud];

  const service = new SceneService();
  const delegate: SceneServiceDelegate = {
    getActiveCameraNode: () => null,
    getActiveCamera2DNode: () => null,
    getInputService: () => new InputService(),
    getUICamera: () => null,
    getLogicalCameraSize: () => ({ width: 1080, height: 1920 }),
    setActiveCameraNode: () => undefined,
    findNodeById: id => roots.map(node => node.findById(id)).find(Boolean) ?? null,
    getRootNodes: () => roots,
    getAudioService: () => null as unknown as AudioService,
    getAssetLoader: () => null as unknown as AssetLoader,
    getResourceManager: () => null as unknown as ResourceManager,
    getECSService: () => null,
    getGameTime: () => gameTime,
    raycastViewport: () => null,
    reportFrameProfilerActivities: () => undefined,
    loadAndStartScene: () => Promise.resolve(),
  };
  service.setDelegate(delegate);

  return { service, root, hud, target };
}

/** Advance every root a frame at a time, draining queueFree like the SceneRunner does. */
function advance(roots: NodeBase[], seconds: number, step = 1 / 60): void {
  for (let elapsed = 0; elapsed < seconds; elapsed += step) {
    for (const root of roots) {
      root.tick(step);
    }
    NodeBase.flushFreeQueue();
  }
}

describe("scene.juice.shake('camera2d') without a Camera2D (core-tests/game16)", () => {
  it("shakes the starter's design-area: the HUD and the game, not the background", () => {
    const { service, root } = makeHarness();
    const area = new Group2D({ id: 'design-area', name: 'Design Area' });
    root.adoptChild(area);
    const effect = service.juice.shake('camera2d', { amplitude: 10, duration: 0.2 });
    expect(effect).not.toBeNull();
    expect(effect?.node).toBe(area);
  });
});

describe('scene.juice.burst', () => {
  it('spawns into the 2D tree at the target position and frees itself when the particles die', () => {
    const { service, root } = makeHarness();

    // Resolved by node NAME — the same query form a script would use.
    const burst = service.juice.burst('bumper', { lifeSec: 0.2, count: 6 });

    expect(burst).toBeInstanceOf(ParticleBurst2D);
    // Hosted by the target's top-most 2D ancestor (so it outlives the target and
    // paints above the root's content as the last child), positioned on the target.
    expect(burst!.parent).toBe(root);
    expect(root.children[root.children.length - 1]).toBe(burst);
    expect(burst!.position.x).toBeCloseTo(120, 6);
    expect(burst!.position.y).toBeCloseTo(-40, 6);
    // 2D pass invariants: on the 2D layer, no depth test (paint order only).
    // `children` is declared NodeBase[] but also holds the node's plain visual meshes.
    const visuals = burst!.children as unknown as Object3D[];
    const mesh = visuals.find(child => !(child instanceof NodeBase)) as Mesh | undefined;
    expect(mesh).toBeDefined();
    expect(mesh!.layers.isEnabled(LAYER_2D)).toBe(true);
    const material = mesh!.material as Material;
    expect(material.depthTest).toBe(false);
    expect(material.transparent).toBe(true);

    // Longest particle lives 1.3× lifeSec; a second of frames buries that.
    advance([root], 1);

    expect(burst!.aliveCount).toBe(0);
    expect(root.children).not.toContain(burst);
  });

  it('clamps the options instead of trusting them', () => {
    const { service } = makeHarness();

    const huge = service.juice.burst('bumper', { count: 100000 });
    expect(huge!.particleCount).toBe(BURST_MAX_PARTICLES);

    const tiny = service.juice.burst('bumper', { count: -5 });
    expect(tiny!.particleCount).toBe(1);

    const garbage = service.juice.burst('bumper', {
      count: Number.NaN,
      lifeSec: Number.NaN,
      speed: Number.POSITIVE_INFINITY,
    });
    // Non-finite input falls back to the defaults rather than producing NaN geometry.
    expect(garbage!.particleCount).toBe(14);
    const positions = (
      garbage as unknown as {
        positionAttribute: { array: Float32Array };
      }
    ).positionAttribute.array;
    expect(Array.from(positions).every(value => Number.isFinite(value))).toBe(true);
  });

  it('moves the particles along the requested cone and applies gravity', () => {
    const { service, root } = makeHarness();

    // A degenerate cone (spread 0, direction 0) makes the motion predictable:
    // every particle flies along +X at 55–100% of `speed`.
    const burst = service.juice.burst(
      { x: 0, y: 0 },
      { spread: 0, direction: 0, speed: 1000, gravityY: -2000, count: 8, lifeSec: 5 }
    )!;

    const centers = (): { x: number; y: number }[] => {
      const array = (burst as unknown as { positionAttribute: { array: Float32Array } })
        .positionAttribute.array;
      const result: { x: number; y: number }[] = [];
      for (let i = 0; i < burst.particleCount; i++) {
        let x = 0;
        let y = 0;
        for (let corner = 0; corner < 4; corner++) {
          x += array[(i * 4 + corner) * 3];
          y += array[(i * 4 + corner) * 3 + 1];
        }
        result.push({ x: x / 4, y: y / 4 });
      }
      return result;
    };

    expect(centers().every(p => p.x === 0 && p.y === 0)).toBe(true);

    advance([root], 0.1, 0.05); // two 50 ms frames

    for (const point of centers()) {
      // 0.1 s at 550–1000 px/s along +X.
      expect(point.x).toBeGreaterThan(50);
      expect(point.x).toBeLessThan(101);
      // Gravity is the only vertical force, and it pulls down.
      expect(point.y).toBeLessThan(0);
    }
  });

  it('accepts a raw 2D world point and keeps the effect out of the HUD band', () => {
    const { service, root, hud } = makeHarness();

    const burst = service.juice.burst({ x: -200, y: 300 });

    // No anchor node → the last non-CanvasLayer2D root (game content, so it blooms).
    expect(burst!.parent).toBe(root);
    expect(hud.children).toHaveLength(0);
    expect(burst!.position.x).toBeCloseTo(-200, 6);
    expect(burst!.position.y).toBeCloseTo(300, 6);
  });

  it('gives a point without a node to a root on screen, or says that nobody sees it (Lakes)', () => {
    // A 3D game: its whole 2D side is the HUD and the screens waiting hidden behind it.
    const hud = new CanvasLayer2D({ id: 'hud', name: 'HUD' });
    const help = new CanvasLayer2D({ id: 'help', name: 'Help' });
    help.visible = false;
    const { service } = makeHarness([new NodeBase({ id: 'table', name: 'Table' }), hud, help]);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    expect(service.juice.burst({ x: 0, y: 0 })!.parent).toBe(hud);
    expect(warn).not.toHaveBeenCalled();

    hud.visible = false;
    expect(service.juice.burst({ x: 0, y: 0 })!.parent).toBe(help);
    service.juice.burst({ x: 0, y: 0 });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toContain('"Help" is hidden');
    // Asked for by its node, a hidden place is the game's choice.
    service.juice.burst({ x: 0, y: 0, in: help });
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  it('never rides on the camera, wherever that stands among the roots', () => {
    const board = new Group2D({ id: 'board', name: 'Board' });
    const camera = new Camera2D({ id: 'camera', name: 'Camera' });
    const { service } = makeHarness([board, camera, new CanvasLayer2D({ id: 'hud', name: 'HUD' })]);
    expect(service.juice.burst({ x: 0, y: 0 })!.parent).toBe(board);
  });

  it('leaves a point in the game content, hidden or not, when a scene has any', () => {
    const { service, root } = makeHarness();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    root.visible = false; // the board under a full-screen menu: its sparks stay with it
    expect(service.juice.burst({ x: 0, y: 0 })!.parent).toBe(root);
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  it("takes a point in a node's own space: {x, y, in} (core-tests/game12)", () => {
    const { service, root } = makeHarness();
    // A board inside a design area that the safe area moved down by 18.
    const area = new Group2D({ id: 'design-area', name: 'Design Area' });
    area.position.set(0, -18, 0);
    const board = new Group2D({ id: 'board', name: 'board' });
    board.position.set(0, -100, 0);
    area.adoptChild(board);
    root.adoptChild(area);

    const burst = service.juice.burst({ x: 60, y: 60, in: 'board' })!;
    const world = burst.getWorldPosition(new Vector3());
    expect(world.x).toBeCloseTo(60, 6);
    expect(world.y).toBeCloseTo(60 - 100 - 18, 6);
    // A node instance works as the frame too.
    const origin = service.juice.burst({ x: 0, y: 0, in: board })!;
    expect(origin.getWorldPosition(new Vector3()).y).toBeCloseTo(-118, 6);
    expect(service.juice.burst({ x: 0, y: 0, in: 'nowhere' })).toBeNull();
  });

  it("sits above the game's own z values by default, an explicit zIndex wins (core-tests/game13)", () => {
    const { service } = makeHarness();
    expect(service.juice.burst({ x: 0, y: 0 })!.zIndex).toBe(JUICE_EFFECT_Z_INDEX);
    expect(service.juice.burst({ x: 0, y: 0 }, { zIndex: 5 })!.zIndex).toBe(5);
  });

  it('keeps a HUD-anchored burst inside the overlay band', () => {
    const { service, hud } = makeHarness();
    const chip = new Sprite2D({ id: 'score-chip', name: 'score-chip' });
    hud.adoptChild(chip);

    const burst = service.juice.burst(chip);

    expect(burst!.parent).toBe(hud);
  });

  it('keeps a burst anchored inside a nested overlay layer in that layer (core-tests/game10)', () => {
    // A `scenes/ui/` result card instanced under the game root with a CanvasLayer2D root: an
    // effect on its button belongs to the card's band, not the game root's main band under it.
    const { service, root } = makeHarness();
    const card = new CanvasLayer2D({ id: 'result-card', name: 'Result Card' });
    const button = new Sprite2D({ id: 'again', name: 'again' });
    card.adoptChild(button);
    root.adoptChild(card);

    expect(service.juice.burst(button)!.parent).toBe(card);
    // The board's effects stay in the main band, under the card.
    expect(service.juice.burst('bumper')!.parent).toBe(root);
  });

  it('paints a burst anchored inside a result card above the whole card (core-tests/game18)', () => {
    // The win confetti: the card is a `scenes/ui/` overlay (a CanvasLayer2D) over the board, with
    // a full-screen dim, a panel and a title. A burst at a point in the card's title lands in the
    // card's band and draws over every node of the card, the panel included.
    const { service, root } = makeHarness();
    const card = new CanvasLayer2D({ id: 'result-card', name: 'Result Card' });
    const dim = new ColorRect2D({ id: 'dim', name: 'dim', width: 1080, height: 1920 });
    const panel = new ColorRect2D({ id: 'panel', name: 'panel', width: 900, height: 700 });
    const title = new Sprite2D({ id: 'title', name: 'title' });
    title.position.set(0, 220, 0);
    panel.adoptChild(title);
    card.adoptChild(dim);
    card.adoptChild(panel);
    root.adoptChild(card);

    const burst = service.juice.burst({ x: 0, y: 0, in: 'title' }, { count: 8 });
    expect(burst!.parent).toBe(card);
    advance([root], 1 / 60);
    assign2DRenderOrder([root]);

    const ordersOf = (node: Object3D): number[] => {
      const orders: number[] = [];
      node.traverse(child => {
        if ((child as Mesh).isMesh) orders.push(child.renderOrder);
      });
      return orders;
    };
    const cardTop = Math.max(...ordersOf(dim), ...ordersOf(panel), ...ordersOf(title));
    const burstOrders = ordersOf(burst!);
    expect(burstOrders.length).toBeGreaterThan(0);
    expect(Math.min(...burstOrders)).toBeGreaterThan(cardTop);
  });

  it('returns null for an unresolvable target', () => {
    const { service } = makeHarness();
    expect(service.juice.burst('does-not-exist')).toBeNull();
  });
});

describe('scene.juice.floatText', () => {
  // happy-dom has no canvas 2D context, so Label2D text layout needs a stub.
  let originalGetContext: typeof HTMLCanvasElement.prototype.getContext;

  beforeAll(() => {
    originalGetContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function stub(kind: string) {
      if (kind !== '2d') {
        return null;
      }
      return {
        setTransform: () => {},
        scale: () => {},
        fillRect: () => {},
        fillText: () => {},
        strokeText: () => {},
        clearRect: () => {},
        save: () => {},
        restore: () => {},
        measureText: (text: string) => ({ width: text.length * 8 }),
        fillStyle: '',
        strokeStyle: '',
        lineWidth: 0,
        shadowColor: '',
        shadowBlur: 0,
        font: '',
        textAlign: 'center',
        textBaseline: 'middle',
      } as unknown as CanvasRenderingContext2D;
    } as typeof HTMLCanvasElement.prototype.getContext;
  });

  afterAll(() => {
    HTMLCanvasElement.prototype.getContext = originalGetContext;
  });

  it('floatText passes weight and a contrast outline through to the label', () => {
    const text = new FloatText2D({ id: 't' }, '+30', {
      fontWeight: 900,
      outlineWidth: 4,
      outlineColor: '#102030',
    });
    expect(text.labelFontWeight).toBe(900);
    expect(text.outlineWidth).toBe(4);
    expect(text.outlineColor).toBe('#102030');
    expect(new FloatText2D({ id: 'u' }, 'x').outlineWidth).toBe(0);
  });

  it('rises, fades and frees itself with the default options', () => {
    const { service, root, target } = makeHarness();

    const popup = service.juice.floatText('+100', { at: target });

    expect(popup).toBeInstanceOf(FloatText2D);
    expect(popup!.parent).toBe(root);
    expect(popup!.getDisplayText()).toBe('+100');
    expect(popup!.position.y).toBeCloseTo(-40, 6);

    // Half the default 0.8 s life: risen part-way, still fully opaque or fading.
    advance([root], 0.4);
    expect(popup!.position.y).toBeGreaterThan(-40);
    expect(root.children).toContain(popup);

    advance([root], 0.6);
    expect(root.children).not.toContain(popup);
  });

  it('unset sizes grow with the design (1080 short side = ×2); explicit ones stay design px', () => {
    const { service } = makeHarness();
    expect(service.juice.floatText('+1')!.labelFontSize).toBe(56);
    expect(service.juice.floatText('+1', { fontSizePx: 30 })!.labelFontSize).toBe(30);
  });

  it('pops from half size, not from a speck (core-tests/game10)', () => {
    const { service } = makeHarness();
    const popup = service.juice.floatText('NICE!', { durationSec: 1 })!;
    popup.tick(1 / 60);
    expect(popup.scale.x).toBeGreaterThan(0.5);
    expect(popup.scale.x).toBeLessThan(1);
  });

  it("a float text sits above the game's own z values by default (core-tests/game13)", () => {
    const { service } = makeHarness();
    expect(service.juice.floatText('+120')!.zIndex).toBe(JUICE_EFFECT_Z_INDEX);
  });

  it('never participates in picking', () => {
    const { service, target } = makeHarness();
    const popup = service.juice.floatText('MISS', { at: target })!;
    expect(popup.isPointInBounds()).toBe(false);
  });

  it('applies the style options and pads the canvas for the glow', () => {
    const { service } = makeHarness();

    const plain = service.juice.floatText('+1', { fontSizePx: 40 })!;
    const glowing = service.juice.floatText('+1', {
      fontSizePx: 40,
      color: '#ffcf33',
      glow: true,
      glowStrength: 3,
    })!;

    expect(glowing.labelColor).toBe('#ffcf33');
    expect(glowing.glowColor).toBe('#ffcf33');
    expect(glowing.glowStrength).toBe(3);
    expect(plain.glowStrength).toBe(0);
    // The glow bleed grows the label box so the blur is not clipped.
    const boxOf = (label: FloatText2D): number =>
      (label as unknown as { renderState: { boxWidth: number } | null }).renderState?.boxWidth ?? 0;
    expect(boxOf(glowing)).toBeGreaterThan(boxOf(plain));
  });

  it('drops an empty string and an unresolvable anchor', () => {
    const { service } = makeHarness();
    expect(service.juice.floatText('')).toBeNull();
    expect(service.juice.floatText('+1', { at: 'nope' })).toBeNull();
  });
});

describe('ParticleBurst2D is drawn (front faces, its own blending)', () => {
  const meshOf = (burst: ParticleBurst2D): Mesh =>
    (burst.children as Object3D[]).find(child => (child as Mesh).isMesh === true) as Mesh;

  it('every triangle faces the 2D camera (+Z): a single-sided material culls the others', () => {
    const burst = new ParticleBurst2D({ id: 'b' }, { count: 3 });
    const mesh = meshOf(burst);
    const position = mesh.geometry.getAttribute('position');
    const index = mesh.geometry.getIndex();
    expect(index).not.toBeNull();
    for (let i = 0; i < index!.count; i += 3) {
      const [a, b, c] = [index!.getX(i), index!.getX(i + 1), index!.getX(i + 2)];
      const abx = position.getX(b) - position.getX(a);
      const aby = position.getY(b) - position.getY(a);
      const acx = position.getX(c) - position.getX(a);
      const acy = position.getY(c) - position.getY(a);
      expect(abx * acy - aby * acx, `triangle ${i / 3}`).toBeGreaterThan(0);
    }
  });

  it('blends normally by default, additively on request (core-tests/game14)', () => {
    // Added over bright sprites the sparks burned out to white: additive is the opt-in neon look.
    const normal = meshOf(new ParticleBurst2D({ id: 'n' })).material as Material;
    const additive = meshOf(new ParticleBurst2D({ id: 'a' }, { additive: true }))
      .material as Material;
    expect(normal.blending).toBe(NormalBlending);
    expect(additive.blending).toBe(AdditiveBlending);
  });

  it('draws its sparks from the random source it is given: a seeded run repeats them', () => {
    const positions = (seed: number) => {
      const stream = new SeededRandom(seed);
      const burst = new ParticleBurst2D({ id: `s${seed}` }, { count: 4 }, () => stream.next());
      burst.tick(0.05);
      return Array.from(
        (meshOf(burst).geometry.getAttribute('position').array as Float32Array).slice(0, 8)
      );
    };
    expect(positions(7)).toEqual(positions(7));
    expect(positions(7)).not.toEqual(positions(8));
  });
});
