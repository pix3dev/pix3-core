import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { Object3D, Texture, type MeshBasicMaterial } from 'three';
import { stringify } from 'yaml';

import { NodeBase } from '../nodes/NodeBase';
import { AnimatedSprite2D } from '../nodes/2D/AnimatedSprite2D';
import { Sprite2D } from '../nodes/2D/Sprite2D';
import { TiledSprite2D } from '../nodes/2D/TiledSprite2D';
import { Bar2D } from '../nodes/2D/UI/Bar2D';
import { Button2D, type Button2DSpriteState } from '../nodes/2D/UI/Button2D';
import { Checkbox2D } from '../nodes/2D/UI/Checkbox2D';
import { InventorySlot2D } from '../nodes/2D/UI/InventorySlot2D';
import { ScrollContainer2D } from '../nodes/2D/UI/ScrollContainer2D';
import { Slider2D } from '../nodes/2D/UI/Slider2D';
import { AnimatedSprite3D } from '../nodes/3D/AnimatedSprite3D';
import { GeometryMesh } from '../nodes/3D/GeometryMesh';
import { MeshInstance } from '../nodes/3D/MeshInstance';
import { Particles3D } from '../nodes/3D/Particles3D';
import { Sprite3D } from '../nodes/3D/Sprite3D';
import { WorldEnvironment } from '../nodes/WorldEnvironment';
import { installCanvas2DStub, type Canvas2DStubHandle } from '../testing/canvas-2d-stub';
import { createHeadlessGame } from '../testing/headless-game';
import { normalizeAnimationResource } from './AnimationResource';
import { AssetLoader, type LoadTextureOptions } from './AssetLoader';
import { setActiveLocalization } from './localization/active-localization';
import { applyLocaleToTree } from './localization/apply-locale-to-tree';
import type { LocalizationService } from './localization/LocalizationService';
import type { NodeFile, NodeFileLoader } from './node-files';
import { KNOWN_SCENE_NODE_TYPES } from './node-type-registry';
import { ResourceManager } from './ResourceManager';
import { SceneLoader, type InstanceOverrides } from './SceneLoader';
import type { SceneGraph } from './SceneManager';
import { SceneSaver } from './SceneSaver';
import type { SceneService } from './SceneService';
import { ScriptRegistry } from './ScriptRegistry';
import type { TextureResourceRef } from './TextureResource';

/** The files of a game: each is there at once, unless a test holds it back. */
class Files {
  /** Every request, in order. */
  readonly asked: string[] = [];
  /** The pictures asked for as textures of their own, outside the atlas. */
  readonly unatlased: string[] = [];
  private readonly held = new Map<string, Promise<void>>();

  /** Hold a file back until the test lets it through, or fails it. */
  hold(path: string): { land(): Promise<void>; fail(): Promise<void> } {
    let land!: () => void;
    let fail!: (error: Error) => void;
    this.held.set(
      path,
      new Promise<void>((resolve, reject) => {
        land = resolve;
        fail = reject;
      })
    );
    return {
      land: () => (land(), settled()),
      fail: () => (fail(new Error('404')), settled()),
    };
  }

  readonly loader = {
    loadTexture: async (path: string, options?: LoadTextureOptions) => {
      if (options?.atlas === false) this.unatlased.push(path);
      await this.open(path);
      return Object.assign(new Texture(), { name: path });
    },
    // An animation of one frame: the picture beside the resource.
    loadAnimationResource: async (path: string) => {
      await this.open(path);
      return normalizeAnimationResource({
        clips: [{ name: 'idle', frames: [{ texturePath: `${path}${FRAME}` }] }],
      });
    },
    loadAsset: async (path: string) => {
      await this.open(path);
      const model = new NodeBase({ id: path });
      model.add(Object.assign(new Object3D(), { name: path }));
      return { node: model };
    },
  } as unknown as NodeFileLoader;

  readonly scene = { getAssetLoader: () => this.loader } as unknown as SceneService;

