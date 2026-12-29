import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { DialogueApi } from '../core/DialogueApi';
import { LocalizationService } from '../core/localization/LocalizationService';
import type { SceneService } from '../core/SceneService';
import { Group2D } from '../nodes/2D/Group2D';
import { Button2D } from '../nodes/2D/UI/Button2D';
import { Label2D } from '../nodes/2D/UI/Label2D';
import { installCanvas2DStub, type Canvas2DStubHandle } from '../testing/canvas-2d-stub';
import { DialogueBoxBehavior } from './DialogueBoxBehavior';

const TALK = {
  nodes: {
    a: {
      lines: [{ line: 'One', speaker: 'ann' }, { line: 'Two' }],
      choices: [{ line: 'Yes', next: 'b' }, { line: 'No' }],
    },
    b: { lines: [{ line: 'Good' }] },
  },
};

describe('core:DialogueBox', () => {
  let canvas: Canvas2DStubHandle;
  let box: Group2D;
  let text: Label2D;
  let name: Label2D;
  let buttons: Button2D[];
  let dialogue: DialogueApi;
  let behavior: DialogueBoxBehavior;
  let frame: { pointerEvents: unknown[]; keyEvents: unknown[] };

  beforeEach(() => {
    canvas = installCanvas2DStub();
    box = new Group2D({ id: 'box', name: 'Box' });
    text = new Label2D({ id: 'text', name: 'Text', label: '' });
    name = new Label2D({ id: 'name', name: 'Name', label: '' });
    const answers = new Group2D({ id: 'answers', name: 'Answers' });
    buttons = ['1', '2', '3'].map(id => new Button2D({ id, name: id }));
    answers.add(...buttons);
    box.add(text, name, answers);
    const scene = { localization: new LocalizationService(), audio: {} } as unknown as SceneService;
    dialogue = new DialogueApi(scene);
    Object.defineProperty(scene, 'dialogue', { value: dialogue });
    frame = { pointerEvents: [], keyEvents: [] };
    behavior = new DialogueBoxBehavior('b', 'core:DialogueBox');
    behavior.scene = scene;
    behavior.input = frame as never;
    box.addComponent(behavior);
    behavior.onStart();
  });

  afterEach(() => canvas.uninstall());

  const step = (events: Partial<typeof frame> = {}): void => {
    Object.assign(frame, { pointerEvents: [], keyEvents: [] }, events);
    behavior.onUpdate();
  };
  const tap = (): void => step({ pointerEvents: [{ type: 'up' }] });
  const shown = () => buttons.filter(button => button.visible).map(button => button.label);

  it('is there only while somebody speaks', () => {
    expect(box.visible).toBe(false);
    const run = dialogue.start(TALK);
    expect([box.visible, text.label, name.label, name.visible]).toEqual([true, 'One', 'ann', true]);
    run.stop();
    expect(box.visible).toBe(false);
  });

  it('a tap goes on, but not the tap that began it; answers are buttons', () => {
    dialogue.start(TALK);
    tap();
    expect(text.label).toBe('One');
    tap();
    expect([text.label, name.visible]).toEqual(['Two', false]);
    expect(shown()).toEqual(['Yes', 'No']);
    step();
    tap();
    expect(text.label).toBe('Two');
    buttons[0].emit('click');
    expect(text.label).toBe('Good');
    expect(shown()).toEqual([]);
  });

  it('keys go on and answer', () => {
    dialogue.start(TALK);
    step();
    step({ keyEvents: [{ type: 'down', code: 'Space', key: ' ', repeat: false }] });
    step();
    step({ keyEvents: [{ type: 'down', code: 'Digit2', key: '2', repeat: false }] });
    expect(dialogue.active).toBeNull();
  });
});
