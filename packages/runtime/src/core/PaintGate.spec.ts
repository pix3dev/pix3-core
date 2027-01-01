import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  Color,
  DirectionalLight,
  Group,
  Mesh,
  MeshBasicMaterial,
  PCFShadowMap,
  PerspectiveCamera,
  PlaneGeometry,
  Quaternion,
  Scene,
  ShaderMaterial,
  Texture,
  Vector3,
  type InstancedMesh,
  type WebGLRenderer,
} from 'three';
import { InputService } from './InputService';
import { PaintGate } from './PaintGate';
import type { SceneService } from './SceneService';
import { Script } from './ScriptComponent';
import { assign2DLayers } from './assign-2d-layers';
import { assign2DRenderOrder } from './render-order-2d';
import { Trail2D } from './trail-2d';
import { TooltipBehavior } from '../behaviors/TooltipBehavior';
import { Node2D } from '../nodes/Node2D';
import { NodeBase } from '../nodes/NodeBase';
import { ColorRect2D } from '../nodes/2D/ColorRect2D';
import { Group2D } from '../nodes/2D/Group2D';
import { Sprite2D } from '../nodes/2D/Sprite2D';
import { Bar2D } from '../nodes/2D/UI/Bar2D';
import { InventorySlot2D } from '../nodes/2D/UI/InventorySlot2D';
import { Joystick2D } from '../nodes/2D/UI/Joystick2D';
import { Label2D } from '../nodes/2D/UI/Label2D';
import { ScrollContainer2D } from '../nodes/2D/UI/ScrollContainer2D';
import { Slider2D } from '../nodes/2D/UI/Slider2D';
import { DirectionalLightNode } from '../nodes/3D/DirectionalLightNode';
import { Particles3D } from '../nodes/3D/Particles3D';
import { WorldEnvironment, WorldLook } from '../nodes/WorldEnvironment';
import { installCanvas2DStub, type Canvas2DStubHandle } from '../testing/canvas-2d-stub';

function fakeGl(): WebGLRenderer {
  const properties = new WeakMap<object, object>();
  return {
    domElement: { width: 100, height: 200 },
    toneMapping: 0,
    toneMappingExposure: 1,
    shadowMap: { type: PCFShadowMap },
    getClearAlpha: () => 1,
    getClearColor: (c: Color) => c.set('#000'),
    info: { render: { frame: 0 } },
    properties: {
      get: (o: object) => {
        if (!properties.has(o)) properties.set(o, {});
        return properties.get(o);
      },
    },
  } as unknown as WebGLRenderer;
}

