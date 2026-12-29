import { COMMAND_USAGE } from '../usage.ts';
import type { BundledValidateReport } from './entry.ts';

/**
 * What `pix3 validate` reports: one {@link Diagnostic} per problem, each with a stable `code`.
 *
 * The codes are the contract with agents (the kit teaches them, `--json` carries them), so they are
 * listed here once, with the level that produces them. An error fails the run (exit code 1); a
 * warning never does.
 */

export type Severity = 'error' | 'warning';

export interface Diagnostic {
  readonly severity: Severity;
  readonly code: DiagnosticCode;
  /** Project-relative, forward slashes (`scenes/main.pix3scene`). */
  readonly file: string;
  readonly nodeId?: string;
  /** Where in the document: `root[0].children[1].properties.material.color`. */
  readonly path?: string;
  /** 1-based line of `path` in `file`, when it could be located. */
  readonly line?: number;
  readonly message: string;
  /** What to do about it, when there is one obvious answer. */
  readonly fix?: string;
}

/** Every code, with its severity and the level that emits it. */
export const DIAGNOSTIC_CODES = {
  // Level 1 — no user code, no DOM.
  E_YAML: { severity: 'error', level: 1, summary: 'the file is not valid YAML' },
  E_SHAPE: {
    severity: 'error',
    level: 1,
    summary: 'document structure is wrong (root, node, component or override shape)',
  },
  E_UNKNOWN_NODE_TYPE: { severity: 'error', level: 1, summary: 'unknown `type:`' },
  W_EMPTY_CHILDREN: {
    severity: 'warning',
    level: 1,
    summary: '`children:` has no value — an indentation slip that made the children siblings',
  },
  W_EXPANDED_ARRAY: {
    severity: 'warning',
    level: 1,
    summary: 'vectors / arrays of numbers written one item per line instead of `[x, y, z]`',
  },
  W_TYPE_CASE: {
    severity: 'warning',
    level: 1,
    summary: '`type:` loads, but is not the canonical spelling',
  },
  E_UNKNOWN_PROPERTY: {
    severity: 'error',
    level: 1,
    summary: 'a key under `properties:` the loader never reads for this type',
  },
  W_WRITE_ONLY_PROPERTY: {
    severity: 'warning',
    level: 1,
    summary: 'the editor saves this property but the loader does not read it back',
  },
  W_LEGACY_KEY: {
    severity: 'warning',
    level: 1,
    summary: 'a read-compat spelling; the editor rewrites it on save',
  },
  E_PROPERTY_TYPE: { severity: 'error', level: 1, summary: 'value has the wrong type' },
  E_PROPERTY_RANGE: {
    severity: 'error',
    level: 1,
    summary: "value rejected by the property's validation rule (e.g. fov > 0)",
  },
  W_PROPERTY_RANGE: {
    severity: 'warning',
    level: 1,
    summary: "number outside the inspector's min..max (a UI range, not a load error)",
  },
  E_PROPERTY_ENUM: { severity: 'error', level: 1, summary: 'value is not one of the options' },
  E_UNKNOWN_COMPONENT: { severity: 'error', level: 1, summary: 'unknown component type' },
  E_UNKNOWN_CONFIG_KEY: {
    severity: 'error',
    level: 1,
    summary: 'component config key the component does not declare (`user:` ones at level 2)',
  },
  E_USER_SCRIPT_NOT_FOUND: {
    severity: 'error',
    level: 1,
    summary: 'no script under scripts/ exports a Script class with this name',
  },
  E_MISSING_RESOURCE: { severity: 'error', level: 1, summary: 'referenced file does not exist' },
  E_MISSING_PREFAB: { severity: 'error', level: 1, summary: '`instance:` target does not exist' },
  E_PREFAB_CYCLE: { severity: 'error', level: 1, summary: 'prefab instances form a cycle' },
  E_PREFAB_ROOT: {
    severity: 'error',
    level: 1,
    summary: 'an instanced prefab must have exactly one root node',
  },
  E_UNKNOWN_OVERRIDE_TARGET: {
    severity: 'error',
    level: 1,
    summary: '`overrides.byLocalId` names a node the prefab does not have',
  },
  E_DUPLICATE_ID: { severity: 'error', level: 1, summary: 'two nodes share an id' },
  E_GEOMETRY_PARAMS: {
    severity: 'error',
    level: 1,
    summary:
      "a GeometryMesh's shape / modifiers / vertexColors cannot build what they say (the mesh falls back to a box or ignores the step)",
  },
  E_EMOJI_AS_ART: {
    severity: 'error',
    level: 1,
    summary: 'text that is nothing but emoji — a picture standing in for a sprite',
  },
  E_SVG_INVALID: {
    severity: 'error',
    level: 1,
    summary: 'a referenced .svg has no <svg> root or no SVG xmlns — the browser will not decode it',
  },
  E_SVG_NO_SIZE: {
    severity: 'error',
    level: 1,
    summary: 'a referenced .svg has no usable width/height (and no viewBox to derive one)',
  },
  W_SVG_VIEWBOX_ONLY: {
    severity: 'warning',
    level: 1,
    summary: 'a referenced .svg has a viewBox but no width/height — renders at 300x150',
  },
  W_SVG_EXTERNAL_REF: {
    severity: 'warning',
    level: 1,
    summary:
      'a referenced .svg points outside itself (href, url(), @import) — never loads as an image',
  },
  E_ANIM_JSON: {
    severity: 'error',
    level: 1,
    summary: 'a .pix3anim is not a JSON object the loader can read (or its clips are not a list)',
  },
  E_MISSING_FRAME: {
    severity: 'error',
    level: 1,
    summary:
      'an image a .pix3anim names (a frame texturePath, the spritesheet) does not exist; its .svg frames get the E_SVG_* checks too',
  },
  W_SPRITE_NO_ALPHA: {
    severity: 'warning',
    level: 1,
    summary:
      'a PNG a scene or a .pix3anim uses has no transparency: a picture on a flat backdrop, drawn as a box',
  },
  W_FRAME_CLIPPED: {
    severity: 'warning',
    level: 1,
    summary:
      "a .pix3anim frame's art runs into an edge most frames of its clip keep clear — a pose cut off by the slice",
  },
  W_FRAME_BLEED: {
    severity: 'warning',
    level: 1,
    summary: "a .pix3anim frame holds a piece of a neighbour's picture, cut by its edge",
  },
  E_LOCALE_MISSING: {
    severity: 'error',
    level: 1,
    summary: 'the default or fallback locale has no locales/<id>.json — labelKeys show the key',
  },
  W_LOCALE_MISSING: {
    severity: 'warning',
    level: 1,
    summary: 'another declared locale has no locales/<id>.json — its texts fall back',
  },
  E_LOCALE_JSON: {
    severity: 'error',
    level: 1,
    summary:
      'the default or fallback locale table is not a JSON object with strings/sprites maps — it loads empty',
  },
  W_LOCALE_JSON: {
    severity: 'warning',
    level: 1,
    summary: 'another locale table is not a JSON object with strings/sprites maps — it loads empty',
  },
  E_LOCALE_VALUE: {
    severity: 'error',
    level: 1,
    summary: 'a non-string value in the default or fallback locale table (the runtime drops it)',
  },
  W_LOCALE_VALUE: {
    severity: 'warning',
    level: 1,
    summary:
      'a non-string value in another locale table (the runtime drops it; the text falls back)',
  },
  W_LOCALE_KEY_MISSING: {
    severity: 'warning',
    level: 1,
    summary:
      "a key the default locale has text for and another locale has not (a plural: a form that locale's plural rules use) — that locale shows the fallback text",
  },
  W_LOCALE_PLURAL_OTHER: {
    severity: 'warning',
    level: 1,
    summary:
      'a plural (<key>.one, .few, …) with neither <key>.other nor <key> — a count no form covers shows another locale or the key',
  },
  W_LOCALE_UNTRANSLATED: {
    severity: 'warning',
    level: 1,
    summary:
      "another locale's text equals the default's word for word (two words or more), or is in the default's script and not its own; $meta.sameAsDefault lists the keys meant to stay",
  },
  E_LOCALE_KEY: {
    severity: 'error',
    level: 1,
    summary:
      'a labelKey, or a line of a clip or of voices, the default (and fallback) locale has no text for — the key shows on screen',
  },
  E_MISSING_VOICE: {
    severity: 'error',
    level: 1,
    summary: "a recording a locale table's voices names does not exist — the line is silent",
  },
  W_VOICE_SECONDS: {
    severity: 'warning',
    level: 1,
    summary:
      "a WAV of a locale table's voices is longer or shorter than its seconds — what follows the line comes too early or too late",
  },
  E_CLIP_ANCHOR: {
    severity: 'error',
    level: 1,
    summary:
      'a key of a clip (or its end) is anchored to a line the clip does not have, or to one that waits for it',
  },
  E_CLIP_SHOT: {
    severity: 'error',
    level: 1,
    summary:
      'the camera of a shot is not a VirtualCamera3D below the player, or nothing in the project has core:CameraBrain',
  },
  W_CLIP_CUTS_LINE: {
    severity: 'warning',
    level: 1,
    summary: 'a clip is over, in some locale, before a line of it has been said',
  },
  E_DIALOGUE: {
    severity: 'error',
    level: 1,
    summary:
      'a conversation (dialogues/*.json) does not read, leads to a node that is not there, or plays a clip nobody has',
  },
  W_DIALOGUE_UNREACHABLE: {
    severity: 'warning',
    level: 1,
    summary: 'nothing leads to a node of a conversation',
  },
  W_SPEAKER_NAME: {
    severity: 'warning',
    level: 1,
    summary: 'who says a line has no name (cast.<speaker>) in the locale table — the id is shown',
  },
  E_LOCALE_SCRIPT_KEY: {
    severity: 'error',
    level: 1,
    summary:
      'a literal key a script passes to tr()/setTextKey()/trPlural() that the default (and fallback) locale has no text for — the key shows on screen',
  },
  E_LOCALE_SPRITE_KEY: {
    severity: 'error',
    level: 1,
    summary:
      'a Sprite2D textureKey no default (or fallback) sprites entry has, on a sprite with no texture of its own — it draws nothing',
  },
  W_LOCALE_SPRITE_KEY: {
    severity: 'warning',
    level: 1,
    summary:
      "a textureKey / stateTextureKeys / trSprite() key no default (or fallback) sprites entry has — the node's own texture shows in every locale, trSprite gives null",
  },
  E_MISSING_LOCALE_SPRITE: {
    severity: 'error',
    level: 1,
    summary:
      "an image a locale table's sprites names does not exist (its .svg ones get the E_SVG_* checks too)",
  },
  E_AUTOLOAD: {
    severity: 'error',
    level: 1,
    summary:
      'a pix3project.yaml autoload that never runs: no singleton/scriptPath, a repeated singleton, or a script that is missing, outside scripts/, or exports no Script class named like the file',
  },
  W_MANIFEST_EXPORT: {
    severity: 'warning',
    level: 1,
    summary:
      'pix3project.yaml has the 1.x export: block (prune / include / exclude globs), which no 2.x build reads',
  },
  W_STORAGE_NAMESPACE: {
    severity: 'warning',
    level: 1,
    summary:
      'pix3project.yaml has no valid storage.namespace while a script uses scene.storage — the save is keyed by the project name, which another game on the same origin can share',
  },
  W_LEGACY_VERSION: {
    severity: 'warning',
    level: 1,
    summary: 'scene `version:` is missing or not the current format version',
  },
  W_SCRIPT_MISSING_RESOURCE: {
    severity: 'warning',
    level: 1,
    summary:
      'a res:// path written in a script names no file (the build cannot ship it: white quads, silence)',
  },
  W_UNUSED_ASSET: {
    severity: 'warning',
    level: 1,
    summary: 'a file under sprites/ or audio/ nothing references (whole-project runs only)',
  },
  // Level 2 — the real SceneLoader, user scripts compiled and imported.
  E_LOAD: { severity: 'error', level: 2, summary: 'the loader rejected the scene or warned' },
  E_PENDING_COMPONENT: {
    severity: 'error',
    level: 2,
    summary: 'a component stayed unregistered after the scripts compiled',
  },
  E_SCRIPT_COMPILE: { severity: 'error', level: 2, summary: 'the project scripts do not compile' },
  W_SCRIPT_IMPORT: {
    severity: 'warning',
    level: 2,
    summary: 'compiled scripts threw on import in Node; user: properties not checked',
  },
  W_HYDRATE_SKIPPED: {
    severity: 'warning',
    level: 2,
    summary: 'scenes not loaded as the game loads them',
  },
  W_RENDERABILITY: {
    severity: 'warning',
    level: 2,
    summary: 'the scene may not show anything (W_RENDERABILITY_<ISSUE>)',
  },
} as const satisfies Record<string, { severity: Severity; level: 1 | 2; summary: string }>;

