import {
  ACESFilmicToneMapping,
  AgXToneMapping,
  BasicShadowMap,
  Color,
  DataTexture,
  EquirectangularReflectionMapping,
  Fog,
  FogExp2,
  LinearFilter,
  LinearToneMapping,
  NeutralToneMapping,
  NoToneMapping,
  PCFShadowMap,
  RepeatWrapping,
  SRGBColorSpace,
  VSMShadowMap,
  type Scene,
  type ShadowMapType,
  type Texture,
  type ToneMapping,
} from 'three';
import { NodeFiles, picture } from '../core/node-files';
import { coerceTextureResource } from '../core/TextureResource';
import { defineProperty, type PropertySchema, type PropertyUIHints } from '../fw/property-schema';
import { NodeBase, type NodeBaseProps } from './NodeBase';

const TONE_MAPPINGS = {
  none: NoToneMapping,
  linear: LinearToneMapping,
  neutral: NeutralToneMapping,
  aces: ACESFilmicToneMapping,
  agx: AgXToneMapping,
} as const;

// No "soft": three.js dropped it, and `pcf` already blurs by the light's `shadowRadius`.
const SHADOW_TYPES = { pcf: PCFShadowMap, vsm: VSMShadowMap, basic: BasicShadowMap } as const;

/** What the file may say of the look of the 3D world; flat, so a clip can animate each. */
interface WorldSettings {
  background: 'color' | 'sky' | 'image';
  backgroundColor: string;
  skyTopColor: string;
  skyHorizonColor: string;
  skyBottomColor: string;
  backgroundImage: string;
  environmentIntensity: number;
  fog: 'none' | 'linear' | 'exponential';
  fogColor: string;
  fogNear: number;
  fogFar: number;
  fogDensity: number;
  toneMapping: keyof typeof TONE_MAPPINGS;
  exposure: number;
  shadowType: keyof typeof SHADOW_TYPES;
}

export interface WorldEnvironmentProps
  extends Omit<NodeBaseProps, 'type'>,
    Partial<WorldSettings> {}

interface Setting<T> {
  readonly type: 'color' | 'enum' | 'number' | 'image';
  /** The look of a scene without the node. */
  readonly value: T;
  readonly ui: PropertyUIHints;
}

const unless =
  (applies: (node: WorldEnvironment) => boolean) =>
  (node: unknown): boolean =>
    !applies(node as WorldEnvironment);

const SETTINGS: { readonly [K in keyof WorldSettings]: Setting<WorldSettings[K]> } = {
  background: {
    type: 'enum',
    value: 'color',
    ui: { label: 'Background', group: 'Background', options: ['color', 'sky', 'image'] },
  },
  backgroundColor: {
    type: 'color',
    value: '#202020',
    ui: {
      label: 'Color',
      group: 'Background',
      description: 'Also what shows while the image is missing',
      readOnly: unless(node => node.background !== 'sky'),
    },
  },
  skyTopColor: {
    type: 'color',
    value: '#4f86c6',
    ui: {
      label: 'Sky Top',
      group: 'Background',
      readOnly: unless(node => node.background === 'sky'),
    },
  },
  skyHorizonColor: {
    type: 'color',
    value: '#cfe0ee',
    ui: {
      label: 'Sky Horizon',
      group: 'Background',
      readOnly: unless(node => node.background === 'sky'),
    },
  },
  skyBottomColor: {
    type: 'color',
    value: '#7a7468',
    ui: {
      label: 'Sky Bottom',
      group: 'Background',
      description: 'Below the horizon: the light that comes from the ground',
      readOnly: unless(node => node.background === 'sky'),
    },
  },
  backgroundImage: {
    type: 'image',
    value: '',
    ui: {
      label: 'Image',
      group: 'Background',
      description: 'A panorama of the whole sphere (equirectangular), twice as wide as high',
      editor: 'texture-resource',
      resourceType: 'texture',
      readOnly: unless(node => node.background === 'image'),
    },
  },
  environmentIntensity: {
    type: 'number',
    value: 0,
    ui: {
      label: 'Environment Light',
      group: 'Background',
      min: 0,
      step: 0.05,
      precision: 2,
      description: 'How strongly the background lights the meshes; 0 = not at all',
    },
  },
  fog: {
    type: 'enum',
    value: 'none',
    ui: { label: 'Fog', group: 'Fog', options: ['none', 'linear', 'exponential'] },
  },
  fogColor: {
    type: 'color',
    value: '#202020',
    ui: {
      label: 'Color',
      group: 'Fog',
      description: 'The background colour hides where the world ends',
      readOnly: unless(node => node.fog !== 'none'),
    },
  },
  fogNear: {
    type: 'number',
    value: 10,
    ui: {
      label: 'Near',
      group: 'Fog',
      min: 0,
      step: 1,
      precision: 2,
      description: 'Distance from the camera where a linear fog starts',
      readOnly: unless(node => node.fog === 'linear'),
    },
  },
  fogFar: {
    type: 'number',
    value: 100,
    ui: {
      label: 'Far',
      group: 'Fog',
      min: 0,
      step: 1,
      precision: 2,
      description: 'Distance where a linear fog hides everything',
      readOnly: unless(node => node.fog === 'linear'),
    },
  },
  fogDensity: {
    type: 'number',
    value: 0.01,
    ui: {
      label: 'Density',
      group: 'Fog',
      min: 0,
      step: 0.001,
      precision: 4,
      readOnly: unless(node => node.fog === 'exponential'),
    },
  },
  toneMapping: {
    type: 'enum',
    value: 'none',
    ui: {
      label: 'Operator',
      group: 'Tone Mapping',
      description: 'How light brighter than white fits the screen; neutral keeps colours best',
      options: Object.keys(TONE_MAPPINGS),
    },
  },
  exposure: {
    type: 'number',
    value: 1,
    ui: {
      label: 'Exposure',
      group: 'Tone Mapping',
      min: 0.01,
      step: 0.05,
      precision: 2,
      description: 'Works only inside an operator; linear is the one for exposure alone',
      readOnly: unless(node => node.toneMapping !== 'none'),
    },
  },
  shadowType: {
    type: 'enum',
    value: 'pcf',
    ui: {
      label: 'Type',
      group: 'Shadows',
      description: 'vsm is softer, bleeds light and has no point lights; basic is hard and cheap',
      options: Object.keys(SHADOW_TYPES),
    },
  },
};