  private async open(path: string): Promise<void> {
    this.asked.push(path);
    await this.held.get(path);
  }
}

const FRAME = '/frame.png';

/** Let every request that can finish do so. */
const settled = (): Promise<void> => new Promise(resolve => setTimeout(resolve));

const ref = (path: string | null): TextureResourceRef | null =>
  path === null ? null : { type: 'texture', url: path };

/** The file a node draws with one of its materials. */
const drawnBy =
  (material: string) =>
  (node: NodeBase): string | null =>
    (node as unknown as Record<string, MeshBasicMaterial>)[material].map?.name || null;

/** One place of a node type that shows a file. */
interface Place {
  /** A node made in code that names the file. */
  build(path: string | null): NodeBase;
  /** The file it shows now. */
  shown(node: NodeBase): string | null;
  /** How a scene file names it. */
  authored(path: string): Record<string, unknown>;
  /** How an instance's override names it; absent for a key no schema has. */
  override?(path: string): Record<string, unknown>;
  /** Name another file, as a script does; absent when the node takes only the one it is built with. */
  assign?(node: NodeBase, path: string | null): void;
  /** Put a picture on by hand. */
  put?(node: NodeBase, texture: Texture): void;
}

const place = <T extends NodeBase>(spec: {
  build(path: string | null): T;
  shown(node: NoInfer<T>): string | null;
  authored(path: string): Record<string, unknown>;
  override?: ((path: string) => Record<string, unknown>) | null;
  assign?(node: T, path: string | null): void;
  put?(node: T, texture: Texture): void;
}): Place => ({ override: spec.authored, ...spec }) as unknown as Place;

const buttonSkin = (
  state: Button2DSpriteState,
  key: 'textureNormal' | 'textureHover' | 'texturePressed' | 'textureDisabled'
): Place =>
  place({
    build: path => new Button2D({ id: 'n', [key]: ref(path) }),
    shown: node =>
      (node as unknown as { stateTextures: Record<string, Texture | null> }).stateTextures[state]
        ?.name ?? null,
    authored: path => ({ [key]: ref(path) }),
    assign: (node, path) => (node[key] = ref(path)),
    put: (node, texture) => node.setStateTexture(state, texture),
  });

const sliderSkin = (
  slot: 'track' | 'fill' | 'thumb',
  key: 'textureTrack' | 'textureFill' | 'textureThumb',
  material: string
): Place =>
  place({
    build: path => new Slider2D({ id: 'n', [key]: ref(path) }),
    shown: drawnBy(material),
    authored: path => ({ [key]: ref(path) }),
    assign: (node, path) => (node[key] = ref(path)),
    put: (node, texture) => node.setSlotTexture(slot, texture),
  });

const barSkin = (
  slot: 'trough' | 'fill',
  key: 'textureTrough' | 'textureFill',
  material: string
): Place =>
  place({
    build: path => new Bar2D({ id: 'n', [key]: ref(path) }),
    shown: drawnBy(material),
    authored: path => ({ [key]: ref(path) }),
    assign: (node, path) => (node[key] = ref(path)),
    put: (node, texture) => node.setSlotTexture(slot, texture),
  });

const checkboxSkin = (
  slot: 'box' | 'boxChecked' | 'mark',
  key: 'textureBox' | 'textureBoxChecked' | 'textureMark',
  material: string
): Place =>
  place({
    build: path => new Checkbox2D({ id: 'n', checked: slot !== 'box', [key]: ref(path) }),
    shown: drawnBy(material),
    authored: path => ({ checked: slot !== 'box', [key]: ref(path) }),
    assign: (node, path) => (node[key] = ref(path)),
    put: (node, texture) => node.setSlotTexture(slot, texture),
  });

