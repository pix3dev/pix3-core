import { WebGLRenderer } from 'three';

/** three's real renderer over a GL that draws nothing: its own books decide which program is used. */
export function realRenderer(): WebGLRenderer {
  const constants = new Map<string, number>();
  const answers: Record<string, unknown> = {
    getContextAttributes: { alpha: false },
    getSupportedExtensions: [],
    getShaderPrecisionFormat: { precision: 23, rangeMin: 127, rangeMax: 127 },
    getProgramInfoLog: '',
    getShaderInfoLog: '',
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
        if (name === 'getExtension') return parameter === 'EXT_color_buffer_float' ? {} : null;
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