describe('PaintGate: the picture', () => {
  let gl: WebGLRenderer;
  let gate: PaintGate;
  let scene: Scene;
  let mesh: Mesh<PlaneGeometry, MeshBasicMaterial>;
  let camera: PerspectiveCamera;
  const changed = (): boolean => {
    const answer = gate.pictureChanged(scene, [camera], 0);
    if (answer) gate.painted();
    return answer;
  };

  beforeEach(() => {
    gl = fakeGl();
    gate = new PaintGate(gl);
    scene = new Scene();
    camera = new PerspectiveCamera();
    mesh = new Mesh(new PlaneGeometry(), new MeshBasicMaterial({ transparent: true }));
    scene.add(mesh);
    changed(); // the first picture is always painted
  });

  it('says no while nothing the draw reads has moved', () => {
    expect(changed()).toBe(false);
    expect(changed()).toBe(false);
  });

  it.each<[string, () => void]>([
    ['a transform', () => (mesh.position.x += 1e-6)],
    ['a parent transform', () => scene.rotateY(0.1)],
    ['visibility', () => (mesh.visible = false)],
    ['opacity', () => (mesh.material.opacity = 0.5)],
    ['a colour', () => mesh.material.color.set('#123456')],
    ['a swapped texture', () => (mesh.material.map = new Texture())],
    ['vertex data', () => (mesh.geometry.attributes.position.needsUpdate = true)],
    ['a draw range', () => mesh.geometry.setDrawRange(0, 3)],
    ['a new node', () => scene.add(new Mesh(mesh.geometry, mesh.material))],
    ['the camera', () => camera.position.set(0, 0, 5)],
    ['the background', () => (scene.background = new Color('#fff'))],
    ['the canvas size', () => (gl.domElement.width = 50)],
    ['a frame someone else drew', () => (gl.info.render.frame += 1)],
    [
      'a moved camera rig that is hidden',
      () => {
        const rig = new Group();
        rig.visible = false;
        rig.position.x = 5;
        rig.add(camera);
      },
    ],
    [
      'a parent with the same local transform',
      () => {
        const parent = new Group();
        scene.add(parent);
        changed();
        parent.position.x = 5;
        changed();
        changed();
        scene.remove(mesh);
        parent.add(mesh);
        changed();
        scene.add(mesh);
      },
    ],
    [
      'a replaced attribute',
      () => mesh.geometry.setAttribute('position', mesh.geometry.attributes.position.clone()),
    ],
    ['a mesh that throws a shadow', () => (mesh.castShadow = true)],
    ['a billboard roll', () => ((mesh as unknown as { billboardRoll: number }).billboardRoll = 45)],
    ['the background rotation', () => (scene.backgroundRotation.y = 1)],
    ['force()', () => gate.force()],
  ])('says yes once after a change of %s', (_name, change) => {
    change();
    expect(changed()).toBe(true);
    expect(changed()).toBe(false);
  });

  it('follows a late texture upload and uniforms, onBeforeCompile ones too', () => {
    const map = new Texture();
    const uniforms = { uTime: { value: 0 } };
    scene.add(
      new Mesh(
        mesh.geometry,
        new ShaderMaterial({ uniforms: { ...uniforms, uMap: { value: map } } })
      )
    );
    const extra = { value: new Color('#000') };
    (gl.properties.get(mesh.material) as { uniforms?: object }).uniforms = { uGlow: extra };
    changed();
    expect(changed()).toBe(false);
    map.needsUpdate = true;
    expect(changed()).toBe(true);
    uniforms.uTime.value = 1;
    expect(changed()).toBe(true);
    extra.value.set('#fff');
    expect(changed()).toBe(true);
    expect(changed()).toBe(false);
  });

  it('sees a light start to throw shadows, and its bias', () => {
    const sun = new DirectionalLight();
    scene.add(sun);
    changed();
    sun.castShadow = true;
    expect(changed()).toBe(true);
    sun.shadow.bias = 0.01;
    expect(changed()).toBe(true);
    expect(changed()).toBe(false);
  });

  it('sees every shadow setting of a light node change', () => {
    const sun = new DirectionalLightNode({ id: 'sun', name: 'Sun' });
    scene.add(sun);
    changed();
    expect(changed()).toBe(false);
    for (const property of DirectionalLightNode.getPropertySchema().properties) {
      if (property.ui?.group !== 'Shadow' || property.type !== 'number') continue;
      property.setValue(sun, Number(property.getValue(sun)) / 2 + 0.25);
      expect(changed(), property.name).toBe(true);
      expect(changed()).toBe(false);
    }
  });

  it('rests while a shadow box follows a target that stands still', () => {
    const sun = new DirectionalLightNode({ id: 'sun', name: 'Sun' });
    sun.rotation.set(-0.7, 0.3, 0.2);
    const hero = new Group();
    scene.add(sun, hero);
    sun.setShadowFollowTarget(hero);
    const step = (x: number): boolean => {
      hero.position.x = x;
      sun.followShadowTarget();
      return changed();
    };
    expect(step(13.7)).toBe(true);
    for (let frame = 0; frame < 5; frame += 1) expect(step(13.7)).toBe(false);
  });

  it('sees every setting of a WorldEnvironment change', () => {
    const node = new WorldEnvironment({ id: 'env', name: 'World' });
    const look = new WorldLook(scene, gl);
    const common = NodeBase.getPropertySchema().properties.map(({ name }) => name);
    const settings = WorldEnvironment.getPropertySchema().properties.filter(
      ({ name }) => !common.includes(name)
    );
    expect(settings).toHaveLength(15);
    const seen = (what: string): void => {
      look.apply([node]);
      expect(changed(), what).toBe(true);
      expect(changed(), what).toBe(false);
    };
    seen('the node'); // its own colour object, the same colour
    node.fog = 'linear';
    seen('fog');
    node.environmentIntensity = 2;
    seen('the light of a flat colour');
    for (const { name, type, ui, getValue, setValue } of settings) {
      if (name === 'fog' || name === 'background') continue;
      if (name === 'backgroundImage') {
        node.background = 'image'; // not loaded yet: the flat colour
        seen(name);
        node.image = new Texture();
        seen('the loaded image');
        continue;
      }
      if (name === 'skyTopColor') {
        node.background = 'sky';
        seen('the sky');
      }
      if (name === 'fogDensity') {
        node.fog = 'exponential';
        seen('the other fog');
      }
      const options = (ui?.options ?? []) as string[];
      const other = { color: '#123456', enum: options.at(-1), number: Number(getValue(node)) / 2 };
      setValue(node, other[type as keyof typeof other]);
      seen(name);
    }
  });

  it('does not look at what is hidden', () => {
    const popup = new Group();
    popup.visible = false;
    const inside = new Mesh(mesh.geometry, mesh.material);
    popup.add(inside);
    scene.add(popup);
    changed();
    inside.position.x = 5;
    expect(changed()).toBe(false);
  });

  it('always paints a mesh with its own onBeforeRender', () => {
    mesh.onBeforeRender = () => {};
    expect(changed()).toBe(true);
    expect(changed()).toBe(true);
  });

  it('never leaves the last frame of a long animation unpainted', () => {
    for (let length = 1; length < 40; length++) {
      let painted = mesh.position.x;
      for (let i = 0; i < length; i++) {
        mesh.position.x += 1;
        if (changed()) painted = mesh.position.x;
      }
      for (let i = 0; i < 12; i++) if (changed()) painted = mesh.position.x;
      expect(painted).toBe(mesh.position.x);
      expect(changed()).toBe(false);
    }
  });
});