/** Every place of every node type, by `<type>.<name of the place>`. */
const PLACES: Readonly<Record<string, Place>> = {
  'Sprite2D.texture': place({
    build: path => new Sprite2D({ id: 'n', texturePath: path }),
    shown: drawnBy('material'),
    authored: path => ({ texture: ref(path) }),
    assign: (node, path) => (node.texturePath = path),
    put: (node, texture) => node.setTexture(texture),
  }),
  'TiledSprite2D.texture': place({
    build: path => new TiledSprite2D({ id: 'n', texturePath: path }),
    shown: drawnBy('material'),
    authored: path => ({ texture: ref(path) }),
    assign: (node, path) => (node.texturePath = path),
    put: (node, texture) => node.setTexture(texture),
  }),
  'AnimatedSprite2D.animation': place({
    build: path => new AnimatedSprite2D({ id: 'n', animationResourcePath: path }),
    shown: node => drawnBy('material')(node)?.replace(FRAME, '') ?? null,
    authored: path => ({ animationResourcePath: path }),
    assign: (node, path) => (node.animationResourcePath = path),
    put: (node, texture) => {
      const clips = [{ name: 'idle', frames: [{ texturePath: 'hand.png' }] }];
      node.setFrameTexture('hand.png', texture);
      node.setAnimationResource(normalizeAnimationResource({ clips }));
    },
  }),
  'Button2D.normal': buttonSkin('normal', 'textureNormal'),
  'Button2D.hover': buttonSkin('hover', 'textureHover'),
  'Button2D.pressed': buttonSkin('pressed', 'texturePressed'),
  'Button2D.disabled': buttonSkin('disabled', 'textureDisabled'),
  'Slider2D.track': sliderSkin('track', 'textureTrack', 'trackMaterial'),
  'Slider2D.fill': sliderSkin('fill', 'textureFill', 'filledTrackMaterial'),
  'Slider2D.thumb': sliderSkin('thumb', 'textureThumb', 'handleMaterial'),
  'Bar2D.trough': barSkin('trough', 'textureTrough', 'backgroundMaterial'),
  'Bar2D.fill': barSkin('fill', 'textureFill', 'barMaterial'),
  'Checkbox2D.box': checkboxSkin('box', 'textureBox', 'boxMaterial'),
  'Checkbox2D.boxChecked': checkboxSkin('boxChecked', 'textureBoxChecked', 'boxMaterial'),
  'Checkbox2D.mark': checkboxSkin('mark', 'textureMark', 'checkMaterial'),
  'ScrollContainer2D.thumb': place({
    build: path => new ScrollContainer2D({ id: 'n', scrollbarThumbTexture: path }),
    shown: drawnBy('thumbMaterial'),
    authored: path => ({ scrollbarThumbTexture: ref(path) }),
    assign: (node, path) => (node.scrollbarThumbTexture = ref(path)),
    put: (node, texture) => node.setScrollbarThumbTexture(texture),
  }),
  'ScrollContainer2D.track': place({
    build: path => new ScrollContainer2D({ id: 'n', scrollbarTrackTexture: path }),
    shown: drawnBy('trackMaterial'),
    authored: path => ({ scrollbarTrackTexture: ref(path) }),
    assign: (node, path) => (node.scrollbarTrackTexture = ref(path)),
    put: (node, texture) => node.setScrollbarTrackTexture(texture),
  }),
  'InventorySlot2D.texture': place({
    build: path => new InventorySlot2D({ id: 'n', texturePath: path ?? undefined }),
    shown: drawnBy('slotMaterial'),
    authored: path => ({ texturePath: path }),
    assign: (node, path) => (node.texturePath = path),
  }),
  'Sprite3D.texture': place({
    build: path => new Sprite3D({ id: 'n', texturePath: path }),
    shown: drawnBy('material'),
    authored: path => ({ texture: ref(path) }),
    assign: (node, path) => (node.texturePath = path),
    put: (node, texture) => node.setTexture(texture),
  }),
  'AnimatedSprite3D.frames': place({
    build: path => new AnimatedSprite3D({ id: 'n', frames: path ? [ref(path)] : [] }),
    shown: drawnBy('material'),
    authored: path => ({ frames: [ref(path)] }),
    override: null,
    assign: (node, path) => (node.frames = path ? [ref(path)] : []),
    put: (node, texture) => node.setTextureForFrame(0, texture),
  }),
  'Particles3D.texture': place({
    build: path => new Particles3D({ id: 'n', texturePath: path }),
    shown: drawnBy('material'),
    authored: path => ({ texture: ref(path) }),
    assign: (node, path) => (node.texturePath = path),
    put: (node, texture) => node.setTexture(texture),
  }),
  'GeometryMesh.map': place({
    build: path => new GeometryMesh({ id: 'n', material: { map: path ?? undefined } }),
    shown: drawnBy('_colorMaterial'),
    authored: path => ({ material: { map: path } }),
    override: path => ({ map: ref(path) }),
    assign: (node, path) => (node.mapSrc = path ?? ''),
    put: (node, texture) => node.setMap(texture),
  }),
  'GeometryMesh.aoMap': place({
    build: path => new GeometryMesh({ id: 'n', material: { aoMap: path ?? undefined } }),
    shown: node =>
      (node as unknown as { _colorMaterial: { aoMap: Texture | null } })._colorMaterial.aoMap
        ?.name ?? null,
    authored: path => ({ material: { aoMap: path } }),
    override: null,
    assign: (node, path) => (node.aoMapSrc = path ?? ''),
    put: (node, texture) => node.setAOMap(texture),
  }),
  'WorldEnvironment.backgroundImage': place({
    build: path => new WorldEnvironment({ id: 'n', backgroundImage: path ?? undefined }),
    shown: node => node.image?.name ?? null,
    authored: path => ({ backgroundImage: ref(path) }),
    assign: (node, path) => (node.backgroundImage = path ?? ''),
  }),
  'MeshInstance.model': place({
    build: path => new MeshInstance({ id: 'n', src: path }),
    shown: node => node.children[0]?.name ?? null,
    authored: path => ({ src: path }),
    override: null,
  }),
};

