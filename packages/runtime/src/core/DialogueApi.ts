import type { AudioPlayback } from './AudioService';
import {
  readClipName,
  readConversation,
  type ClipName,
  type Conversation,
  type ConversationChoice,
  type ConversationLine,
  type ConversationNode,
} from './conversation';
import type { CutsceneHandle } from './CutsceneApi';
import type { SceneService } from './SceneService';
import type { Subtitle } from './SubtitlesApi';

/** The line being said. */
export interface DialogueLine extends Subtitle {
  /** Picture of the speaker: `cast.<speaker>` of the locale's `sprites`; null — none. */
  readonly portrait: string | null;
}

/** An answer the player may give now. */
export interface DialogueAnswer {
  /** Its locale key. */
  readonly line: string;
  readonly text: string;
}

export interface DialogueOptions {
  /** The game's answers to the `if` names of the file, asked when the line or the answer comes. */
  readonly conditions?: Readonly<Record<string, () => boolean>>;
  /** The `event` names of the file, as the conversation comes to them. */
  readonly onEvent?: (event: string) => void;
}

export type DialogueOutcome = 'finished' | 'stopped';

/** Nodes passed without a word before it is taken for a circle. */
const MAX_SILENT_NODES = 100;
/** A cutscene of a conversation can be skipped after this many seconds. */
const CUTSCENE_SKIPPABLE_AFTER = 0.5;

/** A conversation on its way ({@link DialogueApi.start}): what is said now, and the ways on. */
export class DialogueRun {
  /** How it ended. Never rejects. */
  readonly done: Promise<DialogueOutcome>;
  private settle!: (outcome: DialogueOutcome) => void;
  private active = true;
  private conversation: Conversation | null = null;
  private node: ConversationNode | null = null;
  private said: ConversationLine | null = null;
  /** Lines of the node still to be said. */
  private ahead: ConversationLine[] = [];
  private answers: ConversationChoice[] = [];
  /** Nodes passed since the player last saw anything of it. */
  private silent = 0;
  private cutscene: CutsceneHandle | null = null;
  private readonly missing = new Set<string>();
  private voice: { silenced: boolean; playback: AudioPlayback | null } | null = null;

  /** @internal See {@link DialogueApi.start}. */
  constructor(
    private readonly scene: SceneService,
    /** What it is told by in the console. */
    private readonly name: string,
    private readonly options: DialogueOptions,
    private readonly changed: () => void
  ) {
    this.done = new Promise(resolve => {
      this.settle = resolve;
    });
  }

  get isActive(): boolean {
    return this.active;
  }

  /** The line that is said; null while the file loads and while a cutscene plays. */
  get line(): DialogueLine | null {
    if (!this.said) return null;
    const { line, speaker } = this.said;
    const { localization } = this.scene;
    const cast = `cast.${speaker}`;
    return {
      line,
      text: localization.tr(line),
      speaker,
      speakerName: speaker && localization.has(cast) ? localization.tr(cast) : speaker,
      portrait: speaker ? localization.trSprite(cast) : null,
    };
  }

  /** The answers to choose from: they come with the last line of a node, and it waits for one. */
  get choices(): readonly DialogueAnswer[] {
    const { localization } = this.scene;
    return this.answers.map(({ line }) => ({ line, text: localization.tr(line) }));
  }

  /** On to the next line. Nothing while there is an answer to give, or a cutscene plays. */
  advance(): void {
    if (this.active && this.said && this.answers.length === 0) this.goOn();
  }

  /** Give the answer at `index` of {@link choices}. */
  choose(index: number): void {
    const answer = this.active ? this.answers[index] : undefined;
    if (!answer) return;
    this.answers = [];
    if (answer.event) this.tell(answer.event);
    if (this.active) this.enter(answer.next);
  }

  /** Break the conversation off. */
  stop(): void {
    this.end('stopped');
  }

  /** @internal The file is here. */
  begin(data: unknown): void {
    if (!this.active) return;
    const { conversation, problems } = readConversation(data);
    for (const { kind, path, message } of problems) {
      if (kind !== 'unreachable') {
        console.warn(`[Dialogue] ${this.name}: ${path.join('.')} ${message}.`);
      }
    }
    this.conversation = conversation;
    this.enter(conversation.start);
  }

  private enter(id: string | undefined): void {
    let next = id;
    while (this.active) {
      const nodes = this.conversation?.nodes ?? {};
      const node = next !== undefined && Object.hasOwn(nodes, next) ? nodes[next] : null;
      if (!node) return this.end('finished');
      if ((this.silent += 1) > MAX_SILENT_NODES) {
        console.warn(`[Dialogue] ${this.name}: "${next}" goes round and round without a word.`);
        return this.end('stopped');
      }
      this.node = node;
      if (node.event) this.tell(node.event);
      if (!this.active) return;
      const clip = node.cutscene ? readClipName(node.cutscene) : null;
      if (clip) return this.playCutscene(node, clip);
      if (this.sayNode(node)) return;
      next = node.next;
    }
  }

  /** Say the lines of a node, offer its answers. False when there is neither. */
  private sayNode(node: ConversationNode): boolean {
    this.ahead = [...node.lines];
    const first = this.nextLine();
    if (first) {
      this.say(first);
      return true;
    }
    this.said = null;
    this.silence();
    this.offer();
    return this.answers.length > 0;
  }

  /** Conditions are asked when the line comes: the game may have changed since the one before. */
  private nextLine(): ConversationLine | undefined {
    while (this.ahead.length > 0) {
      const line = this.ahead.shift();
      if (line && this.holds(line.if)) return line;
    }
    return undefined;
  }

