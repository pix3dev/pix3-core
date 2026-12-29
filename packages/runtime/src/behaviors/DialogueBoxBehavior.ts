import { Script } from '../core/ScriptComponent';
import type { DialogueRun } from '../core/DialogueApi';
import type { PropertySchema } from '../fw/property-schema';
import { NodeBase } from '../nodes/NodeBase';
import { Sprite2D } from '../nodes/2D/Sprite2D';
import { Label2D } from '../nodes/2D/UI/Label2D';
import { UIControl2D } from '../nodes/2D/UI/UIControl2D';

/** The parts of the box: where each is looked for below the node, by name. */
const PARTS = {
  text: { label: 'Text', name: 'Text', description: 'Label2D the words are written on' },
  speaker: { label: 'Speaker', name: 'Name', description: "Label2D of the speaker's name" },
  portrait: { label: 'Portrait', name: 'Portrait', description: "Sprite2D of the speaker's face" },
  answers: {
    label: 'Answers',
    name: 'Answers',
    description: 'Node whose children are the buttons for the answers, the first for the first',
  },
} as const;
type Part = keyof typeof PARTS;
const PART_KEYS = Object.keys(PARTS) as Part[];

const NEXT_KEYS: ReadonlySet<string> = new Set(['Space', 'Enter', 'NumpadEnter']);

/**
 * The window of a conversation (`scene.dialogue`): put it on a node that holds the look — a label for
 * the words, and if wanted a label for the name, a sprite for the face and buttons for the answers.
 * It is shown while somebody speaks. A tap, Space or Enter goes on (a tap while the words are still
 * being typed shows them all: `typewriterSpeed` of the label); 1–9 answer too.
 */
export class DialogueBoxBehavior extends Script {
  private removeView: (() => void) | null = null;
  private text: Label2D | null = null;
  private speaker: Label2D | null = null;
  private portrait: Sprite2D | null = null;
  private buttons: UIControl2D[] = [];
  private run: DialogueRun | null = null;
  private shownLine: string | null = null;
  /** What came this frame is not what the frame's tap was for. */
  private fresh = false;
  private warned = false;

  constructor(id: string, type: string) {
    super(id, type);
    this.config = Object.fromEntries(PART_KEYS.map(part => [part, PARTS[part].name]));
  }

  static getPropertySchema(): PropertySchema {
    return {
      nodeType: 'DialogueBoxBehavior',
      properties: PART_KEYS.map(part => ({
        name: part,
        type: 'string',
        ui: {
          label: PARTS[part].label,
          description: `${PARTS[part].description}: its name (or path) below this node`,
          group: 'Dialogue',
        },
        getValue: component => (component as DialogueBoxBehavior).config[part] ?? '',
        setValue: (component, value) => {
          (component as DialogueBoxBehavior).config[part] = String(value ?? '');
        },
      })),
      groups: { Dialogue: { label: 'Dialogue', expanded: true } },
    };
  }

  onStart(): void {
    const { node, scene } = this;
    if (!node || !scene) return;
    const text = this.part('text');
    const speaker = this.part('speaker');
    const portrait = this.part('portrait');
    this.text = text instanceof Label2D ? text : null;
    this.speaker = speaker instanceof Label2D ? speaker : null;
    this.portrait = portrait instanceof Sprite2D ? portrait : null;
    this.buttons = (this.part('answers')?.children ?? []).filter(
      (child): child is UIControl2D => child instanceof UIControl2D
    );
    if (!this.text) {
      console.warn(
        `[DialogueBox] "${node.name}" has no Label2D "${this.config.text}" to write on.`
      );
    }
    this.buttons.forEach((button, index) => {
      button.connect('click', this, () => this.run?.choose(index));
    });
    this.removeView = scene.dialogue.onChange(run => this.show(run));
  }

  onUpdate(): void {
    const { run, input } = this;
    if (!run || !this.node?.visible) return;
    if (!this.fresh && input) {
      const tapped = input.pointerEvents.some(event => event.type === 'up');
      const keys = input.keyEvents.filter(event => event.type === 'down' && !event.repeat);
      const answer = keys.map(({ key }) => Number(key)).find(digit => digit >= 1 && digit <= 9);
      if (tapped || keys.some(({ code }) => NEXT_KEYS.has(code))) this.next(run);
      else if (answer && !this.text?.isTyping) run.choose(answer - 1);
    }
    this.fresh = false;
    this.showAnswers();
  }

  override onDetach(): void {
    this.removeView?.();
    this.removeView = null;
    this.buttons = [];
    this.run = null;
    super.onDetach();
  }

  private next(run: DialogueRun): void {
    if (this.text?.isTyping) this.text.skipTypewriter();
    else run.advance();
  }

  private part(part: Part): NodeBase | null {
    const query = String(this.config[part] ?? '').trim();
    return query ? (this.node?.findNode(query) ?? null) : null;
  }

  private show(run: DialogueRun | null): void {
    this.run = run;
    this.fresh = true;
    const line = run?.line ?? null;
    if (this.node) this.node.visible = line !== null || (run?.choices.length ?? 0) > 0;
    this.text?.setText(line?.text ?? '');
    // Another line of the same words is typed anew; the same one, in another language, is not.
    if (line && line.line !== this.shownLine) this.text?.restartTypewriter();
    if (this.speaker) {
      this.speaker.visible = Boolean(line?.speakerName);
      this.speaker.setText(line?.speakerName ?? '');
    }
    if (this.portrait) {
      this.portrait.visible = Boolean(line?.portrait);
      if (line?.portrait) this.portrait.setTextureResource(line.portrait);
    }
    this.shownLine = line?.line ?? null;
    this.showAnswers();
  }

  /** The answers come when the question has been read out. */
  private showAnswers(): void {
    const answers = this.run && !this.text?.isTyping ? this.run.choices : [];
    this.buttons.forEach((button, index) => {
      const answer = answers[index];
      button.visible = answer !== undefined;
      if (answer && button.label !== answer.text) button.label = answer.text;
    });
    if (answers.length > this.buttons.length && !this.warned) {
      this.warned = true;
      console.warn(
        `[DialogueBox] "${this.node?.name}" has ${this.buttons.length} buttons for ${answers.length} answers.`
      );
    }
  }
}
