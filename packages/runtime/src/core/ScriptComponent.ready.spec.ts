import { beforeEach, describe, expect, it } from 'vitest';
import { NodeBase } from '../nodes/NodeBase';
import { createHeadlessGame } from '../testing/headless-game';
import { Script } from './ScriptComponent';

const log: string[] = [];

class Rules extends Script {
  onStart(): void {
    log.push('rules:start');
  }
  onReady(): void {
    log.push('rules:ready');
  }
}

class Board extends Script {
  onStart(): void {
    log.push('board:start');
  }
  onReady(): void {
    log.push('board:ready');
  }
}

/** `onReady` and nothing before it. */
class Wiring extends Script {
  onReady(): void {
    log.push(`${this.id}:ready`);
  }
}

const scene = `version: 1.0.0
root:
  - id: game-root
    type: Group2D
    name: Game Root
    components:
      - type: user:Rules
    children:
      - id: board
        type: Group2D
        name: Board
        components:
          - type: user:Board
`;

describe('Script.onReady', () => {
  it('runs after every component of the frame has started — a root sees its children started', async () => {
    log.length = 0;
    const game = await createHeadlessGame({
      files: { 'scenes/main.pix3scene': scene },
      scripts: { Rules, Board },
    });
    await game.start('scenes/main.pix3scene');
    await game.step(3);
    expect(log).toEqual(['rules:start', 'board:start', 'rules:ready', 'board:ready']);
    expect(game.errors).toEqual([]);
    game.dispose();
  });

  it('runs once on a script that has no onStart — authored, enabled later, added later', async () => {
    log.length = 0;
    const game = await createHeadlessGame({
      files: {
        'scenes/main.pix3scene': `version: 1.0.0
root:
  - id: game-root
    type: Group2D
    name: Game Root
    components:
      - { id: authored, type: user:Wiring }
      - { id: asleep, type: user:Wiring, enabled: false }
    children:
      - id: board
        type: Group2D
        name: Board
        components:
          - type: user:Board
`,
      },
      scripts: { Wiring, Board },
    });
    await game.start('scenes/main.pix3scene');
    await game.step(2);
    expect(log).toEqual(['board:start', 'authored:ready', 'board:ready']);

    const root = game.getNode('game-root')!;
    root.components.find(c => c.id === 'asleep')!.enabled = true;
    root.addComponent(new Wiring('added', 'user:Wiring'));
    await game.step(3);
    // The one added to a running node starts with the call, the woken one on its next tick.
    expect(log.slice(3)).toEqual(['added:ready', 'asleep:ready']);
    expect(game.errors).toEqual([]);
    game.dispose();
  });
});

/** Says where each hook found it; `onArrival` runs once, inside the next `onStart`. */
class Visitor extends Script {
  onArrival: (() => void) | null = null;
  onStart(): void {
    log.push(`start on ${this.node?.name}`);
    const act = this.onArrival;
    this.onArrival = null;
    act?.();
  }
  onUpdate(): void {
    log.push(`update on ${this.node?.name}`);
  }
  onReady(): void {
    log.push(`ready on ${this.node?.name}`);
  }
}

describe('a component put on a node again', () => {
  const frame = (node: NodeBase): void => {
    node.tick(1 / 60);
    NodeBase.flushReadyQueue();
  };
  const lifeOn = (name: string): string[] => [
    `start on ${name}`,
    `update on ${name}`,
    `ready on ${name}`,
  ];
  let first: NodeBase;
  let second: NodeBase;
  let visitor: Visitor;

  beforeEach(() => {
    log.length = 0;
    first = new NodeBase({ id: 'first', name: 'first' });
    second = new NodeBase({ id: 'second', name: 'second' });
    visitor = new Visitor('visitor', 'user:Visitor');
  });

  it('starts again after it took itself off in its own onStart', () => {
    visitor.onArrival = () => first.removeComponent(visitor);
    first.addComponent(visitor);
    frame(first);
    // Off the node: neither an update without one nor a ready.
    expect(log).toEqual(['start on first']);

    first.addComponent(visitor);
    frame(first);
    expect(log.slice(1)).toEqual(lifeOn('first'));
  });

  it('starts on the node it moved itself to in its own onStart', () => {
    visitor.onArrival = () => {
      first.removeComponent(visitor);
      second.addComponent(visitor);
    };
    first.addComponent(visitor);
    frame(first);
    frame(second);
    expect(log).toEqual(['start on first', ...lifeOn('second')]);
  });

  it('starts on another node after its own was disposed', () => {
    first.addComponent(visitor);
    frame(first);
    first.dispose();
    second.addComponent(visitor);
    frame(second);
    expect(log).toEqual([...lifeOn('first'), ...lifeOn('second')]);
  });

  it('moved in the frame it started in, it is ready once and after its new start', () => {
    first.addComponent(visitor);
    first.tick(1 / 60);
    first.removeComponent(visitor);
    second.addComponent(visitor);
    NodeBase.flushReadyQueue();
    expect(log).toEqual(['start on first', 'update on first']);

    frame(second);
    expect(log.slice(2)).toEqual(lifeOn('second'));
  });
});
