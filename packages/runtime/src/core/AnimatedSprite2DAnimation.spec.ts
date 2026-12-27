import { describe, expect, it, vi } from 'vitest';
import { Mesh, MeshBasicMaterial, Texture } from 'three';

import { NodeBase } from '../nodes/NodeBase';
import { AnimatedSprite2D } from '../nodes/2D/AnimatedSprite2D';
import { AudioService } from './AudioService';
import { AssetLoader } from './AssetLoader';
import type { AnimationResource } from './AnimationResource';
import { ResourceManager } from './ResourceManager';
import { SceneLoader } from './SceneLoader';
import { SceneSaver } from './SceneSaver';
import type { SceneService } from './SceneService';
import { ScriptRegistry } from './ScriptRegistry';

const TEST_RESOURCE: AnimationResource = {
  version: '1.0.0',
  texturePath: 'res://textures/player.png',
  clips: [
    {
      name: 'idle',
      fps: 4,
      loop: true,
      playbackMode: 'normal',
      frames: [
        {
          textureIndex: 0,
          offset: { x: 0, y: 0 },
          repeat: { x: 0.5, y: 1 },
          durationMultiplier: 1,
          anchor: { x: 0.5, y: 1 },
          texturePath: '',
          boundingBox: { x: 0, y: 0, width: 0, height: 0 },
          collisionPolygon: [],
        },
        {
          textureIndex: 0,
          offset: { x: 0.5, y: 0 },
          repeat: { x: 0.5, y: 1 },
          durationMultiplier: 1,
          anchor: { x: 0.5, y: 1 },
          texturePath: '',
          boundingBox: { x: 0, y: 0, width: 0, height: 0 },
          collisionPolygon: [],
        },
      ],
    },
    {
      name: 'attack',
      fps: 8,
      loop: false,
      playbackMode: 'normal',
      frames: [
        {
          textureIndex: 0,
          offset: { x: 0, y: 0 },
          repeat: { x: 0.25, y: 1 },
          durationMultiplier: 1,
          anchor: { x: 0.5, y: 1 },
          texturePath: '',
          boundingBox: { x: 0, y: 0, width: 0, height: 0 },
          collisionPolygon: [],
        },
        {
          textureIndex: 0,
          offset: { x: 0.25, y: 0 },
          repeat: { x: 0.25, y: 1 },
          durationMultiplier: 1,
          anchor: { x: 0.5, y: 1 },
          texturePath: '',
          boundingBox: { x: 0, y: 0, width: 0, height: 0 },
          collisionPolygon: [],
        },
        {
          textureIndex: 0,
          offset: { x: 0.5, y: 0 },
          repeat: { x: 0.25, y: 1 },
          durationMultiplier: 1,
          anchor: { x: 0.5, y: 1 },
          texturePath: '',
          boundingBox: { x: 0, y: 0, width: 0, height: 0 },
          collisionPolygon: [],
        },
      ],
    },
  ],
};

const SEQUENCE_RESOURCE: AnimationResource = {
  version: '1.0.0',
  texturePath: '',
  clips: [
    {
      name: 'idle',
      fps: 8,
      loop: true,
      playbackMode: 'ping-pong',
      frames: [
        {
          textureIndex: 0,
          offset: { x: 0, y: 0 },
          repeat: { x: 1, y: 1 },
          durationMultiplier: 1,
          anchor: { x: 0.5, y: 1 },
          texturePath: 'res://animations/player/frame_0001.png',
          boundingBox: { x: 0, y: 0, width: 0, height: 0 },
          collisionPolygon: [],
        },
        {
          textureIndex: 0,
          offset: { x: 0, y: 0 },
          repeat: { x: 1, y: 1 },
          durationMultiplier: 2,
          anchor: { x: 0.5, y: 1 },
          texturePath: 'res://animations/player/frame_0002.png',
          boundingBox: { x: 0, y: 0, width: 0, height: 0 },
          collisionPolygon: [],
        },
      ],
    },
  ],
};

class StubAssetLoader extends AssetLoader {
  async loadAnimationResource(resourcePath: string): Promise<AnimationResource> {
    expect(resourcePath).toBe('res://animations/player.pix3anim');
    return TEST_RESOURCE;
  }

  async loadTexture(resourcePath: string): Promise<Texture> {
    expect(resourcePath).toBe(TEST_RESOURCE.texturePath);
    return new Texture();
  }
}

