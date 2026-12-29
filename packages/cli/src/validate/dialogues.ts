import { readClipName, readConversation } from '@pix3/runtime';

import { diagnostic, type Diagnostic, type DiagnosticCode } from './diagnostics.ts';
import type { ProjectFiles } from './project.ts';
import { lineFinder, type LabelKeyUse } from './resource-files.ts';
import { formatPath, isRecord, type DocPath } from './yaml-doc.ts';

/** Conversations of `scene.dialogue`: `dialogues/<name>.json`. */
const DIALOGUE_FILE = /^dialogues\/.+\.json$/;

/** Where in the file the entries stand that `readConversation` kept: one with no `line` is left out. */
const placesOf = (data: unknown, id: string, list: 'lines' | 'choices'): number[] => {
  const nodes = isRecord(data) && isRecord(data.nodes) ? data.nodes : {};
  const node = nodes[id];
  const items: unknown = isRecord(node) ? node[list] : [];
  if (!Array.isArray(items)) return [];
  return items.flatMap((item: unknown, index) =>
    isRecord(item) && typeof item.line === 'string' && item.line.trim() ? [index] : []
  );
};

/**
 * The project's conversations: read by the runtime's own `readConversation`, so what is said here is
 * what the game would do. `clipNames`: the clips of every scene, for the cutscenes they play.
 */
export const checkDialogues = (
  project: ProjectFiles,
  clipNames: ReadonlySet<string>
): { diagnostics: Diagnostic[]; lineKeys: LabelKeyUse[]; speakers: LabelKeyUse[] } => {
  const diagnostics: Diagnostic[] = [];
  const lineKeys: LabelKeyUse[] = [];
  const speakers: LabelKeyUse[] = [];

  for (const file of project.files.filter(name => DIALOGUE_FILE.test(name))) {
    const text = project.readText(file);
    let data: unknown;
    try {
      data = JSON.parse(text);
    } catch (error) {
      diagnostics.push(
        diagnostic({
          code: 'E_DIALOGUE',
          file,
          message: `${file} is not JSON (${error instanceof Error ? error.message : String(error)}): the conversation does not begin.`,
          fix: '{ "start": "hello", "nodes": { "hello": { "lines": [{ "speaker": "bob", "line": "gate.hello" }] } } }',
        })
      );
      continue;
    }
    const lineOf = lineFinder(text);
    const report = (code: DiagnosticCode, at: DocPath, message: string, fix: string): void => {
      const path = formatPath(at);
      diagnostics.push(diagnostic({ code, file, path, line: lineOf(at), message, fix }));
    };
    const use = (key: string, at: DocPath): LabelKeyUse => ({
      file,
      key,
      path: formatPath(at),
      line: lineOf(at),
    });

    const { conversation, problems } = readConversation(data);
    for (const { kind, path, message } of problems) {
      const at = [...path];
      if (kind === 'unreachable') {
        report(
          'W_DIALOGUE_UNREACHABLE',
          at,
          `The node "${at[1]}" is never come to: ${message}.`,
          'name it in a "next" of a node or of an answer, or delete it'
        );
      } else {
        report(
          'E_DIALOGUE',
          at,
          `${formatPath(at)} ${message}.`,
          kind === 'link' ? 'name a node of "nodes"' : 'see "Add a conversation" of the kit'
        );
      }
    }
    for (const [id, { lines, choices, cutscene }] of Object.entries(conversation.nodes)) {
      const at: DocPath = ['nodes', id];
      const lineAt = placesOf(data, id, 'lines');
      const choiceAt = placesOf(data, id, 'choices');
      lines.forEach(({ line, speaker }, index) => {
        lineKeys.push(use(line, [...at, 'lines', lineAt[index], 'line']));
        if (speaker) speakers.push(use(speaker, [...at, 'lines', lineAt[index], 'speaker']));
      });
      choices.forEach(({ line }, index) =>
        lineKeys.push(use(line, [...at, 'choices', choiceAt[index], 'line']))
      );
      const clip = cutscene ? readClipName(cutscene)?.clip : undefined;
      if (clip !== undefined && !clipNames.has(clip)) {
        report(
          'E_DIALOGUE',
          [...at, 'cutscene'],
          `No core:AnimationPlayer of the project has a clip "${clip}": the conversation goes on without the cutscene.`,
          '"cutscene": "<node with the AnimationPlayer>/<name of its clip>"'
        );
      }
    }
  }
  return { diagnostics, lineKeys, speakers };
};
