/**
 * A conversation: the file `dialogues/<name>.json`, as the runtime plays it and `pix3 validate`
 * checks it. What the world is like stays with the game: a file only names its conditions (`if`)
 * and its events (`event`).
 */

export interface ConversationLine {
  /** Locale key of the text (or the text itself, in a project without locales). */
  readonly line: string;
  readonly speaker: string;
  /** Name of a condition: the line is said only when the game answers yes. */
  readonly if?: string;
}

export interface ConversationChoice {
  /** Locale key of the answer. */
  readonly line: string;
  /** The node it leads to; without one it ends the conversation. */
  readonly next?: string;
  readonly if?: string;
  /** What the game is told when it is chosen. */
  readonly event?: string;
}

/** What happens here, in this order: the event, the cutscene, the lines, the answers. */
export interface ConversationNode {
  readonly event?: string;
  /** `<node>/<clip>`: played as a cutscene before the lines. */
  readonly cutscene?: string;
  readonly lines: readonly ConversationLine[];
  readonly choices: readonly ConversationChoice[];
  /** Where it goes on when there is nothing to answer; without one the conversation is over. */
  readonly next?: string;
}

export interface Conversation {
  readonly start: string;
  readonly nodes: Readonly<Record<string, ConversationNode>>;
}

export interface ConversationProblem {
  readonly kind: 'shape' | 'link' | 'unreachable';
  /** Keys down to the place in the file. */
  readonly path: readonly (string | number)[];
  readonly message: string;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const textOf = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

/** A `cutscene` in its two parts. */
export interface ClipName {
  readonly node: string;
  readonly clip: string;
}

/** `<node>/<clip>`; null when it is not that. */
export function readClipName(name: string): ClipName | null {
  const at = name.lastIndexOf('/');
  return at > 0 && at < name.length - 1
    ? { node: name.slice(0, at), clip: name.slice(at + 1) }
    : null;
}

/** Read the file's data; what cannot be read is left out and said in `problems`. */
export function readConversation(data: unknown): {
  conversation: Conversation;
  problems: ConversationProblem[];
} {
  const problems: ConversationProblem[] = [];
  const wrong = (path: ConversationProblem['path'], message: string): void => {
    problems.push({ kind: 'shape', path, message });
  };
  const list = (value: unknown, path: ConversationProblem['path']): Record<string, unknown>[] => {
    if (value === undefined) return [];
    if (Array.isArray(value)) return value.map(item => (isRecord(item) ? item : {}));
    wrong(path, 'must be a list');
    return [];
  };
  /** The optional names of an object, those that are there. */
  const names = <K extends string>(
    from: Record<string, unknown>,
    keys: readonly K[],
    path: ConversationProblem['path']
  ): { [P in K]?: string } => {
    const read: { [P in K]?: string } = {};
    for (const key of keys) {
      const text = textOf(from[key]);
      if (text) read[key] = text;
      else if (from[key] !== undefined) wrong([...path, key], 'must be a name');
    }
    return read;
  };

  /** Where the file leads, at the places it has them. */
  const links: { readonly to: string; readonly path: ConversationProblem['path'] }[] = [];
  const link = (to: string | undefined, path: ConversationProblem['path']): void => {
    if (to !== undefined) links.push({ to, path });
  };

  const root = isRecord(data) ? data : {};
  const nodes: Record<string, ConversationNode> = {};
  if (!isRecord(root.nodes)) wrong(['nodes'], 'must be an object of nodes by name');
  for (const [id, value] of Object.entries(isRecord(root.nodes) ? root.nodes : {})) {
    const at = ['nodes', id];
    if (!isRecord(value)) {
      wrong(at, 'must be a node: { "lines": […], "next": "…" }');
      continue;
    }
    const lines = list(value.lines, [...at, 'lines']).flatMap((item, index) => {
      const path = [...at, 'lines', index];
      const line = textOf(item.line);
      if (!line) wrong(path, 'has no "line" (a locale key)');
      return line ? [{ line, speaker: textOf(item.speaker), ...names(item, ['if'], path) }] : [];
    });
    const choices = list(value.choices, [...at, 'choices']).flatMap((item, index) => {
      const path = [...at, 'choices', index];
      const line = textOf(item.line);
      if (!line) wrong(path, 'has no "line" (a locale key)');
      const choice = { line, ...names(item, ['next', 'if', 'event'], path) };
      link(choice.next, [...path, 'next']);
      return line ? [choice] : [];
    });
    const node = { ...names(value, ['event', 'cutscene', 'next'], at), lines, choices };
    if (node.cutscene && !readClipName(node.cutscene)) {
      wrong([...at, 'cutscene'], 'must be "<node>/<clip>"');
    }
    link(node.next, [...at, 'next']);
    nodes[id] = node;
  }
  const named = names(root, ['start'], []).start;
  link(named, ['start']);
  const conversation = { start: named ?? Object.keys(nodes)[0] ?? '', nodes };
  for (const { to, path } of links) {
    if (Object.hasOwn(nodes, to)) continue;
    problems.push({ kind: 'link', path, message: `leads to "${to}", and there is no such node` });
  }
  problems.push(...unreachable(conversation));
  return { conversation, problems };
}

const unreachable = ({ start, nodes }: Conversation): ConversationProblem[] => {
  const problems: ConversationProblem[] = [];
  const has = (id: string): boolean => Object.hasOwn(nodes, id);
  const reached = new Set<string>();
  const queue = [start];
  for (let id = queue.pop(); id !== undefined; id = queue.pop()) {
    if (reached.has(id) || !has(id)) continue;
    reached.add(id);
    const { next, choices } = nodes[id];
    for (const to of [next, ...choices.map(choice => choice.next)]) if (to) queue.push(to);
  }
  for (const id of Object.keys(nodes)) {
    if (!reached.has(id) && has(start)) {
      problems.push({
        kind: 'unreachable',
        path: ['nodes', id],
        message: `nothing leads to it from "${start}"`,
      });
    }
  }
  return problems;
};