class SequenceAssetLoader extends AssetLoader {
  private readonly textureByPath = new Map<string, Texture>([
    ['res://animations/player/frame_0001.png', new Texture()],
    ['res://animations/player/frame_0002.png', new Texture()],
  ]);

  async loadAnimationResource(resourcePath: string): Promise<AnimationResource> {
    expect(resourcePath).toBe('res://animations/player.pix3anim');
    return SEQUENCE_RESOURCE;
  }

  async loadTexture(resourcePath: string): Promise<Texture> {
    const texture = this.textureByPath.get(resourcePath);
    expect(texture).toBeDefined();
    return texture ?? new Texture();
  }
}

function getSpriteMaterial(sprite: AnimatedSprite2D): MeshBasicMaterial {
  const mesh = sprite.children.find(child => child instanceof Mesh);
  expect(mesh).toBeInstanceOf(Mesh);
  return (mesh as Mesh).material as MeshBasicMaterial;
}

async function flushMicrotasks(count = 4): Promise<void> {
  for (let index = 0; index < count; index += 1) {
    await Promise.resolve();
  }
}

describe('AnimatedSprite2D animation runtime', () => {
  it('advances clip frames by fps and loops using UV transforms on a per-node texture clone', () => {
    const sprite = new AnimatedSprite2D({
      id: 'sprite-loop',
      name: 'Looper',
      currentClip: 'idle',
    });
    const baseTexture = new Texture();

    sprite.setAnimationResource(TEST_RESOURCE);
    sprite.setSpritesheetTexture(baseTexture);

    const material = getSpriteMaterial(sprite);
    const map = material.map;

    expect(map).toBeInstanceOf(Texture);
    expect(map).not.toBe(baseTexture);
    expect(map?.offset.x).toBeCloseTo(0);
    expect(map?.repeat.x).toBeCloseTo(0.5);

    sprite.tick(0.26);
    expect(sprite.currentFrame).toBe(1);
    expect(map?.offset.x).toBeCloseTo(0.5);

    sprite.tick(0.26);
    expect(sprite.currentFrame).toBe(0);
    expect(map?.offset.x).toBeCloseTo(0);
  });

  it('stops on the final frame for a non-looping clip', () => {
    const sprite = new AnimatedSprite2D({
      id: 'sprite-once',
      name: 'Once',
      currentClip: 'attack',
    });

    sprite.setAnimationResource(TEST_RESOURCE);
    sprite.tick(0.4);

    expect(sprite.currentFrame).toBe(2);
    expect(sprite.isPlaying).toBe(false);
  });

  it('uses sequence frame textures and honors duration multipliers with ping-pong playback', () => {
    const sprite = new AnimatedSprite2D({
      id: 'sprite-sequence',
      name: 'Sequence',
      currentClip: 'idle',
    });
    const frameOne = new Texture();
    const frameTwo = new Texture();

    sprite.setAnimationResource(SEQUENCE_RESOURCE);
    sprite.setFrameTexture(0, frameOne);
    sprite.setFrameTexture(1, frameTwo);

    const material = getSpriteMaterial(sprite);

    expect(material.map).toBeInstanceOf(Texture);
    expect(material.map).not.toBe(frameOne);
    expect(material.map?.offset.x).toBeCloseTo(0);
    expect(material.map?.repeat.x).toBeCloseTo(1);

    sprite.tick(0.13);
    expect(sprite.currentFrame).toBe(1);
    expect(material.map?.offset.x).toBeCloseTo(0);
    expect(material.map?.repeat.x).toBeCloseTo(1);

    sprite.tick(0.13);
    expect(sprite.currentFrame).toBe(1);

    sprite.tick(0.13);
    expect(sprite.currentFrame).toBe(0);
  });

  it('serializes authored animation properties and hydrates the sprite from .pix3anim metadata', async () => {
    const sprite = new AnimatedSprite2D({
      id: 'sprite-persisted',
      name: 'Persisted',
      animationResourcePath: 'res://animations/player.pix3anim',
      currentClip: 'attack',
      currentFrame: 1,
      isPlaying: false,
      width: 96,
      height: 64,
      color: '#ff00ff',
    });

    const saver = new SceneSaver();
    const yaml = saver.serializeScene({
      version: '1.0.0',
      metadata: {},
      rootNodes: [sprite],
      nodeMap: new Map([[sprite.nodeId, sprite]]),
    });

    expect(yaml).toContain('animationResourcePath: res://animations/player.pix3anim');
    expect(yaml).toContain('currentClip: attack');
    expect(yaml).toContain('isPlaying: false');
    expect(yaml).not.toContain('\n  frames:');

    const loader = new SceneLoader(
      new StubAssetLoader(new ResourceManager('/'), new AudioService()),
      new ScriptRegistry(),
      new ResourceManager('/')
    );

    const graph = await loader.parseScene(yaml, { filePath: 'res://scenes/main.pix3scene' });
    const loaded = graph.rootNodes[0] as AnimatedSprite2D;
    await flushMicrotasks();

    const material = getSpriteMaterial(loaded);
    const map = material.map;

    expect(loaded.animationResourcePath).toBe('res://animations/player.pix3anim');
    expect(loaded.currentClip).toBe('attack');
    expect(loaded.currentFrame).toBe(1);
    expect(loaded.isPlaying).toBe(false);
    expect(map).toBeInstanceOf(Texture);
    expect(map?.offset.x).toBeCloseTo(0.25);
    expect(map?.repeat.x).toBeCloseTo(0.25);
  });

  it('loads sequence frame textures during scene hydration', async () => {
    const sprite = new AnimatedSprite2D({
      id: 'sprite-sequence-persisted',
      name: 'SequencePersisted',
      animationResourcePath: 'res://animations/player.pix3anim',
      currentClip: 'idle',
      currentFrame: 0,
      isPlaying: true,
    });

    const saver = new SceneSaver();
    const yaml = saver.serializeScene({
      version: '1.0.0',
      metadata: {},
      rootNodes: [sprite],
      nodeMap: new Map([[sprite.nodeId, sprite]]),
    });

    const loader = new SceneLoader(
      new SequenceAssetLoader(new ResourceManager('/'), new AudioService()),
      new ScriptRegistry(),
      new ResourceManager('/')
    );

    const graph = await loader.parseScene(yaml, { filePath: 'res://scenes/main.pix3scene' });
    const loaded = graph.rootNodes[0] as AnimatedSprite2D;
    await flushMicrotasks();

    const material = getSpriteMaterial(loaded);
    expect(material.map).toBeInstanceOf(Texture);

    loaded.tick(0.13);
    expect(loaded.currentFrame).toBe(1);
  });
});