const KEYS = Object.keys(SETTINGS) as (keyof WorldSettings)[];

/** `value` as the setting takes it, or `otherwise`: the loader lets anything through. */
function read(key: keyof WorldSettings, value: unknown, otherwise: unknown): unknown {
  const { type, ui } = SETTINGS[key];
  if (type === 'image') return coerceTextureResource(value)?.url ?? '';
  if (type === 'color') return typeof value === 'string' ? value : otherwise;
  if (type === 'enum') return (ui.options as string[]).includes(String(value)) ? value : otherwise;
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.max(ui.min ?? -Infinity, value)
    : otherwise;
}

/** `value` as files and the inspector have it. */
function stored(key: keyof WorldSettings, value: unknown): unknown {
  return SETTINGS[key].type === 'image' ? { type: 'texture', url: value } : value;
}

/**
 * The look of the 3D world of a scene: background and the light from it, fog, tone mapping, type of
 * the shadow maps. It draws nothing and has no transform; {@link WorldLook} puts the first visible
 * one into effect.
 * Plain fields: they are read again each frame, so an assignment from a script or a clip shows.
 */
export class WorldEnvironment extends NodeBase implements WorldSettings {
  background = SETTINGS.background.value;
  skyTopColor = SETTINGS.skyTopColor.value;
  skyHorizonColor = SETTINGS.skyHorizonColor.value;
  skyBottomColor = SETTINGS.skyBottomColor.value;
  environmentIntensity = SETTINGS.environmentIntensity.value;
  backgroundColor = SETTINGS.backgroundColor.value;
  fog = SETTINGS.fog.value;
  fogColor = SETTINGS.fogColor.value;
  fogNear = SETTINGS.fogNear.value;
  fogFar = SETTINGS.fogFar.value;
  fogDensity = SETTINGS.fogDensity.value;
  toneMapping = SETTINGS.toneMapping.value;
  exposure = SETTINGS.exposure.value;
  shadowType = SETTINGS.shadowType.value;

  /** The loaded {@link backgroundImage}, shared with whatever else shows the file. */
  image: Texture | null = null;
  private imagePath = '';

  constructor(props: WorldEnvironmentProps) {
    super({ ...props, type: 'WorldEnvironment' });
    this.isContainer = false;
    for (const key of KEYS) this.assign(key, props[key] ?? this.properties[key]);
    this.files = new NodeFiles(this, {
      backgroundImage: picture({
        path: () => this.imagePath || null,
        show: texture => void (this.image = texture),
        options: { atlas: false },
      }),
    });
  }