/** Needs a stand-in for the Spine runtime: covered in `spine/SpineSkeleton2D.spec.ts`. */
const ELSEWHERE = ['SpineSkeleton2D.skeleton'];

const filesOf = (node: NodeBase): Record<string, NodeFile> =>
  (node as unknown as { files: { files: Record<string, NodeFile> } | null }).files?.files ?? {};

/** A scene file with one prefab, `res://box.pix3scene`, whose child `n` is the node under test. */
class Prefabs extends ResourceManager {
  constructor(private readonly child: Record<string, unknown>) {
    super('/');
  }
  override async readText(): Promise<string> {
    return stringify({
      version: '1.0.0',
      root: [{ id: 'box', type: 'Node2D', children: [this.child] }],
    });
  }
}

let canvas: Canvas2DStubHandle;
beforeAll(() => {
  canvas = installCanvas2DStub();
});
afterAll(() => canvas.uninstall());
afterEach(() => {
  setActiveLocalization(null);
  vi.restoreAllMocks();
});

describe('every node type with a file', () => {
  it('is in the table, with each of its places', async () => {
    const loader = new SceneLoader(
      new Files().loader as unknown as AssetLoader,
      new ScriptRegistry(),
      new ResourceManager('/')
    );
    const found: string[] = [];
    for (const type of KNOWN_SCENE_NODE_TYPES.filter(known => known !== 'Layout2D')) {
      const properties = type === 'InstancedMesh3D' ? { maxInstances: 1 } : {};
      const node = loader.createNodeFromDefinition({ id: 'n', type, properties });
      found.push(...Object.keys(filesOf(node)).map(name => `${type}.${name}`));
    }
    expect(found.sort()).toEqual([...Object.keys(PLACES), ...ELSEWHERE].sort());
  });
});

it("a prefab's model is parsed for its instances alone", async () => {
  const files = new Files();
  const loader = new SceneLoader(
    files.loader as unknown as AssetLoader,
    new ScriptRegistry(),
    new Prefabs({ id: 'n', type: 'MeshInstance', properties: { src: 'res://tree.glb' } })
  );
  const instance = (id: string) => ({ id, instance: 'res://box.pix3scene' });
  await loader.parseScene(
    stringify({ version: '1.0.0', root: [instance('one'), instance('two')] })
  );
  expect(files.asked).toEqual(['res://tree.glb', 'res://tree.glb']);
});