/**
 * A write that only repeats a value (a rebuilt patch, `needsUpdate`, NaN in a position) reads as a
 * new picture, and one node that makes it every frame keeps the whole screen painting.
 */
describe('PaintGate: a screen where nothing moves', () => {
  let canvas: Canvas2DStubHandle;
  beforeAll(() => {
    canvas = installCanvas2DStub();
  });
  afterAll(() => canvas.uninstall());

  const screen = { width: 1000, height: 500 };
  /** `root` on screen: each call is a frame of the runner and answers whether it was painted. */
  const show = (root: NodeBase): (() => boolean) => {
    const scene = new Scene();
    scene.add(root);
    const gate = new PaintGate(fakeGl());
    return () => {
      root.tick(1 / 60);
      if (root instanceof Node2D) root.applyAnchoredLayoutRecursive(screen, screen);
      assign2DLayers([root]);
      assign2DRenderOrder([root]);
      const paint = gate.pictureChanged(scene, [], 0);
      if (paint) {
        // the draw turns billboards and builds ribbons, after the question
        if (root instanceof Particles3D)
          root.syncRenderState(new Quaternion(), new Vector3(0, 0, 5));
        gate.painted();
      }
      return paint;
    };
  };

  const burst = (lifetime: number): NodeBase => {
    const emitter = new Particles3D({ id: 'n', emissionRate: 0, lifetime, trailEnabled: true });
    emitter.emitBurstAt(new Vector3(), 3);
    return emitter;
  };
  const stoppedBall = (): NodeBase => {
    const world = new Group2D({ id: 'n' });
    const ball = new Group2D({ id: 'ball' });
    world.adoptChild(ball);
    world.adoptChild(new Trail2D({ id: 'trail' }, ball, { lifeSec: 0.2 }));
    world.tick(1 / 60);
    ball.position.x = 40;
    return world;
  };

  const rect = (id: string): Node2D => new ColorRect2D({ id, width: 200, height: 80 });
  const clipped = (inside: Node2D): Node2D => {
    const group = new Group2D({ id: 'group', width: 150, height: 70, clipChildren: true });
    group.adoptChild(inside);
    return group;
  };
  const scrolledList = (props: object = {}, last: Node2D = rect('last')): Node2D => {
    const flow = { enabled: true, gap: 5 };
    const list = new ScrollContainer2D({
      id: 'n',
      width: 200,
      height: 100,
      scrollY: 50,
      flow,
      ...props,
    });
    for (const row of [rect('first'), rect('second'), last]) list.adoptChild(row);
    return list;
  };

  /** `node` with a script that assigns the same values every frame, as a HUD copies its model. */
  const rewritten = (node: Node2D, values: object): Node2D => {
    class Copy extends Script {
      override onUpdate(): void {
        Object.assign(node, values);
      }
    }
    node.addComponent(new Copy('copy', 'user:Copy'));
    return node;
  };
  const hovered = (): Node2D => {
    const icon = rect('icon');
    icon.input = new InputService(); // its mouse rests at 0, 0
    const tip = TooltipBehavior.create('What every action costs', 0);
    tip.input = icon.input;
    let frame = 0;
    tip.scene = {
      get frame() {
        return (frame += 1);
      },
      getRootNodes: () => [icon],
    } as unknown as SceneService;
    icon.addComponent(tip);
    return icon;
  };

  it.each<[string, () => NodeBase]>([
    ['a floating joystick nobody touches', () => new Joystick2D({ id: 'n', floating: true })],
    [
      'a floating joystick held still',
      () => {
        const stick = new Joystick2D({ id: 'n', floating: true });
        stick.invokeInteraction('setStick', { dir: 'right' });
        return stick;
      },
    ],
    ['an emitter whose particles and trails are gone', () => burst(0.1)],
    ['a trail whose target has stopped', () => stoppedBall()],
    ['a scrolled list in a clipping group', () => clipped(scrolledList())],
    ['a clipping group in a scrolled list', () => scrolledList({}, clipped(rect('inside')))],
    ['a list told to clip its children, too', () => scrolledList({ clipChildren: true })],
    [
      'a bar given the same range',
      () => rewritten(new Bar2D({ id: 'n' }), { minValue: 0, maxValue: 80 }),
    ],
    [
      'a slider given the same range',
      () => rewritten(new Slider2D({ id: 'n' }), { minValue: 0, maxValue: 80 }),
    ],
    [
      'a label given the same box',
      () => rewritten(new Label2D({ id: 'n', label: 'Coins' }), { width: 90, height: 30 }),
    ],
    [
      'a slot given the same count',
      () => rewritten(new InventorySlot2D({ id: 'n' }), { quantity: 3 }),
    ],
    ['a bar with an empty range', () => new Bar2D({ id: 'n', minValue: 5, maxValue: 5 })],
    ['a slider with an empty range', () => new Slider2D({ id: 'n', minValue: 5, maxValue: 5 })],
    ['an open tooltip', () => hovered()],
    [
      'a stretched sprite whose picture never came',
      () => {
        const layout = { enabled: true, horizontalAlign: 'stretch', left: 0, right: 0 } as const;
        return new Sprite2D({ id: 'n', layout });
      },
    ],
  ])('%s reads the same', (_name, make) => {
    const root = make();
    const frame = show(root);
    expect(frame()).toBe(true);
    // the first frames may settle, and a busy start is painted a few frames without looking
    for (let i = 0; i < 30; i++) frame();
    expect(Array.from({ length: 10 }, frame)).not.toContain(true);
    // and not because a script threw: that one is switched off
    expect(root.components.filter(component => !component.enabled)).toEqual([]);
  });

  const instances = (root: NodeBase): number =>
    (root.getObjectByProperty('isInstancedMesh', true) as InstancedMesh).count;
  const ribbon = (root: NodeBase): number =>
    (root.getObjectByProperty('isMesh', true) as Mesh).geometry.drawRange.count;
  it.each<[string, () => NodeBase, (root: NodeBase) => number]>([
    ['particle', () => burst(0.3), instances],
    ['bit of a trail', () => stoppedBall(), ribbon],
  ])('paints until the last %s is gone, and the frame without it', (_name, make, drawn) => {
    const root = make();
    const frame = show(root);
    let onScreen = Number.NaN;
    for (let i = 0; i < 60; i++) {
      const paint = frame();
      if (paint) onScreen = drawn(root);
      expect(onScreen).toBe(drawn(root));
      if (i === 5) expect(onScreen).toBeGreaterThan(0);
      if (drawn(root) > 0) expect(paint).toBe(true);
    }
    expect(onScreen).toBe(0);
  });
});