  /** The `res://` path; the property in the file is a texture reference. */
  get backgroundImage(): string {
    return this.imagePath;
  }
  set backgroundImage(path: string) {
    this.imagePath = path;
    this.refreshFiles();
  }

  get treeIcon(): string {
    return 'globe';
  }

  /** Into the saved `properties:`, only what differs from the default. */
  writeConfig(properties: Record<string, unknown>): void {
    for (const key of KEYS) {
      if (this[key] === SETTINGS[key].value) delete properties[key];
      else properties[key] = stored(key, this[key]);
    }
  }

  private assign(key: keyof WorldSettings, value: unknown): void {
    Object.assign(this, { [key]: read(key, value, this[key]) });
  }

  static override getPropertySchema(): PropertySchema {
    const base = NodeBase.getPropertySchema();
    return {
      nodeType: 'WorldEnvironment',
      extends: 'NodeBase',
      properties: [
        ...base.properties,
        ...KEYS.map(key =>
          defineProperty(key, SETTINGS[key].type === 'image' ? 'object' : SETTINGS[key].type, {
            ui: SETTINGS[key].ui,
            getValue: node => stored(key, (node as WorldEnvironment)[key]),
            setValue: (node, value) => (node as WorldEnvironment).assign(key, value),
          })
        ),
      ],
      groups: {
        Background: { label: 'Background', expanded: true },
        Fog: { label: 'Fog', expanded: true },
        'Tone Mapping': { label: 'Tone Mapping', expanded: true },
        Shadows: { label: 'Shadows', expanded: false },
      },
    };
  }
}

/** What the look needs of a renderer: three.js' own or `RuntimeRenderer`; a headless one has none. */
interface LookRenderer {
  toneMapping: ToneMapping;
  toneMappingExposure: number;
  readonly shadowMap: { type: ShadowMapType };
}

interface Look {
  background: Scene['background'];
  environment: Texture | null;
  environmentIntensity: number;
  fog: Scene['fog'];
  toneMapping: ToneMapping;
  exposure: number;
  shadowType: ShadowMapType;
}

/** The first visible one in document order. */
export function findWorldEnvironment(nodes: readonly unknown[]): WorldEnvironment | null {
  for (const node of nodes) {
    if (!(node instanceof NodeBase) || !node.visible) continue;
    const found = node instanceof WorldEnvironment ? node : findWorldEnvironment(node.children);
    if (found) return found;
  }
  return null;
}

/** Rows of the sky from straight down to straight up; 64 wide, the least three.js makes light of. */
const SKY_ROWS = 128;

/** A panorama that goes from `bottom` over `horizon` to `top`. */
function paintSky(bottom: Color, horizon: Color, top: Color): DataTexture {
  const data = new Uint8Array(64 * SKY_ROWS * 4).fill(255);
  const [low, middle, high] = [bottom, horizon, top].map(color =>
    color.getRGB({ r: 0, g: 0, b: 0 }, SRGBColorSpace)
  );
  for (let row = 0; row < SKY_ROWS; row += 1) {
    const up = ((row + 0.5) / SKY_ROWS) * 2 - 1;
    const end = up < 0 ? low : high;
    const rgb = (['r', 'g', 'b'] as const).map(
      channel => 255 * (middle[channel] + (end[channel] - middle[channel]) * Math.abs(up))
    );
    for (let x = 0; x < 64; x += 1) data.set(rgb.map(Math.round), (row * 64 + x) * 4);
  }
  return new DataTexture(data, 64, SKY_ROWS);
}

/**
 * Keeps a three.js scene and its renderer as the scene's {@link WorldEnvironment} says. While there
 * is one it owns these values; without one it writes nothing, so what a script sets stands, and what
 * was there before the node comes back when it is hidden or gone.
 */
export class WorldLook {
  private before: Look | null = null;
  // Kept and changed in place: three.js checks the program of every material under another fog.
  private readonly linearFog = new Fog(0);
  private readonly denseFog = new FogExp2(0);
  private readonly background = new Color();
  /** What the background and the light are made from: a sky, one flat colour or a loaded image. */
  private panorama: Texture | null = null;
  private panoramaOf: unknown = null;
  private readonly parsed = new Map<Color, { text: string; color: Color }>();

  constructor(
    private readonly scene: Scene,
    private readonly renderer: Partial<LookRenderer>
  ) {}