it("a prefab's sprite without a size has its picture's in an instance", async () => {
  const files = new Files();
  const { loadTexture } = files.loader;
  files.loader.loadTexture = async path =>
    Object.assign(await loadTexture(path), { image: { width: 100, height: 50 } });
  const loader = new SceneLoader(
    files.loader as unknown as AssetLoader,
    new ScriptRegistry(),
    new Prefabs({ id: 'n', type: 'Sprite2D', properties: { texture: ref('res://a.png') } })
  );
  const scene = await loader.parseScene(
    stringify({ version: '1.0.0', root: [{ id: 'here', instance: 'res://box.pix3scene' }] })
  );
  const sprite = scene.rootNodes[0].children.find(child => child instanceof NodeBase);
  expect(sprite).toMatchObject({ width: 100, height: 50 });
});

it('a picture whose UVs span the whole texture never comes from the atlas', async () => {
  const files = new Files();
  const root = new NodeBase({ id: 'root' });
  root.scene = files.scene;
  for (const [key, { build }] of Object.entries(PLACES)) root.adoptChild(build(`res://${key}`));
  await settled();
  expect(files.unatlased).toEqual([
    'res://TiledSprite2D.texture',
    'res://GeometryMesh.map',
    'res://GeometryMesh.aoMap',
    'res://WorldEnvironment.backgroundImage',
  ]);
});

