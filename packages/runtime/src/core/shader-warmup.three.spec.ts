import { describe, expect, it } from 'vitest';
import {
  ACESFilmicToneMapping,
  DirectionalLight,
  Fog,
  Mesh,
  MeshBasicMaterial,
  MeshLambertMaterial,
  MeshStandardMaterial,
  PerspectiveCamera,
  Plane,
  PlaneGeometry,
  Scene,
  ShaderMaterial,
  Texture,
  UVMapping,
  Vector3,
  type Material,
  type WebGLRenderer,
} from 'three';
import { GeometryMesh } from '../nodes/3D/GeometryMesh';
import { WorldEnvironment, WorldLook } from '../nodes/WorldEnvironment';
import { flatPass } from './flat-pass';
import { ProgramKeeper } from './program-keeper';
import { realRenderer } from '../testing/real-renderer';

function harness(): {
  gl: WebGLRenderer;
  scene: Scene;
  hold: (mesh: Mesh) => unknown[];
  draw: (...meshes: Mesh[]) => void;
  programOf: (material: Material) => unknown;
} {
  const gl = realRenderer();
  const keeper = new ProgramKeeper(gl);
  const scene = new Scene();
  const camera = new PerspectiveCamera();
  return {
    gl,
    scene,
    hold: mesh => keeper.hold([mesh], camera, scene),
    draw: (...meshes) => {
      scene.add(...meshes);
      gl.render(scene, camera);
      scene.remove(...meshes);
    },
    programOf: material =>
      (gl.properties.get(material) as { currentProgram?: unknown }).currentProgram,
  };
}

const mesh = (material: Material): Mesh => {
  const made = new Mesh(new PlaneGeometry(), material);
  made.frustumCulled = false;
  return made;
};