/**
 * Two sequence clips of different lengths whose frames are distinct files. The
 * loader used to key frame textures by the frame's index *inside its clip*, so
 * `attack[0]` overwrote `idle[0]` and the idle pose rendered attack pixels.
 */
const MULTI_CLIP_RESOURCE: AnimationResource = {
  version: '1.0.0',
  texturePath: '',
  clips: [
    {
      name: 'idle',
      fps: 10,
      loop: true,
      playbackMode: 'normal',
      frames: ['idle-0', 'idle-1', 'idle-2'].map(stem => sequenceFrame(stem)),
    },
    {
      name: 'attack',
      fps: 10,
      loop: false,
      playbackMode: 'normal',
      frames: ['attack-0', 'attack-1'].map(stem => sequenceFrame(stem)),
    },
  ],
};

function sequenceFrame(stem: string) {
  return {
    textureIndex: 0,
    offset: { x: 0, y: 0 },
    repeat: { x: 1, y: 1 },
    durationMultiplier: 1,
    anchor: { x: 0.5, y: 1 },
    texturePath: `res://animations/goblin/${stem}.png`,
    boundingBox: { x: 0, y: 0, width: 0, height: 0 },
    collisionPolygon: [],
  };
}

class MultiClipAssetLoader extends AssetLoader {
  readonly loadedPaths: string[] = [];

  async loadAnimationResource(): Promise<AnimationResource> {
    return MULTI_CLIP_RESOURCE;
  }

  async loadTexture(resourcePath: string): Promise<Texture> {
    this.loadedPaths.push(resourcePath);
    const texture = new Texture();
    // Clones keep `name`, so the test can tell which source file a material shows.
    texture.name = resourcePath;
    return texture;
  }
}