describe.each(Object.entries(PLACES))('%s', (key, { build, shown: drawn, authored, ...can }) => {
  const [type, name] = key.split('.');
  /** What is on screen: a picture on a hidden mesh is not. */
  const shown = (node: NodeBase): string | null =>
    filesOf(node)[name].mesh?.visible === false ? 'hidden' : drawn(node);
  const running = (files: Files): NodeBase => {
    const parent = new NodeBase({ id: 'p' });
    parent.scene = files.scene;
    return parent;
  };

  it('built in code: loads when it joins a running scene, once', async () => {
    const files = new Files();
    const parent = running(files);
    const node = build('res://a.png');
    expect(shown(node)).toBeNull();

    parent.adoptChild(node);
    await settled();
    expect(shown(node)).toBe('res://a.png');

    parent.disownChild(node);
    parent.adoptChild(node);
    await settled();
    expect(files.asked.filter(path => path === 'res://a.png')).toHaveLength(1);
  });

  it('draws nothing while its first file loads, and the flat shape when that fails', async () => {
    const files = new Files();
    const { fail } = files.hold('res://a.png');
    const node = build('res://a.png');
    const mesh = filesOf(node)[name].mesh;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    running(files).adoptChild(node);
    await settled();
    if (mesh) expect(mesh.visible).toBe(false);

    await fail();
    if (mesh) expect(mesh.visible).toBe(true);
    expect(shown(node)).toBeNull();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toContain(`for ${type} "n" from "res://a.png"`);
  });

  it.each(['land', 'fail'] as const)('freed while its file is to %s: heard no more', async end => {
    const files = new Files();
    // A flipbook is waiting for its pictures by then.
    const file = files.hold(`res://a.png${type === 'AnimatedSprite2D' ? FRAME : ''}`);
    const node = build('res://a.png');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    running(files).adoptChild(node);
    await settled();
    node.dispose();
    await file[end]();
    expect(drawn(node)).toBeNull();
    expect(warn).not.toHaveBeenCalled();
  });

  it.runIf(can.assign)(
    'another file: the old one stays up until the new one is there',
    async () => {
      const files = new Files();
      const { land } = files.hold('res://b.png');
      const node = build('res://a.png');
      running(files).adoptChild(node);
      await settled();

      can.assign?.(node, 'res://b.png');
      await settled();
      expect(shown(node)).toBe('res://a.png');

      await land();
      expect(shown(node)).toBe('res://b.png');
    }
  );

  it.runIf(can.assign)('the newest file wins, whatever order they land in', async () => {
    const files = new Files();
    const { land } = files.hold('res://b.png');
    const node = build(null);
    running(files).adoptChild(node);

    can.assign?.(node, 'res://b.png');
    await settled();
    can.assign?.(node, 'res://c.png');
    await settled();
    expect(shown(node)).toBe('res://c.png');

    await land();
    expect(shown(node)).toBe('res://c.png');
  });

  it.runIf(can.assign)('no file: takes the shown one off, and one on its way with it', async () => {
    const files = new Files();
    const { land } = files.hold('res://b.png');
    const node = build('res://a.png');
    running(files).adoptChild(node);
    await settled();

    can.assign?.(node, null);
    expect(shown(node)).toBeNull();

    can.assign?.(node, 'res://b.png');
    await settled();
    can.assign?.(node, null);
    await land();
    expect(shown(node)).toBeNull();
  });

  it.runIf(can.assign)('outside a running scene a new name waits for one', async () => {
    const files = new Files();
    const { land } = files.hold('res://b.png');
    const node = build('res://a.png');
    const mesh = filesOf(node)[name].mesh;
    await node.loadFiles(files.loader);

    can.assign?.(node, 'res://b.png');
    expect(shown(node)).toBe('res://a.png');
    can.assign?.(node, null);
    expect(shown(node)).toBeNull();

    await node.loadFiles(files.loader);
    can.assign?.(node, 'res://a.png');
    await node.loadFiles(files.loader);
    can.assign?.(node, 'res://b.png');
    expect(files.asked).not.toContain('res://b.png');
    running(files).adoptChild(node);
    await settled();
    // The old picture shows no more, not for the frames the new one takes either.
    if (mesh) expect(mesh.visible).toBe(false);
    await land();
    expect(shown(node)).toBe('res://b.png');
    if (mesh) expect(mesh.visible).toBe(true);
  });

  it.runIf(can.assign)('a file that does not load leaves what was there', async () => {
    const files = new Files();
    const { fail } = files.hold('res://b.png');
    const node = build('res://a.png');
    running(files).adoptChild(node);
    await settled();

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    can.assign?.(node, 'res://b.png');
    await settled();
    await fail();
    expect(shown(node)).toBe('res://a.png');
    expect(warn).toHaveBeenCalledTimes(1);

    // The same path every frame is no new request for it; `loadFiles()` is.
    const { length } = files.asked;
    can.assign?.(node, 'res://b.png');
    await settled();
    expect(files.asked).toHaveLength(length);
    await files.hold('res://b.png').land();
    await node.loadFiles();
    expect(shown(node)).toBe('res://b.png');
  });

  it.runIf(can.put)('a picture put on by hand stands until the node names another', async () => {
    const files = new Files();
    const node = build('res://a.png');
    can.put?.(node, Object.assign(new Texture(), { name: 'by hand' }));
    running(files).adoptChild(node);
    await settled();
    expect(shown(node)).toBe('by hand');
    expect(files.asked).toEqual([]);

    can.assign?.(node, 'res://b.png');
    await settled();
    expect(shown(node)).toBe('res://b.png');
  });

  const openInstance = async (
    overrides?: InstanceOverrides
  ): Promise<{ scene: SceneGraph; node: NodeBase }> => {
    const loader = new SceneLoader(
      new Files().loader as unknown as AssetLoader,
      new ScriptRegistry(),
      new Prefabs({ id: 'n', type, properties: authored('res://prefab.png') })
    );
    const scene = await loader.parseScene(
      stringify({
        version: '1.0.0',
        root: [{ id: 'here', instance: 'res://box.pix3scene', overrides }],
      })
    );
    await settled();
    const node = scene.rootNodes[0].children.find(child => child instanceof NodeBase);
    if (!node) throw new Error('the instance has no child');
    return { scene, node };
  };

  it('a prefab instance shows the file of the prefab, and saves as it was', async () => {
    const { scene, node } = await openInstance();
    expect(shown(node)).toBe('res://prefab.png');
    // What the file brought (a size, a first clip) is not a change of this instance.
    expect(new SceneSaver().serializeSceneDocument(scene).root[0].overrides).toBeUndefined();
  });

  it.runIf(can.override)('a prefab instance with its own file shows that one', async () => {
    const properties = can.override?.('res://own.png');
    const { node } = await openInstance({ byLocalId: { n: { properties } } });
    expect(shown(node)).toBe('res://own.png');
  });
});