describe('the shader warm-up on the real three.js renderer', () => {
  it('links the program the draw uses, also right after a clipped draw', () => {
    const { gl, hold, draw, programOf } = harness();
    draw(mesh(new MeshBasicMaterial({ clippingPlanes: [new Plane(new Vector3(0, 1, 0))] })));
    const plain = mesh(new MeshBasicMaterial());
    const [program] = hold(plain);
    const linked = gl.info.programs!.length;
    draw(plain);
    expect(program).toBeDefined();
    expect(programOf(plain.material as Material)).toBe(program);
    expect(gl.info.programs).toHaveLength(linked);
  });

  it('links for the look of a WorldEnvironment, whose numbers then link nothing', () => {
    const { gl, scene, hold, draw, programOf } = harness();
    gl.shadowMap.enabled = true;
    const sun = new DirectionalLight();
    sun.castShadow = true;
    scene.add(sun, sun.target);
    const world = new WorldEnvironment({
      id: 'world',
      fog: 'linear',
      toneMapping: 'neutral',
      shadowType: 'vsm',
    });
    const look = new WorldLook(scene, gl);
    const box = mesh(new MeshLambertMaterial());
    box.castShadow = box.receiveShadow = true;
    scene.add(box);
    look.apply([world]);
    const [program] = hold(box);
    draw(box);
    expect(programOf(box.material as Material)).toBe(program);
    const linked = gl.info.programs!.length;
    Object.assign(world, { fogFar: 50, fogColor: '#f00', exposure: 2, backgroundColor: '#0f0' });
    look.apply([world]);
    draw(box);
    expect(programOf(box.material as Material)).toBe(program);
    expect(gl.info.programs).toHaveLength(linked);
  });

  it('lights with a sky from the first frame, frees its maps, makes them again after a lost context', () => {
    const { gl, scene, hold, draw, programOf } = harness();
    const world = new WorldEnvironment({
      id: 'world',
      background: 'sky',
      environmentIntensity: 1,
    });
    const look = new WorldLook(scene, gl);
    const box = mesh(new MeshStandardMaterial());
    look.apply([world]);
    const [program] = hold(box);
    const held = gl.info.programs!.length;
    draw(box);
    expect(programOf(box.material as Material)).toBe(program);
    expect(gl.info.programs).toHaveLength(held + 1); // the sky's own; its light maps were made before
    const lit = gl.info.memory.textures;
    look.restore();
    draw(box);
    const kept = gl.info.memory.textures; // three.js keeps one target to make light maps in
    expect(kept).toBeLessThan(lit);
    const linked = gl.info.programs!.length;
    for (const skyTopColor of ['#112233', '#445566', '#778899']) {
      Object.assign(world, { skyTopColor });
      look.apply([world]);
      draw(box);
      expect(gl.info.memory.textures).toBe(lit);
    }
    expect(gl.info.programs).toHaveLength(linked);

    const lose = (type: string) => gl.domElement.dispatchEvent(new Event(type));
    lose('webglcontextlost');
    lose('webglcontextrestored');
    draw(box);
    expect(gl.info.memory.textures).toBe(lit);
    look.restore();
    draw(box);
    expect(gl.info.memory.textures).toBe(kept);
  });

  it('frees what it makes of a loaded image, and leaves the image to the material that shares it', () => {
    const { gl, scene, draw } = harness();
    const file = (): Texture => {
      const texture = new Texture({ width: 128, height: 64 } as never);
      texture.needsUpdate = true;
      return texture;
    };
    const [first, second] = [file(), file()];
    const box = mesh(new MeshStandardMaterial());
    const drawAll = (): number => {
      // A material that shares the file uploads it so; the fake GL reports no samplers to draw with.
      for (const texture of [first, second]) gl.initTexture(texture);
      draw(box);
      return gl.info.memory.textures;
    };
    const uploaded = (texture: Texture): boolean =>
      (gl.properties.get(texture) as { __webglInit?: boolean }).__webglInit === true;
    const world = new WorldEnvironment({
      id: 'world',
      background: 'image',
      environmentIntensity: 1,
    });
    const look = new WorldLook(scene, gl);
    const show = (image: Texture): number => {
      const before = [first, second].map(uploaded);
      world.image = image;
      look.apply([world]);
      expect([first, second].map(uploaded)).toEqual(before); // nothing of theirs is freed
      return drawAll();
    };

    const lit = show(first);
    look.restore();
    const kept = drawAll();
    expect(kept).toBeLessThan(lit);
    for (const image of [first, second, first, second]) {
      expect(show(image)).toBe(lit);
    }

    gl.domElement.dispatchEvent(new Event('webglcontextlost'));
    gl.domElement.dispatchEvent(new Event('webglcontextrestored'));
    expect(drawAll()).toBe(lit);
    expect(show(first)).toBe(lit);
    look.restore();
    expect([first, second].map(uploaded)).toEqual([true, true]);
    expect(drawAll()).toBe(kept);
    expect(first.mapping).toBe(UVMapping);
  });

  it('links one program for a 2D material, whatever fog and tone mapping the scene has', () => {
    const gl = realRenderer();
    gl.toneMapping = ACESFilmicToneMapping;
    const keeper = new ProgramKeeper(gl);
    const scene = new Scene();
    scene.fog = new Fog('#fff');
    const camera = new PerspectiveCamera();
    const flat = mesh(new MeshBasicMaterial());
    const [program] = flatPass(gl, scene, () => keeper.hold([flat], camera, scene));
    const linked = gl.info.programs!.length;
    scene.add(flat);
    flatPass(gl, scene, () => gl.render(scene, camera));
    const now = (): unknown =>
      (gl.properties.get(flat.material) as { currentProgram?: unknown }).currentProgram;
    expect(now()).toBe(program);
    expect(gl.info.programs).toHaveLength(linked);
    gl.render(scene, camera); // what the 2D pass used to do
    expect(now()).not.toBe(program);
  });

  it('links nothing while a GeometryMesh fades between 0 and 1', () => {
    const { gl, draw } = harness();
    const node = new GeometryMesh({
      id: 'glass',
      name: 'Glass',
      geometry: 'box',
      material: { type: 'basic', opacity: 0.999 },
    });
    const glass = node.renderMesh!;
    glass.frustumCulled = false;
    draw(glass);
    const linked = gl.info.programs!.map(program => program.id);
    for (const opacity of [0.7, 0.3, 0]) {
      node.opacity = opacity;
      draw(glass);
      expect(gl.info.programs!.map(program => program.id)).toEqual(linked);
    }
    node.opacity = 1; // opaque is another program
    draw(glass);
    expect(gl.info.programs!.map(program => program.id)).not.toEqual(linked);
  });

  it('leaves the material free to take other uniforms before its first draw', () => {
    const { gl, hold, draw, programOf } = harness();
    const material = new ShaderMaterial({ uniforms: { a: { value: 1 } } });
    const [program] = hold(mesh(material));
    const later = { a: { value: 2 } };
    material.uniforms = later;
    draw(mesh(material));
    expect(programOf(material)).toBe(program);
    expect((gl.properties.get(material) as { uniforms: unknown }).uniforms).toBe(later);
  });

  it('gives an onBeforeCompile closure the shader that is drawn, prepared before or after', () => {
    for (const drawnFirst of [false, true]) {
      const { gl, hold, draw } = harness();
      let kept: { uniforms: object } | null = null;
      const material = new MeshBasicMaterial();
      material.onBeforeCompile = shader => void (kept = shader);
      if (drawnFirst) draw(mesh(material));
      hold(mesh(material));
      draw(mesh(material));
      const used = (gl.properties.get(material) as { uniforms: object }).uniforms;
      expect(kept!.uniforms).toBe(used);
    }
  });
});