  /** Whether a node is in effect. */
  get active(): boolean {
    return this.before !== null;
  }

  /** Call between frames only: a shadow map of another type in the middle of one draws nothing. */
  apply(roots: readonly NodeBase[], { fog = true }: { fog?: boolean } = {}): void {
    const node = findWorldEnvironment(roots);
    if (!node) return this.restore();
    this.before ??= this.read();
    const panorama = this.panoramaFor(node);
    const spherical = node.background === 'sky' || (node.background === 'image' && !!node.image);
    this.write({
      background: (spherical && panorama) || this.tint(this.background, node.backgroundColor),
      environment: node.environmentIntensity > 0 ? panorama : null,
      environmentIntensity: node.environmentIntensity,
      fog: fog ? this.fogOf(node) : this.before.fog,
      toneMapping: TONE_MAPPINGS[node.toneMapping],
      exposure: node.exposure,
      shadowType: SHADOW_TYPES[node.shadowType],
    });
  }

  restore(): void {
    if (this.before) this.write(this.before);
    this.before = null;
    this.setPanorama(null, null);
  }

  private panoramaFor(node: WorldEnvironment): Texture | null {
    if (node.background === 'image' && node.image) {
      const { image } = node;
      // A view of its own: the file may be on a sprite too, and its `dispose` is ours to call.
      return this.setPanorama(image, () => image.clone());
    }
    const flat = node.background !== 'sky';
    if (flat && !(node.environmentIntensity > 0)) return this.setPanorama(null, null);
    const colors = flat
      ? [node.backgroundColor, node.backgroundColor, node.backgroundColor]
      : [node.skyBottomColor, node.skyHorizonColor, node.skyTopColor];
    return this.setPanorama(colors.join(), () => {
      const [bottom, horizon, top] = colors.map(color => new Color(color));
      return paintSky(bottom, horizon, top);
    });
  }

  /**
   * three.js makes a cube map and a light map of a panorama, keeps them until its `dispose`, and
   * makes them again after a lost context. It does not look for changes: another source is another
   * texture.
   */
  private setPanorama(source: unknown, make: (() => Texture) | null): Texture | null {
    if (source === this.panoramaOf) return this.panorama;
    this.panorama?.dispose();
    this.panoramaOf = source;
    this.panorama = make?.() ?? null;
    if (this.panorama) {
      Object.assign(this.panorama, {
        mapping: EquirectangularReflectionMapping,
        colorSpace: SRGBColorSpace,
        wrapS: RepeatWrapping, // no seam where the ends meet
        minFilter: LinearFilter,
        magFilter: LinearFilter,
        generateMipmaps: false,
        needsUpdate: true,
      });
    }
    return this.panorama;
  }

  private fogOf(node: WorldEnvironment): Scene['fog'] {
    if (node.fog === 'none') return null;
    const fog = node.fog === 'linear' ? this.linearFog : this.denseFog;
    this.tint(fog.color, node.fogColor);
    this.linearFog.near = node.fogNear;
    // Equal ends divide by zero, and the shader's 32-bit floats tell a millionth apart at least.
    this.linearFog.far = Math.max(node.fogFar, node.fogNear + Math.max(0.01, node.fogNear * 1e-6));
    this.denseFog.density = node.fogDensity;
    return fog;
  }

  /** Parsed once per new text: three.js warns of a wrong colour each time. A script may change it. */
  private tint(color: Color, text: string): Color {
    let parsed = this.parsed.get(color);
    if (parsed?.text !== text) {
      parsed = { text, color: new Color(text) };
      this.parsed.set(color, parsed);
    }
    return color.copy(parsed.color);
  }

  private read(): Look {
    const { scene, renderer } = this;
    return {
      background: scene.background,
      environment: scene.environment,
      environmentIntensity: scene.environmentIntensity,
      fog: scene.fog,
      toneMapping: renderer.toneMapping ?? NoToneMapping,
      exposure: renderer.toneMappingExposure ?? 1,
      shadowType: renderer.shadowMap?.type ?? PCFShadowMap,
    };
  }

  private write(look: Look): void {
    const { scene, renderer } = this;
    scene.background = look.background;
    scene.environment = look.environment;
    scene.environmentIntensity = look.environmentIntensity;
    scene.fog = look.fog;
    if (!renderer.shadowMap) return; // no WebGL: a headless run
    renderer.toneMapping = look.toneMapping;
    renderer.toneMappingExposure = look.exposure;
    renderer.shadowMap.type = look.shadowType;
  }
}