async function hydrateMultiClipSprite(
  currentClip: string
): Promise<{ sprite: AnimatedSprite2D; loader: MultiClipAssetLoader }> {
  const authored = new AnimatedSprite2D({
    id: 'goblin',
    name: 'Goblin',
    animationResourcePath: 'res://animations/goblin.pix3anim',
    currentClip,
    isPlaying: false,
  });
  const yaml = new SceneSaver().serializeScene({
    version: '1.0.0',
    metadata: {},
    rootNodes: [authored],
    nodeMap: new Map([[authored.nodeId, authored]]),
  });
  const loader = new MultiClipAssetLoader(new ResourceManager('/'), new AudioService());
  const sceneLoader = new SceneLoader(loader, new ScriptRegistry(), new ResourceManager('/'));
  const graph = await sceneLoader.parseScene(yaml, { filePath: 'res://scenes/main.pix3scene' });
  await flushMicrotasks(8);
  return { sprite: graph.rootNodes[0] as AnimatedSprite2D, loader };
}

describe('AnimatedSprite2D multi-clip sequence textures', () => {
  it('shows each clip its own frame files, not the last clip loaded at that index', async () => {
    const { sprite, loader } = await hydrateMultiClipSprite('idle');
    const material = getSpriteMaterial(sprite);

    // Every distinct frame file is loaded exactly once.
    expect([...loader.loadedPaths].sort()).toEqual(
      ['attack-0', 'attack-1', 'idle-0', 'idle-1', 'idle-2']
        .map(stem => `res://animations/goblin/${stem}.png`)
        .sort()
    );

    expect(material.map?.name).toBe('res://animations/goblin/idle-0.png');
    sprite.currentFrame = 1;
    expect(material.map?.name).toBe('res://animations/goblin/idle-1.png');
    sprite.currentFrame = 2;
    expect(material.map?.name).toBe('res://animations/goblin/idle-2.png');

    sprite.currentClip = 'attack';
    expect(sprite.currentFrame).toBe(0);
    expect(material.map?.name).toBe('res://animations/goblin/attack-0.png');
    sprite.currentFrame = 1;
    expect(material.map?.name).toBe('res://animations/goblin/attack-1.png');

    sprite.currentClip = 'idle';
    expect(material.map?.name).toBe('res://animations/goblin/idle-0.png');
  });
});

describe('AnimatedSprite2D.play', () => {
  it('restarts a finished one-shot clip from frame 0 and refuses unknown clips', async () => {
    const { sprite } = await hydrateMultiClipSprite('attack');
    const material = getSpriteMaterial(sprite);

    expect(sprite.play('attack')).toBe(true);
    expect(sprite.isPlaying).toBe(true);
    sprite.tick(0.5);
    expect(sprite.currentFrame).toBe(1);
    expect(sprite.isPlaying).toBe(false); // one-shot finished
    expect(material.map?.name).toBe('res://animations/goblin/attack-1.png');

    // Same clip without restart: stays where it finished.
    expect(sprite.play('attack')).toBe(true);
    expect(sprite.currentFrame).toBe(1);

    // Same clip with restart: back to frame 0, playing, and advancing again.
    expect(sprite.play('attack', { restart: true })).toBe(true);
    expect(sprite.currentFrame).toBe(0);
    expect(sprite.isPlaying).toBe(true);
    expect(material.map?.name).toBe('res://animations/goblin/attack-0.png');
    sprite.tick(0.11);
    expect(sprite.currentFrame).toBe(1);

    // Unknown clip: refused, nothing changes (no fallback to the first clip).
    expect(sprite.play('jump')).toBe(false);
    expect(sprite.currentClip).toBe('attack');
    expect(sprite.currentFrame).toBe(1);

    // A different clip always starts at frame 0.
    sprite.currentFrame = 1;
    expect(sprite.play('idle')).toBe(true);
    expect(sprite.currentClip).toBe('idle');
    expect(sprite.currentFrame).toBe(0);
    expect(sprite.isPlaying).toBe(true);
    expect(material.map?.name).toBe('res://animations/goblin/idle-0.png');
    expect(sprite.getClipNames()).toEqual(['idle', 'attack']);

    // No name: replay the current clip.
    sprite.currentFrame = 1;
    expect(sprite.play(undefined, { restart: true })).toBe(true);
    expect(sprite.currentClip).toBe('idle');
    expect(sprite.currentFrame).toBe(0);
  });

  it('accepts a clip name before the resource has loaded', () => {
    const sprite = new AnimatedSprite2D({
      id: 'lazy',
      name: 'Lazy',
      animationResourcePath: 'res://animations/goblin.pix3anim',
      isPlaying: false,
    });
    expect(sprite.play('attack')).toBe(true);
    expect(sprite.currentClip).toBe('attack');
    expect(sprite.isPlaying).toBe(true);
    sprite.setAnimationResource(MULTI_CLIP_RESOURCE);
    expect(sprite.currentClip).toBe('attack');
  });
});

