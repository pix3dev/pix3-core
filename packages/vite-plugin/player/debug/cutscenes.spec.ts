import {
  AnimationPlayerBehavior,
  Node2D,
  SceneService,
  type NodeBase,
  type SceneRunnerFrameSample,
} from '@pix3/runtime';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { Cutscenes, cutsceneOfUrl, startFromUrl } from './cutscenes';
import { CutscenesTab } from './cutscenes-tab';

const END = { line: 'Second', edge: 'end', offset: 0.5 };
const CLIPS = {
  clips: [
    {
      name: 'talk',
      duration: 20,
      end: END,
      loop: false,
      tracks: [
        {
          id: 'said',
          kind: 'dialogue',
          keys: [
            { time: 1, line: 'First', speaker: 'Ann' },
            { time: 5, line: 'Second', speaker: 'Bob' },
          ],
        },
        { id: 'cue', kind: 'event', keys: [{ time: 2, signal: 'door' }] },
      ],
    },
  ],
};

const scene = () => {
  const host = new Node2D({ id: 'director', name: 'Director' });
  const player = new AnimationPlayerBehavior('p', 'core:AnimationPlayer');
  player.config = { ...player.config, autoplay: '', animations: CLIPS };
  const service = new SceneService();
  service.setDelegate({
    findNodeById: (id: string) => (id === 'director' ? host : null),
    getRootNodes: () => [host],
    getInputService: () => null,
    getAudioService: () => null,
    getAssetLoader: () => null,
    getActiveCameraNode: () => null,
  } as unknown as Parameters<SceneService['setDelegate']>[0]);
  player.scene = service;
  host.addComponent(player);
  const listeners = new Set<(sample: SceneRunnerFrameSample) => void>();
  let roots: NodeBase[] = [host];
  const runner = {
    getLiveRootNodes: () => roots,
    subscribeFrameStats: (listener: (sample: SceneRunnerFrameSample) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  const frame = (dt: number): void => {
    player.onUpdate(dt);
    for (const listener of [...listeners]) listener({} as SceneRunnerFrameSample);
  };
  return {
    host,
    player,
    runner,
    frame,
    setRoots: (next: NodeBase[]) => (roots = next),
    cutscenes: new Cutscenes(runner),
  };
};

afterEach(() => vi.restoreAllMocks());

describe('Cutscenes', () => {
  it('lists the clips with their lines at the times they are said', () => {
    const [clip] = scene().cutscenes.list();
    expect(clip).toMatchObject({ id: 'director/talk', node: 'Director', clip: 'talk' });
    expect(clip.lines.map(({ line, speaker, start }) => [line, speaker, start])).toEqual([
      ['First', 'Ann', 1],
      ['Second', 'Bob', 5],
    ]);
    expect(clip.seconds).toBeCloseTo(clip.lines[1].end + 0.5);
  });

  it('begins at a line, with what happened before it done', () => {
    const { cutscenes, host, player } = scene();
    const door = vi.fn();
    host.connect('door', host, door);
    expect(cutscenes.play('Director/talk', { from: 'Second' })).toMatchObject({ from: 5 });
    expect(door).toHaveBeenCalledTimes(1);
    expect(player.currentTime).toBe(5);
    expect(cutscenes.status()).toMatchObject({ id: 'director/talk', time: 5, repeat: false });
  });

  it('plays one line over and over until it is stopped', () => {
    const { cutscenes, player, frame } = scene();
    const { to } = cutscenes.play('director/talk', { from: 'First', to: 'First', repeat: true });
    frame(to - 1 + 0.01);
    expect(player.currentTime).toBe(1);
    expect(player.isPlaying).toBe(true);
    cutscenes.stop();
    expect(player.isPlaying).toBe(false);
    expect(cutscenes.status()).toBeNull();
  });

  it('repeats a whole clip, but not one the game has stopped', async () => {
    const { cutscenes, player, frame } = scene();
    cutscenes.play('director/talk', { repeat: true });
    frame(20);
    await Promise.resolve();
    expect(player.isPlaying).toBe(true);
    player.scene?.cancelActiveCutscene();
    await Promise.resolve();
    expect(cutscenes.status()).toBeNull();
    expect(player.isPlaying).toBe(false);
  });

  it('says what is wrong with a request', () => {
    const { cutscenes } = scene();
    expect(() => cutscenes.play('nobody/talk')).toThrow(/there are: director\/talk/);
    expect(() => cutscenes.play('director/talk', { from: 'Third' })).toThrow(/First, Second/);
    expect(() => cutscenes.play('director/talk', { from: 4, to: 3 })).toThrow(/Nothing to play/);
  });
});

describe('the page that begins with a cutscene', () => {
  it('reads the clip and the place from the URL', () => {
    expect(cutsceneOfUrl('?debug&cutscene=director%2Ftalk&from=2.5')).toEqual({
      id: 'director/talk',
      from: '2.5',
    });
    expect(cutsceneOfUrl('?debug')).toBeNull();
  });

  it('starts it once the scene runs and the page may sound', () => {
    const { cutscenes, runner, frame, player, host, setRoots } = scene();
    let go = (): void => undefined;
    const hold = vi.fn((start: () => void) => {
      go = start;
    });
    setRoots([]);
    startFromUrl(cutscenes, runner, '?cutscene=director/talk&from=Second', hold);
    frame(0.1);
    expect(hold).not.toHaveBeenCalled();
    setRoots([host]);
    frame(0.1);
    frame(0.1);
    expect(hold).toHaveBeenCalledTimes(1);
    expect(player.isPlaying).toBe(false);
    go();
    expect(player.currentTime).toBe(5);
  });
});

describe('CutscenesTab', () => {
  it('plays from the line that is clicked and marks the line that is on', () => {
    const { cutscenes, player } = scene();
    const pane = document.createElement('div');
    const tab = new CutscenesTab(cutscenes, pane);
    tab.show(true);
    const lines = [...pane.querySelectorAll<HTMLElement>('.line')];
    expect(lines.map(line => line.textContent)).toEqual(['1.0Ann: First', '5.0Bob: Second']);
    lines[1].click();
    expect(player.currentTime).toBe(5);
    expect(lines.map(line => line.getAttribute('aria-pressed'))).toEqual(['false', 'true']);
    pane.querySelector<HTMLElement>('[data-cutscene="stop"]')?.click();
    expect(player.isPlaying).toBe(false);
  });
});