type StaticCode = keyof typeof DIAGNOSTIC_CODES;

/** `W_RENDERABILITY_LIT_MATERIAL_NO_LIGHT`, … — one per `RenderabilityIssueCode`. */
export type RenderabilityCode = `W_RENDERABILITY_${string}`;

export type DiagnosticCode = Exclude<StaticCode, 'W_RENDERABILITY'> | RenderabilityCode;

/** `pix3 validate --help`: the usage, then every code with its level and summary. */
export const validateHelp = (): string =>
  `${COMMAND_USAGE.validate}\nCodes:\n${Object.entries(DIAGNOSTIC_CODES)
    .map(([code, info]) => `  ${code.padEnd(26)} L${info.level}  ${info.summary}`)
    .join('\n')}\n`;

export const severityOf = (code: DiagnosticCode): Severity =>
  code.startsWith('W_') ? 'warning' : 'error';

export interface DiagnosticInput {
  readonly code: DiagnosticCode;
  readonly file: string;
  readonly nodeId?: string;
  readonly path?: string;
  readonly line?: number;
  readonly message: string;
  readonly fix?: string;
}

export const diagnostic = (input: DiagnosticInput): Diagnostic => {
  const out: { -readonly [K in keyof Diagnostic]: Diagnostic[K] } = {
    severity: severityOf(input.code),
    code: input.code,
    file: input.file,
    message: input.message,
  };
  if (input.nodeId !== undefined) out.nodeId = input.nodeId;
  if (input.path !== undefined) out.path = input.path;
  if (input.line !== undefined) out.line = input.line;
  if (input.fix !== undefined) out.fix = input.fix;
  return out;
};