  /** After a line: the next one, else the next node. */
  private goOn(): void {
    const line = this.nextLine();
    if (line) return this.say(line);
    // The line that was still to come when this one was said is not said after all.
    this.offer();
    if (this.active && this.answers.length === 0) this.enter(this.node?.next);
  }

  private say(line: ConversationLine): void {
    this.said = line;
    this.speak(line.line);
    this.offer();
  }

  /** With the last line come the answers. */
  private offer(): void {
    this.answers = this.ahead.some(line => this.holds(line.if))
      ? []
      : (this.node?.choices ?? []).filter(choice => this.holds(choice.if));
    if (this.said || this.answers.length > 0) this.silent = 0;
    this.changed();
  }

  private playCutscene(node: ConversationNode, { node: host, clip }: ClipName): void {
    this.said = null;
    this.silence();
    this.changed();
    if (!this.active) return;
    const cutscene = this.scene.cutscene.playCinematic(host, {
      clip,
      skippableAfter: CUTSCENE_SKIPPABLE_AFTER,
    });
    this.cutscene = cutscene;
    void cutscene.done.then(() => {
      if (this.cutscene === cutscene) this.cutscene = null;
      if (this.active && this.node === node && !this.sayNode(node)) this.enter(node.next);
    });
  }

  private holds(condition: string | undefined): boolean {
    if (!condition) return true;
    const { conditions = {} } = this.options;
    if (Object.hasOwn(conditions, condition)) return conditions[condition]();
    if (!this.missing.has(condition)) {
      this.missing.add(condition);
      console.warn(
        `[Dialogue] ${this.name}: nobody answers the condition "${condition}" (start's "conditions"): taken for no.`
      );
    }
    return false;
  }

  private tell(event: string): void {
    this.options.onEvent?.(event);
  }

  private speak(line: string): void {
    this.silence();
    const file = this.scene.localization.trVoice(line)?.file;
    if (!file) return;
    const voice: NonNullable<typeof this.voice> = { silenced: false, playback: null };
    this.voice = voice;
    this.scene.audio.play(file, { bus: 'voice' }).then(
      playback => {
        if (voice.silenced) playback?.stop();
        else voice.playback = playback;
      },
      error => console.warn(`[Dialogue] ${this.name}: "${file}" does not play:`, error)
    );
  }

  private silence(): void {
    if (!this.voice) return;
    this.voice.silenced = true;
    this.voice.playback?.stop();
    this.voice = null;
  }

  private end(outcome: DialogueOutcome): void {
    if (!this.active) return;
    this.active = false;
    this.said = null;
    this.answers = [];
    this.silence();
    this.settle(outcome);
    this.cutscene?.stop();
    this.cutscene = null;
    this.changed();
  }
}

/**
 * `scene.dialogue`: conversations with answers, from files `dialogues/<name>.json`. It says what is
 * said and what may be answered; `core:DialogueBox` draws it, or a view of the game's own
 * ({@link onChange}).
 *
 * @example
 * const { done } = this.scene.dialogue.start('res://dialogues/gate.json', {
 *   conditions: { hasKey: () => this.keys > 0 },
 *   onEvent: event => event === 'openGate' && this.openGate(),
 * });
 * await done;
 */
export class DialogueApi {
  private run: DialogueRun | null = null;
  private readonly views = new Set<(run: DialogueRun | null) => void>();
  private stopListening: (() => void) | null = null;

  constructor(private readonly scene: SceneService) {}

  /** The conversation that is on; null when nobody talks. */
  get active(): DialogueRun | null {
    return this.run;
  }

  /**
   * Begin a conversation: a file (`res://dialogues/gate.json`), or its data. One at a time: another
   * that is on is stopped. The player's input goes on reaching the game — a game that should stand
   * still meanwhile asks {@link active}.
   */
  start(source: string | object, options: DialogueOptions = {}): DialogueRun {
    const before = this.run;
    this.run = null; // first: nobody is told that nobody talks
    before?.stop();
    const name = typeof source === 'string' ? source : 'conversation';
    const run: DialogueRun = new DialogueRun(this.scene, name, options, () => {
      if (this.run !== run) return;
      if (!run.isActive) this.run = null;
      this.show();
    });
    this.run = run;
    this.stopListening ??= this.scene.localization.onChange(() => this.show());
    if (this.views.size === 0) {
      console.warn(
        `[Dialogue] ${name}: nothing draws it. Put core:DialogueBox in the scene, or use scene.dialogue.onChange.`
      );
    }
    if (before) this.show();
    if (typeof source === 'string') void this.load(run, source);
    else run.begin(source);
    return run;
  }

  /**
   * Be told of every change (another line, answers, the end: null, another locale), and at once what
   * is on now. Returns what ends it.
   */
  onChange(view: (run: DialogueRun | null) => void): () => void {
    this.views.add(view);
    view(this.run);
    return () => this.views.delete(view);
  }

  /** @internal The scene is over. */
  clear(): void {
    this.run?.stop();
    this.stopListening?.();
    this.stopListening = null;
  }

  private async load(run: DialogueRun, file: string): Promise<void> {
    try {
      const text = await this.scene.getResourceManager()?.readText(file);
      run.begin(JSON.parse(text ?? ''));
    } catch (error) {
      console.error(`[Dialogue] ${file} does not load:`, error);
      run.stop();
    }
  }

  private show(): void {
    for (const view of this.views) view(this.run);
  }
}