describe('AnimatedSprite2D in a running scene', () => {
  const oneShot = (name: string, stem: string, length = 2): AnimationResource => ({
    version: '1.0.0',
    texturePath: '',
    clips: [
      {
        name,
        fps: 10,
        loop: false,
        playbackMode: 'normal',
        frames: Array.from({ length }, (_, i) => sequenceFrame(`${stem}-${i}`)),
      },
    ],
  });
  const BOOM = oneShot('boom', 'boom');
  const HIT = oneShot('hit', 'hit', 5);
  const LAST = oneShot('boom', 'last');
  for (const { clips } of [HIT, LAST]) {
    Object.assign(clips[0].frames[1], { events: [{ signal: 'struck', args: '' }] });
  }
  const RESOURCES: Record<string, AnimationResource> = {
    'res://goblin.pix3anim': MULTI_CLIP_RESOURCE,
    'res://boom.pix3anim': BOOM,
    'res://puff.pix3anim': oneShot('boom', 'puff'),
    'res://long.pix3anim': oneShot('boom', 'long', 5),
    'res://hit.pix3anim': HIT,
    'res://last.pix3anim': LAST,
    'res://hero.pix3anim': {
      ...BOOM,
      clips: ['spawn', 'idle'].flatMap(name => oneShot(name, `hero-${name}`).clips),
    },
  };

  /** A scene whose pictures arrive when the test says so. */
  const runningScene = () => {
    const waiting: (() => void)[] = [];
    const loader = {
      loadAnimationResource: async (path: string) => RESOURCES[path],
      loadTexture: (name: string) =>
        new Promise<Texture>(resolve =>
          waiting.push(() => resolve(Object.assign(new Texture(), { name })))
        ),
    };
    const root = new NodeBase({ id: 'root' });
    root.scene = { getAssetLoader: () => loader } as unknown as SceneService;
    const picturesArrive = async (): Promise<void> => {
      await flushMicrotasks(8);
      waiting.splice(0).forEach(arrive => arrive());
      await flushMicrotasks(8);
    };
    return { root, picturesArrive };
  };
  const shown = (sprite: AnimatedSprite2D): string | undefined =>
    getSpriteMaterial(sprite).map?.name.replace(/^.*\//, '');

  it('plays a one-shot from its first frame, however long the pictures take', async () => {
    const { root, picturesArrive } = runningScene();
    const boom = new AnimatedSprite2D({ id: 'b', animationResourcePath: 'res://boom.pix3anim' });
    root.adoptChild(boom);
    await flushMicrotasks(8);
    boom.tick(1);
    expect(boom.isPlaying).toBe(true);

    await picturesArrive();
    expect(shown(boom)).toBe('boom-0.png');
    boom.tick(0.11);
    expect(shown(boom)).toBe('boom-1.png');
  });

  it('another animation: the last picture stands until it is there with all its pictures', async () => {
    const { root, picturesArrive } = runningScene();
    const goblin = new AnimatedSprite2D({
      id: 'g',
      animationResourcePath: 'res://goblin.pix3anim',
    });
    root.adoptChild(goblin);
    await picturesArrive();
    goblin.tick(0.11);

    goblin.animationResourcePath = 'res://boom.pix3anim';
    goblin.tick(1);
    expect(shown(goblin)).toBe('idle-1.png');
    // A clip of the coming animation can be asked for already.
    const finished = vi.fn();
    goblin.connect('animation-finished', {}, finished);
    expect(goblin.play('boom')).toBe(true);
    goblin.tick(1);
    expect([goblin.currentClip, shown(goblin)]).toEqual(['boom', 'idle-1.png']);

    await picturesArrive();
    expect(goblin.getClipNames()).toEqual(['boom']);
    expect([goblin.isPlaying, shown(goblin)]).toEqual([true, 'boom-0.png']);
    expect(finished).not.toHaveBeenCalled();
  });

  it('the end of a one-shot is not the end of the one that replaces it', async () => {
    const { root, picturesArrive } = runningScene();
    const fx = new AnimatedSprite2D({
      id: 'f',
      animationResourcePath: 'res://puff.pix3anim',
      freeOnFinish: true,
    });
    const finished = vi.fn();
    fx.connect('animation-finished', {}, finished);
    root.adoptChild(fx);
    await picturesArrive();
    fx.tick(0.11);

    // Both files call their only clip the same.
    fx.animationResourcePath = 'res://boom.pix3anim';
    fx.play('boom', { restart: true });
    fx.tick(1);
    NodeBase.flushFreeQueue();
    expect([fx.isDisposed, shown(fx)]).toEqual([false, 'puff-1.png']);
    expect(finished).not.toHaveBeenCalled();

    await picturesArrive();
    expect(shown(fx)).toBe('boom-0.png');
    fx.tick(0.11);
    expect(shown(fx)).toBe('boom-1.png');
    fx.tick(0.1);
    expect(finished).toHaveBeenCalledTimes(1);
  });

  it.each([0.31, 1])(
    'a frame event that asks for another animation ends a tick of %d s',
    async dt => {
      const { root, picturesArrive } = runningScene();
      const fx = new AnimatedSprite2D({ id: 'f', animationResourcePath: 'res://hit.pix3anim' });
      root.adoptChild(fx);
      await picturesArrive();
      const finished = vi.fn();
      fx.connect('animation-finished', {}, finished);
      fx.connect('struck', {}, () => (fx.animationResourcePath = 'res://boom.pix3anim'));
      fx.tick(dt);
      expect([shown(fx), fx.isPlaying]).toEqual(['hit-1.png', true]);
      await picturesArrive();
      expect([shown(fx), fx.isPlaying]).toEqual(['boom-0.png', true]);
      expect(finished).not.toHaveBeenCalled();
    }
  );

  // 0.31 s are the last frame and the end of the clip in one tick.
  it.each([
    [0.11, 'res://puff.pix3anim'],
    [0.31, 'res://puff.pix3anim'],
    [0.31, 'res://gone.pix3anim'],
  ])(
    'a last frame that asks for another animation (%d s, %s) does not stand still',
    async (dt, next) => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const { root, picturesArrive } = runningScene();
      const fx = new AnimatedSprite2D({
        id: 'f',
        animationResourcePath: 'res://last.pix3anim',
        freeOnFinish: true,
      });
      root.adoptChild(fx);
      await picturesArrive();
      fx.connect('struck', {}, () => (fx.animationResourcePath = next));
      fx.tick(dt);
      await picturesArrive();
      NodeBase.flushFreeQueue();
      expect([fx.isPlaying, fx.isDisposed]).toEqual([true, false]);
      fx.tick(0.11);
      NodeBase.flushFreeQueue();
      expect([fx.isPlaying, fx.isDisposed]).toEqual([false, true]);
      warn.mockRestore();
    }
  );

  it('a clip asked for by name is that clip of the next animation, fallback or not', async () => {
    const { root, picturesArrive } = runningScene();
    const hero = new AnimatedSprite2D({ id: 'h', animationResourcePath: 'res://goblin.pix3anim' });
    root.adoptChild(hero);
    await picturesArrive();
    expect(hero.currentClip).toBe('idle'); // no clip is named: the first one

    hero.animationResourcePath = 'res://hero.pix3anim';
    expect(hero.play('idle', { restart: true })).toBe(true);
    await picturesArrive();
    expect([hero.currentClip, shown(hero)]).toEqual(['idle', 'hero-idle-0.png']);
  });

  it.each([
    ['goblin', 'boom', 1], // a clip of another name
    ['puff', 'long', 4], // the same clip with more frames
    ['puff', 'boom', 7], // past the end: the last one
  ])('from %s to %s: a frame asked for right after is one of the new', async (from, to, frame) => {
    const { root, picturesArrive } = runningScene();
    const die = new AnimatedSprite2D({
      id: 'd',
      animationResourcePath: `res://${from}.pix3anim`,
      isPlaying: false,
    });
    root.adoptChild(die);
    await picturesArrive();

    die.animationResourcePath = `res://${to}.pix3anim`;
    die.currentFrame = frame;
    await picturesArrive();
    const { frames } = RESOURCES[`res://${to}.pix3anim`].clips[0];
    expect(shown(die)).toBe(`${to}-${Math.min(frame, frames.length - 1)}.png`);
  });

  it('a frame asked of an animation that never came is not asked of the next one', async () => {
    const { root, picturesArrive } = runningScene();
    const die = new AnimatedSprite2D({ id: 'd', animationResourcePath: 'res://goblin.pix3anim' });
    root.adoptChild(die);
    await picturesArrive();

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    die.animationResourcePath = 'res://missing.pix3anim';
    die.currentFrame = 1;
    await picturesArrive();
    expect([shown(die), warn.mock.calls.length]).toEqual(['idle-0.png', 1]);
    warn.mockRestore();

    die.animationResourcePath = 'res://boom.pix3anim';
    await picturesArrive();
    expect(shown(die)).toBe('boom-0.png');
  });

  it('plays without a picture that did not load; loadFiles() asks for it again', async () => {
    let online = false;
    const loader = {
      loadAnimationResource: async () => BOOM,
      loadTexture: async (name: string) => {
        if (!online && name.includes('boom-1')) throw new Error('offline');
        return Object.assign(new Texture(), { name });
      },
    } as unknown as AssetLoader;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const boom = new AnimatedSprite2D({ id: 'b', animationResourcePath: 'res://boom.pix3anim' });
    await boom.loadFiles(loader);
    expect(shown(boom)).toBe('boom-0.png');
    boom.tick(0.11);
    expect([boom.currentFrame, shown(boom)]).toEqual([1, undefined]);
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();

    online = true;
    await boom.loadFiles(loader);
    expect([boom.currentFrame, shown(boom)]).toEqual([1, 'boom-1.png']);
  });

  it('measures `native` by the first picture of the clip, whatever order they land in', async () => {
    const size: Record<string, number> = { 'boom-0': 100, 'boom-1': 50 };
    const loader = {
      loadAnimationResource: async () => BOOM,
      loadTexture: async (path: string) => {
        const width = size[/boom-\d/.exec(path)?.[0] ?? ''];
        if (width === 100) await flushMicrotasks(8);
        return Object.assign(new Texture(), { image: { width, height: width } });
      },
    };
    const boom = new AnimatedSprite2D({
      id: 'b',
      animationResourcePath: 'res://boom.pix3anim',
      sizeMode: 'native',
      width: 200,
      currentFrame: 1,
      isPlaying: false,
    });
    await boom.loadFiles(loader as unknown as AssetLoader);
    const mesh = boom.getObjectByProperty('isMesh', true) as Mesh;
    expect(mesh.scale.x).toBe(100); // half of the first one, which is the node's 200
  });
});

