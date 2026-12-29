import { statSync } from 'node:fs';
import { parse as parseYaml } from 'yaml';

import { resolveLocalization } from '../validate/localization-plan.ts';
import { isSceneFile, ProjectFiles } from '../validate/project.ts';
import { isRecord } from '../validate/yaml-doc.ts';

/**
 * What is said aloud in a project: the lines of the clips' dialogue tracks and of the conversations.
 * Read straight from the files, without the runtime: the lab's server is bundled from this. A file
 * that does not read is `pix3 validate`'s to report.
 */

export interface SpokenLine {
  /** Locale key. */
  readonly key: string;
  readonly speaker: string;
  /** Files it is said in. */
  readonly files: string[];
}

export interface Script {
  readonly lines: readonly SpokenLine[];
  /** Null: the project has no locale tables, so there is nowhere to put a recording. */
  readonly locales: { readonly all: readonly string[]; readonly default: string } | null;
}

type Said = readonly { readonly key: string; readonly speaker: string }[];

const textOf = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');
const listOf = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

const saidIn = (items: unknown): Said =>
  listOf(items).flatMap(item => {
    const key = isRecord(item) ? textOf(item.line) : '';
    return key ? [{ key, speaker: textOf((item as Record<string, unknown>).speaker) }] : [];
  });

/** Every dialogue track below, wherever the scene keeps its players (a prefab's overrides too). */
const saidByTracks = (value: unknown): Said => {
  if (Array.isArray(value)) return value.flatMap(saidByTracks);
  if (!isRecord(value)) return [];
  if (value.kind === 'dialogue') return saidIn(value.keys);
  return Object.values(value).flatMap(saidByTracks);
};

const saidByNodes = (data: unknown): Said =>
  isRecord(data) && isRecord(data.nodes)
    ? Object.values(data.nodes).flatMap(node => (isRecord(node) ? saidIn(node.lines) : []))
    : [];

/** What each file says, while it stays the same: the lab asks again and again. */
const known = new Map<string, { readonly stamp: string; readonly said: Said }>();

const saidInFile = (project: ProjectFiles, file: string): Said => {
  const path = project.absolute(file);
  const stat = statSync(path);
  const stamp = `${stat.mtimeMs}-${stat.size}`;
  const before = known.get(path);
  if (before?.stamp === stamp) return before.said;
  let said: Said = [];
  try {
    const text = project.readText(file);
    if (!isSceneFile(file)) said = saidByNodes(JSON.parse(text));
    else if (text.includes('dialogue')) said = saidByTracks(parseYaml(text));
  } catch {
    // Being written, or broken.
  }
  known.set(path, { stamp, said });
  return said;
};

export const readScript = (root: string): Script => {
  const project = new ProjectFiles(root);
  const plan = resolveLocalization(project);
  const lines = new Map<string, SpokenLine>();
  for (const file of project.files) {
    if (!isSceneFile(file) && !/^dialogues\/.+\.json$/.test(file)) continue;
    for (const { key, speaker } of saidInFile(project, file)) {
      const line = lines.get(key);
      if (!line) lines.set(key, { key, speaker, files: [file] });
      else if (!line.files.includes(file)) line.files.push(file);
    }
  }
  return {
    lines: [...lines.values()],
    locales: plan && { all: plan.locales, default: plan.defaultLocale },
  };
};
