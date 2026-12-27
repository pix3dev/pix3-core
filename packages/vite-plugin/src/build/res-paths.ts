import { stripRes } from './project-manifest.ts';

/**
 * What the texts of a project name by `res://`. One rule for the two that have to agree: the build
 * ships these files (`scan.ts`), and `pix3 check` calls the other ones unused
 * (`packages/cli/src/validate/validate.ts`, bundled with this module).
 */

const RESOURCE_PATH_PATTERN = /res:\/\/([^\s"'`\]),;]+)/g;

/** Tests and declarations: the game never runs them, so what they name does not ship. */
export const NOT_A_SOURCE = /\.(?:spec|test)\.[cm]?[jt]sx?$|\.d\.[cm]?ts$|^package-lock\.json$/;

const hasFileExtension = (path: string): boolean => /\.[a-zA-Z0-9]+$/.test(path);

/** What a game loads, whatever it is called: `popups/notice.png` is no licence. */
const GAME_FILE =
  /\.(?:png|jpe?g|webp|gif|avif|svg|bmp|ktx2|basis|mp3|og[ga]|opus|wav|m4a|aac|flac|mp4|webm|mov|glb|gltf|bin|[ot]tf|woff2?|json|csv|xml|ya?ml|atlas|skel|fnt|pix3\w+|prefab)$/i;

/**
 * A note kept beside the art (`sprites/SOURCES.md`, a licence) — AGENTS.md asks for one — or a
 * file with no extension (`.DS_Store`). A directory a script reaches by a path it builds ships its
 * images, not its paperwork.
 */
export const isArtNote = (resPath: string): boolean =>
  !hasFileExtension(resPath) ||
  /\.(md|txt)$/i.test(resPath) ||
  (/(^|\/)(LICEN[CS]E|NOTICE|COPYING)[^/]*$/i.test(resPath) && !GAME_FILE.test(resPath));

export interface ResTree {
  readonly files: ReadonlySet<string>;
  /**
   * Every directory with something to ship, at any depth: the disk, not the look of a name, says
   * that `res://sprites/npc` is one and `res://sprites/cell-` the head of a longer path.
   */
  readonly directories: ReadonlySet<string>;
  /** Every directory with a note in it: one that is not among {@link directories} has no more. */
  readonly noteDirectories: ReadonlySet<string>;
}

/** The project's files under `res://`, without the scheme. */
export const resTree = (paths: Iterable<string>): ResTree => {
  const files = new Set(paths);
  const directories = new Set<string>();
  const noteDirectories = new Set<string>();
  for (const path of files) {
    const above = isArtNote(path) ? noteDirectories : directories;
    let slash = path.lastIndexOf('/');
    while (slash > 0) {
      above.add(path.slice(0, slash));
      slash = path.lastIndexOf('/', slash - 1);
    }
  }
  return { files, directories, noteDirectories };
};

/**
 * Whether a path is one a script can go on building from: a directory that ships, or the start of
 * the names in one (`res://sprites/cell-`, and with `man-red/body.png` there `res://sprites/man-`).
 * `sprites/card` beside `sprites/cards/` or `sprites/card.png` is neither, but a slip.
 */
export const startsPaths = (
  { files, directories, noteDirectories }: ResTree,
  path: string
): boolean => {
  const directory = path.replace(/\/$/, '');
  if (directories.has(directory)) return true;
  if (noteDirectories.has(directory) || !path.includes('/') || hasFileExtension(path)) return false;
  const rests = [...files]
    .filter(file => file.startsWith(path) && !isArtNote(file))
    .map(file => file.slice(path.length));
  if (rests.some(rest => /^\.[^./]+$/.test(rest))) return false; // it only lacks its extension
  const endsInADash = /[-_]$/.test(path);
  return rests.some(
    rest => !rest.startsWith('.') && (endsInADash || /^\d/.test(rest) || !rest.includes('/'))
  );
};

export interface ResMention {
  /** Without the scheme, up to a quote, a space, `,` or `;`. */
  readonly path: string;
  /** Up to its `${`. */
  readonly literal: string;
  /** Where the mention starts and ends in the text, scheme included. */
  readonly start: number;
  readonly end: number;
  /** The path ends here; else the script goes on building it, by `${…}` or by `+`. */
  readonly whole: boolean;
}

export function* resMentions(text: string): Generator<ResMention> {
  for (const match of text.matchAll(RESOURCE_PATH_PATTERN)) {
    // `{texture: res://a.png}`: the brace closes the YAML map, not the path.
    const written = match[0].includes('{') ? match[0] : match[0].replace(/(?<!\})\}+$/, '');
    const path = stripRes(written);
    const literal = path.split('${')[0];
    const end = match.index + written.length;
    const isAddedTo = /^['"`]\s*\+/.test(text.slice(end, end + 80));
    yield { path, literal, start: match.index, end, whole: literal === path && !isAddedTo };
  }
}

/** `res://sprites/a.png`: one file, there or not. */
export const namesFile = ({ path, whole }: ResMention): boolean => whole && hasFileExtension(path);

/** Stands for any path in an input's hint: `res://…`, `res://sprites/<name>`, `res://sprites/*`. */
const HINT_PATH = /[<>{}*…]|\.\./;

/** `path.startsWith('res://…`, `dir === 'res://…`, `case 'res://…`: tested for or cut off. */
const TESTED_BEFORE =
  /(?:\.(?:startsWith|endsWith|includes|indexOf|lastIndexOf|replace|replaceAll|split)(?:\?\.)?\(\s*|[=!]==?\s*|\bcase\s+).$/;
/** `'res://…'.length`, `'res://…' === dir`. */
const TESTED_AFTER = /^.(?:\.length\b|\s*[=!]==?)/;

/**
 * Whether a mention is a value and not a word in a sentence: a whole string (up to its `${`) or a
 * whole YAML value, outside a comment and not a prefix that a script tests for or cuts off. Only
 * this tells the start of a path the script goes on building (`'res://sprites/cell-' + kind`) from
 * prose.
 */
const isPathValue = (text: string, { path, literal, start, end }: ResMention): boolean => {
  // Bounded: a minified file is one line. Where that starts out of sight nothing tells a comment:
  // the quotes in view may pair the wrong way round.
  const from = Math.max(0, start - 400);
  const before = text.slice(from, start);
  const after = text.slice(end, end + 80);
  const lineStart = before.lastIndexOf('\n') + 1;
  // Without the whole strings before it: `'Score # 1'` opens no comment. (An escape is taken one
  // way only: a second one makes the search exponential in a string that is still open.)
  const line = before.slice(lineStart).replace(/(['"`])(?:\\.|(?!\1)[^\\])*\1/g, '');
  const inComment =
    (lineStart > 0 || from === 0) && /(?:^|\s)(?:\/\/|#\s)|^\s*\/?\*(?!.*\*\/)/.test(line);
  if (inComment || TESTED_BEFORE.test(before) || TESTED_AFTER.test(after)) return false;
  const quote = /(?<!\\)['"`]$/.exec(before)?.[0];
  if (quote) return after.startsWith(quote) || literal !== path;
  return /(?:[:-]\s|[[,])\s*$/.test(line) && /^[^\S\n]*(?:[\n#,\]}]|$)/.test(after);
};

/** `String(n).padStart(2, '0')`: what stands in a call's brackets. */
const CALL_ARGUMENTS = /\((?:[^()]|\([^()]*\))*\)/g;

/** The extension of a text that the script itself writes: `level-${n}.txt`, `'level-' + n + '.txt'`. */
const writtenTextExtension = (text: string, { start, end }: ResMention): string | undefined => {
  const written = text.slice(start, end + 80).replace(CALL_ARGUMENTS, '');
  return /^[^;,]*?(\.(?:txt|md))['"`]/i.exec(written)?.[1];
};

/** What follows `'res://sprites/npc` in `'res://sprites/npc' + '/' + name`. */
const GOES_INSIDE = /^['"`]\s*\+\s*['"`]\//;

export interface NamedResources {
  /** Files, and directories to be taken whole. A file may be missing on the disk. */
  readonly paths: readonly string[];
  /** Starts of paths that a script goes on building, with nothing there. */
  readonly nowhere: readonly string[];
}

/** What one text names: files, and for a path the script goes on building the directory it starts in. */
export const namedResources = (text: string, tree: ResTree): NamedResources => {
  const paths: string[] = [];
  const nowhere: string[] = [];
  for (const mention of resMentions(text)) {
    const { path, whole } = mention;
    const isFile = tree.files.has(path);
    const onDisk = isFile || tree.directories.has(path);
    if (onDisk || namesFile(mention)) {
      paths.push(path);
      // To the full name of a file a script adds a query or words, no other name.
      if (whole || (isFile && hasFileExtension(path))) continue;
    }
    const isValue = isPathValue(text, mention);
    const isBuilt = mention.literal !== path;
    if (!(isValue || isBuilt) || HINT_PATH.test(mention.literal)) continue;
    // `'res://sprites/npc' + '/' + name` is `'res://sprites/npc/' + name`.
    const goesInside = !isBuilt && GOES_INSIDE.test(text.slice(mention.end, mention.end + 80));
    const literal = goesInside ? path.replace(/\/?$/, '/') : mention.literal;
    // A directory of notes alone is no start of a name in the one above it.
    const holdsNotes = whole && tree.noteDirectories.has(literal);
    // Never the root, which is the whole project.
    const directory = holdsNotes
      ? literal
      : literal.slice(0, Math.max(0, literal.lastIndexOf('/')));
    const extension = directory && writtenTextExtension(text, mention);
    // Levels kept as text: a directory leaves them out as notes, the script's own path does not.
    const texts = extension
      ? [...tree.files].filter(file => file.startsWith(literal) && file.endsWith(extension))
      : [];
    paths.push(...texts);
    if (tree.directories.has(directory)) paths.push(directory);
    else if (isValue && literal && !onDisk && !texts.length && !/^path(?:\/|$)/.test(literal)) {
      nowhere.push(literal);
    }
  }
  return { paths, nowhere };
};