describe('AnimatedSprite2D.anchor', () => {
  it('changed in place moves the pivot on the next tick, with no clip playing', () => {
    const sprite = new AnimatedSprite2D({ id: 's', width: 100, height: 100 });
    const mesh = sprite.getObjectByProperty('isMesh', true) as Mesh;
    sprite.anchor.x = 0;
    sprite.tick(1 / 60);
    expect(mesh.position.toArray()).toEqual([50, 0, 0]);
  });
});

describe('AnimatedSprite2D keeps the authored clip in the file (write-model, S12 §4.2)', () => {
  const save = (sprite: AnimatedSprite2D): string =>
    new SceneSaver().serializeScene({
      version: '1.0.0',
      metadata: {},
      rootNodes: [sprite],
      nodeMap: new Map([[sprite.nodeId, sprite]]),
    });

  it('no clip named: the first one plays, the file still names none', async () => {
    const { sprite } = await hydrateMultiClipSprite('');
    expect(sprite.currentClip).toBe('idle'); // what plays
    expect(save(sprite)).not.toContain('currentClip');
    expect(sprite.properties.currentClip).toBeUndefined();
  });

  it('a clip the resource lacks: the first one plays, the file keeps the name', async () => {
    const { sprite } = await hydrateMultiClipSprite('jump');
    expect(sprite.currentClip).toBe('idle');
    expect(save(sprite)).toContain('currentClip: jump');
  });

  it('choosing a clip (inspector or play) is an edit', async () => {
    const { sprite } = await hydrateMultiClipSprite('');
    sprite.currentClip = 'attack';
    expect(save(sprite)).toContain('currentClip: attack');
    const other = (await hydrateMultiClipSprite('')).sprite;
    expect(other.play('attack')).toBe(true);
    expect(save(other)).toContain('currentClip: attack');
  });
});