/** Stable output order: file, then line, then path, then code. */
export const compareDiagnostics = (a: Diagnostic, b: Diagnostic): number =>
  a.file.localeCompare(b.file) ||
  (a.line ?? Number.MAX_SAFE_INTEGER) - (b.line ?? Number.MAX_SAFE_INTEGER) ||
  (a.path ?? '').localeCompare(b.path ?? '') ||
  a.code.localeCompare(b.code);

/** One diagnostic as `pix3 validate` and `pix3 check` print it (path and fix indented below). */
export const formatDiagnostic = (
  d: Omit<Diagnostic, 'code'> & { readonly code: string }
): string => {
  const where = `${d.file}${d.line !== undefined ? `:${d.line}` : ''}`;
  const node = d.nodeId !== undefined ? ` [${d.nodeId}]` : '';
  let text = `${where}  ${d.severity}  ${d.code}${node}  ${d.message}\n`;
  if (d.path) text += `    at ${d.path}\n`;
  if (d.fix) text += `    fix: ${d.fix}\n`;
  return text;
};

/**
 * The level-2 part of the human summary line, in plain words: level 2 loads each scene the way
 * the game does ("hydrates" it), with the project's compiled scripts. `--json` keeps `level2`.
 */
export const describeLevel2 = (level2: BundledValidateReport['level2']): string =>
  level2.state === 'ran'
    ? `${level2.filesHydrated} scene file(s) loaded as the game loads them${
        level2.filesSkippedForScripts
          ? `, ${level2.filesSkippedForScripts} NOT loaded (scripts do not compile — user: components unchecked)`
          : ''
      }`
    : level2.state === 'disabled'
      ? 'scenes not loaded (--no-hydrate)'
      : `scenes not loaded: ${level2.reason}`;
