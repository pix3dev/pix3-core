import { describe, expect, it } from 'vitest';
import {
  ACESFilmicToneMapping,
  Fog,
  Mesh,
  MeshBasicMaterial,
  PerspectiveCamera,
  Plane,
  PlaneGeometry,
  Scene,
  ShaderMaterial,
  Vector3,
  WebGLRenderer,
  type Material,
} from 'three';
import { GeometryMesh } from '../nodes/3D/GeometryMesh';
import { flatPass } from './flat-pass';
import { ProgramKeeper } from './program-keeper';

/** three's real renderer over a GL that draws nothing: its own books decide which program is used. */
function realRenderer(): WebGLRenderer {
  const constants = new Map<string, number>();
  const answers: Record<string, unknown> = {
    getContextAttributes: { alpha: false },
    getSupportedExtensions: [],
    getShaderPrecisionFormat: { precision: 23, rangeMin: 127, rangeMax: 127 },
    getProgramInfoLog: '',
    getShaderInfoLog: '',
    getExtension: null,
    isContextLost: false,
    checkFramebufferStatus: 36053,
    getError: 0,
    getAttribLocation: 0,
  };
  const gl = new Proxy({} as Record<string, unknown>, {
    get(own, name: string) {
      if (name in own) return own[name];
      if (/^[A-Z][A-Z0-9_]*$/.test(name)) {
        if (!constants.has(name)) constants.set(name, 100_000 + constants.size);
        return constants.get(name);
      }
      return (parameter?: unknown, asked?: unknown) => {
        if (name in answers) return answers[name];
        if (name.startsWith('create')) return {};
        if (name === 'getParameter') {
          if (parameter === constants.get('VERSION')) return 'WebGL 2.0';
          if (parameter === constants.get('SCISSOR_BOX')) return [0, 0, 1, 1];
          if (parameter === constants.get('VIEWPORT')) return [0, 0, 1, 1];
          return 16;
        }
        if (name === 'getProgramParameter')
          return asked === constants.get('LINK_STATUS') ? true : 0;
        return undefined;
      };
    },
  });
  const canvas = document.createElement('canvas');
  const renderer = new WebGLRenderer({
    canvas,
    context: gl as unknown as WebGL2RenderingContext,
  });
  renderer.localClippingEnabled = true; // as RuntimeRenderer
  return renderer;
}

function harness(): {
  gl: WebGLRenderer;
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