describe('a localized picture', () => {
  const locale = (sprites: Record<string, string>): void =>
    setActiveLocalization({
      trSprite: (key: string) => sprites[key] ?? null,
    } as unknown as LocalizationService);

  it('follows the language: the picture of the new one, or the authored one when it has none', async () => {
    const files = new Files();
    const root = new NodeBase({ id: 'root' });
    root.scene = files.scene;
    const sprite = new Sprite2D({ id: 's', texturePath: 'res://plain.png', textureKey: 'logo' });
    const button = new Button2D({
      id: 'b',
      textureHover: ref('res://hover.png'),
      stateTextureKeys: { hover: 'play' },
    });
    const pictures = (): (string | null)[] => [
      PLACES['Sprite2D.texture'].shown(sprite),
      PLACES['Button2D.hover'].shown(button),
    ];
    locale({ logo: 'res://en/logo.png', play: 'res://en/play.png' });
    root.adoptChild(sprite);
    root.adoptChild(button);
    await settled();
    expect(pictures()).toEqual(['res://en/logo.png', 'res://en/play.png']);

    locale({ logo: 'res://ru/logo.png' });
    applyLocaleToTree([root]);
    await settled();
    expect(pictures()).toEqual(['res://ru/logo.png', 'res://hover.png']);

    // Nothing changed: nothing loads.
    const { length } = files.asked;
    applyLocaleToTree([root]);
    await settled();
    expect(files.asked).toHaveLength(length);
  });

  it('shows in the language of the run alone, from the first scene to the next', async () => {
    const files = new Files();
    const missing = 'res://missing.png';
    vi.spyOn(AssetLoader.prototype, 'loadTexture').mockImplementation(async path => {
      if (path === missing) throw new Error('404');
      return files.loader.loadTexture(path);
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const sprite = (id: string, properties: object) => ({ id, type: 'Sprite2D', properties });
    const sceneFile = (key: string): string =>
      stringify({
        version: '1.0.0',
        root: [
          sprite('logo', { textureKey: key, texture: ref(`res://en/${key}.png`) }),
          sprite('hole', { texture: ref(missing) }),
        ],
      });
    const sprites = { menu: 'res://ru/menu.png', game: 'res://ru/game.png' };
    const game = await createHeadlessGame({
      files: {
        'scenes/menu.pix3scene': sceneFile('menu'),
        'scenes/game.pix3scene': sceneFile('game'),
        'locales/ru.json': JSON.stringify({ strings: {}, sprites }),
      },
    });
    game.runner.setLocalizationConfig({ defaultLocale: 'ru' });
    const logo = (): (string | boolean | null)[] => {
      const node = game.scene.findNode('logo') as Sprite2D;
      return [PLACES['Sprite2D.texture'].shown(node), filesOf(node).texture.mesh?.visible ?? false];
    };
    try {
      const { land } = files.hold('res://ru/menu.png');
      await game.start('scenes/menu.pix3scene');
      // The scene file is read before the language is known; what it brought is not shown.
      expect(logo()[1]).toBe(false);
      await land();
      expect(logo()).toEqual(['res://ru/menu.png', true]);

      files.asked.length = 0;
      await game.start('scenes/game.pix3scene');
      expect(logo()).toEqual(['res://ru/game.png', true]);
      expect(new Set(files.asked)).toEqual(new Set(['res://ru/game.png']));
      expect(warn.mock.calls.filter(([text]) => String(text).includes(missing))).toHaveLength(2);
    } finally {
      game.dispose();
    }
  });
});
