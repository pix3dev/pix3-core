import { beforeEach, describe, expect, it } from 'vitest';
import {
  Color,
  DirectionalLight,
  Group,
  Mesh,
  MeshBasicMaterial,
  PerspectiveCamera,
  PlaneGeometry,
  Scene,
  ShaderMaterial,
  Texture,
  type WebGLRenderer,
} from 'three';
import { PaintGate } from './PaintGate';

function fakeGl(): WebGLRenderer {
  const properties = new WeakMap<object, object>();
  return {
    domElement: { width: 100, height: 200 },
    toneMapping: 0,
    toneMappingExposure: 1,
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
