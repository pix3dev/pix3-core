import {
  AnimationPlayerBehavior,
  NodeBase,
  resolveClipTimeline,
  spokenSeconds,
  type CutsceneHandle,
  type KeyframeClip,
  type SceneRunner,
} from '@pix3/runtime';

/**
 * Cutscenes on their own (`debug.cutscene` and the overlay's Cutscenes tab): play a clip of the live
 * scene from any line without playing the game up to it, and a piece of it over and over.
 */

export interface CutsceneLine {
  /** Locale key of the text (the text itself in a project without locales). */
  readonly line: string;
  readonly speaker: string;
  readonly text: string;
  readonly start: number;
  readonly end: number;
}

export interface CutsceneInfo {
  /** `<node>/<clip>`: what `play` and `?cutscene=` take. */
  readonly id: string;
  readonly node: string;
  readonly clip: string;
  readonly seconds: number;
  readonly loop: boolean;
  readonly lines: readonly CutsceneLine[];
}

export interface PlayCutsceneOptions {
  /** Where to begin: seconds into the clip, or a line of it. Default: the start. */
  readonly from?: number | string;
  /** Where to end: seconds, or a line — then the end of that line. Default: the end of the clip. */
  readonly to?: number | string;
  /** Begin again when the piece is over, until `stop`. */
  readonly repeat?: boolean;
}

export interface CutsceneStatus {
  readonly id: string;
  readonly time: number;
  readonly from: number;
  readonly to: number;
  readonly repeat: boolean;
}

interface Found {
  readonly info: CutsceneInfo;
  /** Id and name of the node, either may be asked for. */
  readonly names: readonly string[];
  readonly player: AnimationPlayerBehavior;
}

interface Run {
  readonly found: Found;
  readonly from: number;
  readonly to: number;
  readonly repeat: boolean;
  readonly handle: CutsceneHandle;
}

const ROUND = 1000;
const rounded = (seconds: number): number => Math.round(seconds * ROUND) / ROUND;

export class Cutscenes {
  private run: Run | null = null;
  private readonly unsubscribe: () => void;

  constructor(
    private readonly runner: Pick<SceneRunner, 'getLiveRootNodes' | 'subscribeFrameStats'>
  ) {
    this.unsubscribe = runner.subscribeFrameStats(() => this.follow());
  }

  dispose(): void {
    this.unsubscribe();
    // What is playing goes on to its end, and is not begun again.
    this.run = null;
  }

  /** The clips of the live scene, their lines at the times they are said in the current language. */
  list(): readonly CutsceneInfo[] {
    return this.found().map(({ info }) => info);
  }

  /** What `play` started and is still on; null when nothing is. */
  status(): CutsceneStatus | null {
    if (!this.run) return null;
    const { found, from, to, repeat } = this.run;
    const time = rounded(found.player.currentTime);
    return { id: found.info.id, time, from, to, repeat };
  }

  /**
   * Play a clip as a cutscene. From the middle, everything before is as if it had been: the pose,
   * the camera, the events. Throws what is wrong with the request.
   */
  play(id: string, options: PlayCutsceneOptions = {}): CutsceneStatus {
    const all = this.found();
    const found = all.find(one => one.names.includes(id));
    if (!found) {
      const known = all.map(({ info }) => info.id).join(', ') || 'none';
      throw new Error(`No clip "${id}" in the running scene; there are: ${known}.`);
    }
    const from = secondsAt(found.info, options.from ?? 0, 'start');
    const to = secondsAt(found.info, options.to ?? found.info.seconds, 'end');
    if (to <= from) throw new Error(`Nothing to play from ${from} s to ${to} s.`);
    this.start(found, from, to, options.repeat ?? false);
    return { id: found.info.id, time: from, from, to, repeat: options.repeat ?? false };
  }

  stop(): void {
    const { run } = this;
    this.run = null;
    run?.handle.stop();
  }