describe('PaintGate: the cap', () => {
  const paintsPerSec = (
    hz: number,
    maxFps: number,
    cadence: 'even' | 'strict' = 'even'
  ): number => {
    const gate = new PaintGate(fakeGl());
    let paints = 0;
    for (let i = 0; i < hz * 3; i++) {
      gate.frame(1000 + ((i + 0.05 * Math.sin(i * 7)) * 1000) / hz); // a little timer jitter
      const paint = gate.capAllows(maxFps, cadence, false);
      if (paint && i >= hz) paints += 1; // after a second of learning the screen's rate
    }
    return Math.round(paints / 2);
  };

  it.each([
    [30, 30],
    [60, 60],
    [90, 90],
    [120, 60],
    [144, 72],
  ])('paints evenly on a %i Hz screen: %i a second', (hz, fps) => {
    expect(Math.abs(paintsPerSec(hz, 60) - fps)).toBeLessThanOrEqual(1);
  });

  it('strict holds 60 on a 90 Hz screen', () => {
    expect(Math.abs(paintsPerSec(90, 60, 'strict') - 60)).toBeLessThanOrEqual(2);
  });

  it('lets a press through at once', () => {
    const gate = new PaintGate(fakeGl());
    let refused = 0;
    for (let i = 0; i < 60; i++) {
      gate.frame(1000 + (i * 1000) / 120);
      if (!gate.capAllows(60, 'even', false)) refused += 1;
    }
    expect(refused).toBeGreaterThan(10);
    gate.frame(1000 + 60 * (1000 / 120));
    gate.capAllows(60, 'even', true);
    gate.frame(1000 + 61 * (1000 / 120));
    expect(gate.capAllows(60, 'even', true)).toBe(true);
  });
});