  private start(found: Found, from: number, to: number, repeat: boolean): void {
    const { player, info } = found;
    const { scene, node } = player;
    if (!scene || !node) return;
    this.run = null;
    const handle = scene.cutscene.playCinematic(node.nodeId, {
      clip: info.clip,
      // The bars are there already when it begins in the middle.
      ...(from > 0 ? { letterboxEnterSec: 0 } : {}),
    });
    if (from > 0) player.fastForward(from);
    this.run = { found, from, to, repeat, handle };
    void handle.done.then(outcome => {
      if (this.run?.handle !== handle) return;
      this.run = null;
      // Stopped or skipped by the game or the person: they are done with it.
      if (outcome === 'finished' && repeat) this.start(found, from, to, true);
    });
  }

  /** Every frame: a piece that ends before its clip does. */
  private follow(): void {
    const { run } = this;
    if (!run?.handle.isActive || run.to >= run.found.info.seconds) return;
    if (run.found.player.currentTime < run.to) return;
    if (run.repeat) this.start(run.found, run.from, run.to, true);
    else this.stop();
  }

  private found(): Found[] {
    const all: Found[] = [];
    const visit = (node: NodeBase): void => {
      const player = node.getComponent(AnimationPlayerBehavior);
      for (const clip of player?.getAnimationSet().clips ?? []) {
        if (player) all.push(describeClip(node, player, clip));
      }
      for (const child of node.children) if (child instanceof NodeBase) visit(child);
    };
    for (const root of this.runner.getLiveRootNodes()) visit(root);
    return all;
  }
}

const describeClip = (
  node: NodeBase,
  player: AnimationPlayerBehavior,
  clip: KeyframeClip
): Found => {
  const localization = player.scene?.localization ?? null;
  const timeline = resolveClipTimeline(clip, line => spokenSeconds(localization, line));
  const lines = timeline.lines.map(({ line, speaker, start, end }) => ({
    line,
    speaker,
    text: localization?.tr(line) ?? line,
    start: rounded(start),
    end: rounded(end),
  }));
  const id = `${node.nodeId}/${clip.name}`;
  return {
    info: {
      id,
      node: node.name,
      clip: clip.name,
      seconds: rounded(timeline.clip.duration),
      loop: clip.loop,
      lines,
    },
    names: [id, `${node.name}/${clip.name}`],
    player,
  };
};

const secondsAt = (info: CutsceneInfo, at: number | string, edge: 'start' | 'end'): number => {
  const seconds = Number(at);
  const line = typeof at === 'string' ? info.lines.find(one => one.line === at) : undefined;
  if (line) return line[edge];
  if (at === '' || !Number.isFinite(seconds)) {
    const known = info.lines.map(one => one.line).join(', ') || 'none';
    throw new Error(`"${at}" is neither seconds nor a line of ${info.id}; its lines: ${known}.`);
  }
  return Math.min(Math.max(0, seconds), info.seconds);
};

/** `?cutscene=<node>/<clip>&from=<seconds|line>`: what the page begins with. */
export const cutsceneOfUrl = (search: string): { id: string; from: string } | null => {
  const params = new URLSearchParams(search);
  const id = params.get('cutscene');
  return id ? { id, from: params.get('from') || '0' } : null;
};

/**
 * Begin with the clip the URL names as soon as the scene runs. `hold` is asked then: while it keeps
 * the game (the browser has not let the page sound yet), nothing starts. Returns the cancel.
 */
export function startFromUrl(
  cutscenes: Cutscenes,
  runner: Pick<SceneRunner, 'getLiveRootNodes' | 'subscribeFrameStats'>,
  search: string,
  hold: (go: () => void) => void
): () => void {
  const asked = cutsceneOfUrl(search);
  if (!asked) return () => undefined;
  const unsubscribe = runner.subscribeFrameStats(() => {
    if (runner.getLiveRootNodes().length === 0) return;
    unsubscribe();
    hold(() => {
      try {
        cutscenes.play(asked.id, { from: asked.from });
      } catch (error) {
        console.warn(`[pix3] ?cutscene: ${error instanceof Error ? error.message : error}`);
      }
    });
  });
  return unsubscribe;
}
