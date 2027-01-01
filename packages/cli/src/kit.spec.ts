// @vitest-environment node
import { createHash } from 'node:crypto';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as runtime from '@pix3/runtime';
import {
  getSceneNodeDiskFormat,
  KNOWN_SCENE_NODE_TYPES,
  resolveSceneDiskKey,
  resolveSceneNodeType,
  type SceneDiskKeyRule,
} from '@pix3/runtime';
import {
  DiskResourceManager,
  installCanvasOnlyDocument,
  NodeAssetLoader,
} from '@pix3/runtime/node';
import ts from 'typescript';
import { parse, stringify } from 'yaml';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { compileCharacter } from './character/compiler.ts';
import { CHECK_CODES, checkProject } from './check/check.ts';
import { extractCoreComponents, type RuntimeLike } from './kit/core-components.ts';
import { generateKit, type KitManifestFile } from './kit/generate.ts';
import type { CoreComponentInfo } from './kit/kit-format.ts';
import { RETIRED_EDITOR_TOOL_NAMES } from './kit/retired-editor-tools.ts';
import {
  AGENTS_ALT_FILE,
  agentKitStep,
  installKit,
  KIT_PROJECT_MANIFEST,
  PRECEDENCE_SENTENCE,
  readProjectKitManifest,
  withAltAgentsHeader,
} from './kit/install.ts';
import { kitSrcDir, repoRootOfCheckout, type KitSource } from './kit/kit-source.ts';
import { createProject } from './new-project.ts';
import { listTemplates } from './templates.ts';

/** The 1.x recipes, kept as fixture projects in the template layout (`.plans/done/templates.md`). */
const CORPUS_ROOT = fileURLToPath(new URL('../../runtime/fixtures/scene-corpus', import.meta.url));
import { ensureRuntimeTypes } from './types/runtime-types.ts';
import { GAP_KINDS, GAPS_FILE } from './gap/command.ts';
import { SMOKE_CODES } from './smoke/report.ts';
import { USAGE } from './usage.ts';
import { DIAGNOSTIC_CODES } from './validate/diagnostics.ts';
import { schemaForType } from './validate/level1.ts';
import { validateProject } from './validate/validate.ts';
import { CLI_VERSION } from './version.ts';
import {
  BRIDGE_REASONS,
  BRIDGE_TOOL_NAMES,
  BRIDGE_TOOLS,
} from '../../editor-core/src/host/bridge-tools.ts';

/**
 * The agent kit: generated from sources, and held to the code it describes (plan §5 B — "spec-тест
 * ловит дрейф. Иначе через месяц kit врёт").
 *
 * Drift checks run over a kit built into a temp folder from `kit-src/` + the repo sources, with the
 * `core:` table read from the runtime's registry exactly as `scripts/build-kit.mjs` does:
 * - every directive resolved;
 * - every `pix3 <command> [--flag]` the kit shows exists in the CLI's USAGE (with that flag);
 * - the editor skill's tool table is the bridge's tool table (`editor-core/src/host/bridge-tools.ts`):
 *   the same names in the same order, only params the schemas have, every `pix3_*` token in the
 *   kit a real tool, every sync/bridge reason one the code produces;
 * - no retired 1.x in-editor tool (`kit/retired-editor-tools.ts`) is named as if the bridge had it;
 * - `pix3 check --json` `files` entries are documented with the CLI's key (`{ file, sha256 }`);
 * - every diagnostic code named is one `pix3 validate` / `pix3 check` emits;
 * - every node type named in the nodes skill is a type the loader knows;
 * - every property in the nodes skill's tables is a key the loader reads (the disk-format
 *   descriptor, `scene-disk-format.ts`) for that node type;
 * - every `core:` component named exists;
 * - the `.pix3anim` reference (`pix3-scene-format/pix3anim.md`) has exactly the interfaces,
 *   fields, optionality and types of `runtime/src/core/AnimationResource.ts`, and its "Omitted →"
 *   column is what `normalizeAnimationResource` fills in; its character example compiles.
 * Then `pix3 kit` behaviour: fresh project, an AGENTS.md of the project's own, `--update` vs user
 * edits, and a smoke run on a copy of DeepCore (skipped when that checkout is absent).
 */

const scratch = mkdtempSync(join(tmpdir(), 'pix3-kit-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const coreComponents: CoreComponentInfo[] = extractCoreComponents(
  runtime as unknown as RuntimeLike
);

const buildKit = (outDir: string, kitSrc = kitSrcDir()): KitSource => {
  const manifest: KitManifestFile = generateKit({
    repoRoot: repoRootOfCheckout(),
    kitSrcDir: kitSrc,
    outDir,
    version: CLI_VERSION,
    coreComponents,
  });
  return { dir: outDir, filesDir: join(outDir, 'files'), manifest };
};

let kit: KitSource;
const texts = new Map<string, string>();

beforeAll(() => {
  kit = buildKit(join(scratch, 'kit'));
  for (const file of kit.manifest.files) {
    texts.set(file, readFileSync(join(kit.filesDir, file), 'utf8'));
  }
  // Rebuilds the shipped runtime types when the runtime sources changed since the last build.
  ensureRuntimeTypes();
}, 120_000);

const text = (file: string): string => {
  const value = texts.get(file);
  if (value === undefined) throw new Error(`kit has no ${file}`);
  // A Windows checkout (core.autocrlf) hands the kit sources over with CRLF.
  return value.replace(/\r\n/g, '\n');
};

/** Text outside fenced code blocks, and the fenced lines, separately. */
const splitFences = (source: string): { prose: string; code: string[] } => {
  const prose: string[] = [];
  const code: string[] = [];
  let fenced = false;
  for (const line of source.split('\n')) {
    if (/^\s*(```|~~~)/.test(line)) {
      fenced = !fenced;
      continue;
    }
    (fenced ? code : prose).push(line);
  }
  return { prose: prose.join('\n'), code };
};

const backticked = (source: string): string[] =>
  [...splitFences(source).prose.matchAll(/`([^`\n]+)`/g)].map(m => m[1]);

/** The text of the `## <prefix>…` section of a Markdown file, up to the next `## `. */
const h2Section = (source: string, prefix: string): string => {
  const lines = source.split('\n');
  const start = lines.findIndex(line => line.startsWith(`## ${prefix}`));
  if (start < 0) throw new Error(`no "## ${prefix}" section`);
  let end = start + 1;
  let fenced = false;
  for (; end < lines.length; end++) {
    if (/^\s*(```|~~~)/.test(lines[end])) fenced = !fenced;
    if (!fenced && /^## /.test(lines[end])) break;
  }
  return lines.slice(start, end).join('\n');
};

describe('kit drift', () => {
  it('ships the files the plan lists, with every directive resolved', () => {
    expect(kit.manifest.files).toEqual(
      expect.arrayContaining([
        'AGENTS.md',
        'CLAUDE.md',
        '.claude/skills/pix3-scene-format/SKILL.md',
        '.claude/skills/pix3-scene-format/pix3anim.md',
        '.claude/skills/pix3-scene-format/project-files.md',
        '.claude/skills/pix3-nodes/SKILL.md',
        '.claude/skills/pix3-nodes/reference.md',
        '.claude/skills/pix3-nodes/reference-3d.md',
        '.claude/skills/pix3-scripts/SKILL.md',
        '.claude/skills/pix3-scripts/reference.md',
        '.claude/skills/pix3-verify/SKILL.md',
        '.claude/skills/pix3-editor/SKILL.md',
        '.claude/skills/pix3-model/SKILL.md',
        '.claude/skills/pix3-mobile/SKILL.md',
        'design/tests/bots/pix3-test-bot.d.ts',
        'design/tests/screens.ts',
      ])
    );
    expect(text('CLAUDE.md')).toBe('@AGENTS.md\n');
    for (const [file, content] of texts) {
      expect(content, file).not.toMatch(/\{\{/);
      if (file !== 'CLAUDE.md') expect(content, file).toContain(CLI_VERSION);
    }
    for (const file of kit.manifest.files.filter(f => f.endsWith('/SKILL.md'))) {
      const front = /^---\nname: ([a-z0-9-]+)\ndescription: (.+)\n---\n/.exec(text(file));
      expect(front?.[1], `${file} front matter`).toBe(file.split('/')[2]);
    }
    expect(kit.manifest.sources).toEqual(
      expect.arrayContaining([
        'docs/pix3-specification.md',
        'docs/node-types-reference.md',
        'docs/nodes-and-systems.md',
        'packages/cli/kit-includes/engine-api-map.md',
      ])
    );
  });

  it('gives Codex a pointer to every skill, with the very same front matter', () => {
    const of = (root: string): string[] =>
      kit.manifest.files.filter(f => f.startsWith(`${root}/skills/`) && f.endsWith('/SKILL.md'));
    const skills = of('.claude');
    expect(skills.length).toBeGreaterThan(0);
    expect(of('.agents')).toEqual(skills.map(file => file.replace('.claude', '.agents')));
    expect(kit.manifest.files.filter(f => f.startsWith('.agents/'))).toEqual(of('.agents'));
    const frontMatter = (file: string): string => text(file).split('\n---\n')[0];
    for (const file of skills) {
      const pointer = file.replace('.claude', '.agents');
      expect(frontMatter(pointer), pointer).toBe(frontMatter(file));
      expect(text(pointer), pointer).toContain(`\`${file}\``);
      expect(text(pointer).split('\n').length, pointer).toBeLessThan(12);
    }
  });

  it('every skill fits the Agent Skills limits and every relative link resolves (kit and checkout)', () => {
    // Agent Skills spec: a description is at most 1024 characters, and a SKILL.md is loaded whole
    // on activation, so it stays under 500 lines (depth goes into a reference beside it).
    const engineSkillsDir = join(repoRootOfCheckout(), '.claude', 'skills');
    const skills: { label: string; dir: string; source: string }[] = [
      ...kit.manifest.files
        .filter(file => file.endsWith('/SKILL.md'))
        .map(file => ({ label: file, dir: join(kit.filesDir, file, '..'), source: text(file) })),
      ...readdirSync(engineSkillsDir).map(name => ({
        label: `.claude/skills/${name}/SKILL.md (checkout)`,
        dir: join(engineSkillsDir, name),
        source: readFileSync(join(engineSkillsDir, name, 'SKILL.md'), 'utf8').replace(
          /\r\n/g,
          '\n'
        ),
      })),
    ];
    expect(skills.length).toBeGreaterThan(
      kit.manifest.files.filter(f => f.endsWith('/SKILL.md')).length
    );
    const problems: string[] = [];
    for (const { label, dir, source } of skills) {
      const front = /^---\nname: ([a-z0-9-]+)\ndescription: (.+)\n---\n/.exec(source);
      if (!front) problems.push(`${label}: front matter is not name + one-line description`);
      else if (front[2].length > 1024)
        problems.push(`${label}: description ${front[2].length} > 1024 chars`);
      // A strict reader parses it as YAML, where an unquoted `: ` is an error.
      try {
        expect(parse(source.split('\n---\n')[0])).toEqual({
          name: front?.[1],
          description: front?.[2],
        });
      } catch (error) {
        problems.push(`${label}: front matter as YAML: ${String(error)}`);
      }
      const lines = source.split('\n').length;
      if (lines > 500) problems.push(`${label}: ${lines} lines > 500`);
      for (const [, target] of source.matchAll(/\]\(([^)\s]+)\)/g)) {
        if (/^[a-z]+:|^#/.test(target)) continue;
        if (!existsSync(join(dir, target.split('#')[0])))
          problems.push(`${label}: broken link ${target}`);
      }
    }
    expect(problems).toEqual([]);
  });

  it('a reference is a lookup: it opens with its contents, and nothing asks for a whole read (core-tests/game7)', () => {
    // ~3800 lines read up front in game7, most of them 3D, network and Spine nobody needed: every
    // reference*.md lists its own headings first, and the 2D one carries no 3D node.
    const references = kit.manifest.files.filter(file => /\/reference[^/]*\.md$/.test(file));
    expect(references.length).toBeGreaterThanOrEqual(4);
    for (const file of references.filter(f => !f.includes('pix3-verify'))) {
      const source = text(file);
      const contents = /^## Contents\n\n((?:- \*\*.+\n)+)/m.exec(source)?.[1] ?? '';
      const sections = [...source.matchAll(/^## (.+)$/gm)]
        .map(m => m[1].replace(/`/g, ''))
        .filter(title => title !== 'Contents');
      expect(sections.length, file).toBeGreaterThan(1);
      for (const title of sections) expect(contents, `${file} contents`).toContain(`**${title}**`);
    }
    expect(text('.claude/skills/pix3-nodes/reference.md')).not.toMatch(
      /^### (?:Camera3D|GeometryMesh)/m
    );
    expect(text('.claude/skills/pix3-nodes/reference-3d.md')).toMatch(/^### GeometryMesh/m);
    expect(text('AGENTS.md')).not.toContain('(and their references)');
    expect(text('AGENTS.md')).toContain('never read them whole');
  });

  it('names only CLI commands and flags that exist', () => {
    const usageBlock = (command: string): string => {
      const lines = USAGE.split('\n');
      const out: string[] = [];
      let inside = false;
      for (const line of lines) {
        if (/^ {2}pix3 /.test(line)) inside = line.startsWith(`  pix3 ${command}`);
        if (inside) out.push(line);
      }
      return out.join('\n');
    };
    const invocations: string[] = [];
    for (const [, content] of texts) {
      for (const span of backticked(content)) {
        const pinned = /@pix3\/cli@\S+\s+(\S.*)$/.exec(span);
        if (span.startsWith('pix3 ')) invocations.push(span);
        else if (pinned) invocations.push(`pix3 ${pinned[1]}`);
      }
      for (const line of splitFences(content).code) {
        const trimmed = line.trim();
        if (trimmed.startsWith('pix3 ')) invocations.push(trimmed.replace(/\s+#.*$/, ''));
      }
    }
    expect(invocations.length).toBeGreaterThan(10);
    const problems: string[] = [];
    for (const invocation of invocations) {
      const [, command, ...rest] = invocation.split(/\s+/);
      if (command.startsWith('-')) {
        if (!USAGE.includes(`pix3 ${command}`)) problems.push(invocation);
        continue;
      }
      const block = usageBlock(command);
      if (!block) {
        problems.push(`${invocation}: no command "${command}"`);
        continue;
      }
      for (const flag of rest.filter(word => word.startsWith('--'))) {
        const name = flag.replace(/[=].*$/, '').replace(/[^\w-]+$/, '');
        if (name === '--help') continue; // every command takes it
        if (!block.includes(name)) problems.push(`${invocation}: ${command} has no ${name}`);
      }
    }
    expect(problems).toEqual([]);
  });

  it("names only npm scripts the starter's package.json has, and AGENTS.md names all of them", () => {
    const pkg = JSON.parse(
      readFileSync(
        join(repoRootOfCheckout(), 'packages/create-pix3/templates/base/files/package.json'),
        'utf8'
      )
    ) as { scripts: Record<string, string> };
    const scripts = Object.keys(pkg.scripts);
    const problems: string[] = [];
    for (const [file, content] of texts) {
      for (const match of content.matchAll(/\bnpm run ([a-z][\w:-]*)/g)) {
        if (!scripts.includes(match[1])) problems.push(`${file}: npm run ${match[1]}`);
      }
    }
    expect(problems).toEqual([]);
    for (const script of scripts) expect(text('AGENTS.md')).toContain(`\`npm run ${script}\``);
    expect(pkg.scripts.editor).toBe('pix3 editor');
  });

  const EDITOR_SKILL = '.claude/skills/pix3-editor/SKILL.md';

  /** `reason: '…'` literals of the sync barrier, the flush and the sync apply — what a sync answers. */
  const syncReasons = (): Set<string> => {
    const repo = repoRootOfCheckout();
    const out = new Set<string>();
    for (const file of [
      'packages/vite-plugin/src/sync/barrier.ts',
      'packages/editor-core/src/services/project/FlushService.ts',
      'packages/editor-core/src/host/SyncApplyService.ts',
    ]) {
      const source = readFileSync(join(repo, file), 'utf8');
      for (const match of source.matchAll(/reason: '([a-z_]+)'/g)) out.add(match[1]);
    }
    return out;
  };

  it("the editor skill's tool table is the bridge's, and every pix3_* token is a real tool", () => {
    const section = h2Section(text(EDITOR_SKILL), '2. The tools');
    const rows = section
      .split('\n')
      .filter(line => line.startsWith('| `pix3_'))
      .map(line =>
        line
          .split(/(?<!\\)\|/)
          .slice(1, -1)
          .map(cell => cell.trim())
      );
    expect(rows.map(cells => cells[0].replace(/`/g, ''))).toEqual([...BRIDGE_TOOL_NAMES]);
    const problems: string[] = [];
    for (const [name, params] of rows) {
      const tool = BRIDGE_TOOLS.find(t => `\`${t.name}\`` === name);
      if (!tool) continue;
      const schema = tool.inputSchema.properties ?? {};
      // Backticked words of the params cell that look like a parameter (`name` or `name?`); the
      // value lists (`start\|stop…`, `{path: sha256}`) are not parameters.
      const named = [...params.matchAll(/`([a-zA-Z]+)(\?)?`/g)].map(m => ({
        name: m[1],
        optional: m[2] === '?',
      }));
      for (const param of named) {
        if (!(param.name in schema)) problems.push(`${tool.name}: no param ${param.name}`);
        const required = tool.inputSchema.required?.includes(param.name) ?? false;
        if (required === param.optional)
          problems.push(`${tool.name}: ${param.name} is ${required ? 'required' : 'optional'}`);
      }
      for (const required of tool.inputSchema.required ?? []) {
        if (!named.some(p => p.name === required))
          problems.push(`${tool.name}: required ${required} not listed`);
      }
    }
    expect(problems).toEqual([]);

    const tools = new Set(BRIDGE_TOOL_NAMES);
    const unknown: string[] = [];
    for (const [file, content] of texts) {
      for (const match of content.matchAll(/\bpix3_[a-z_]+\b/g)) {
        if (!tools.has(match[0])) unknown.push(`${file}: ${match[0]}`);
      }
    }
    expect(unknown).toEqual([]);
    // Every tool is explained in the editor skill, and AGENTS.md sends the agent there.
    for (const name of BRIDGE_TOOL_NAMES) expect(text(EDITOR_SKILL)).toContain(`\`${name}\``);
    expect(text('AGENTS.md')).toContain('pix3-editor/SKILL.md');
  });

  it('has the agent read and keep design/GDD.md, and report what it recorded', () => {
    const agents = text('AGENTS.md');
    expect(h2Section(agents, 'Read first')).toContain('`design/GDD.md`');
    expect(h2Section(agents, 'New-game architecture')).toMatch(/At most 60 lines/);
    expect(h2Section(agents, 'The five rules')).toContain('`design/GDD.md` in the same turn');
    expect(h2Section(agents, 'Finish every turn')).toContain('`design/GDD.md` (or "none")');
    // Written by the agent with the first playable change, never pre-generated by the kit.
    expect(kit.manifest.files).not.toContain('design/GDD.md');
  });

  it("tells the agent when to record a gap, with the CLI's kinds and file", () => {
    const agents = text('AGENTS.md');
    const shown = /pix3 gap "[^"]*" --kind ([a-z|]+)/.exec(agents);
    expect(shown?.[1].split('|')).toEqual([...GAP_KINDS]);
    expect(agents).toContain(GAPS_FILE.split(sep).join('/'));
    expect(agents).toMatch(/work around/);
  });

  it('quotes only verdict phrases and APIs the running game really has', () => {
    // The verification guidance folded in from 1.x (`.plans/done/kit.md` K3) quotes what a run
    // answers; an upper-case phrase in backticks must be one GameTestService produces.
    const source = readFileSync(
      join(repoRootOfCheckout(), 'packages/editor-core/src/services/game-test/GameTestService.ts'),
      'utf8'
    );
    const phrases = [...text(EDITOR_SKILL).matchAll(/`([A-Z][A-Z ]{6,}[A-Z])\b[^`]*`/g)].map(
      m => m[1]
    );
    expect(phrases).toEqual(
      expect.arrayContaining(['PRECONDITION ALREADY MET', 'SCENE NOT RENDERABLE'])
    );
    expect(phrases.filter(phrase => !source.includes(phrase))).toEqual([]);
    expect(typeof runtime.registerGameDebug).toBe('function');
  });

  it("the juice defaults it shows are the components' own (an omitted option is the default)", () => {
    // A call's options are for that call only; what it omits is the config a component the juice
    // API creates starts with — so the defaults the kit shows must be exactly those.
    const scripts = text('.claude/skills/pix3-scripts/SKILL.md');
    const shown = (call: string): Record<string, string> => {
      const args = new RegExp(`\\b${call}\\(target, \\{ ([^}]+) \\}\\)`).exec(scripts)?.[1];
      if (!args) throw new Error(`the kit shows no ${call}(target, { … })`);
      return Object.fromEntries(
        args
          .split(',')
          .map(part => part.trim().split(/:\s*/))
          .filter(pair => pair.length === 2)
          .map(([key, value]) => [key, value.replace(/^'|'$/g, '')])
      );
    };
    const components = {
      shake: new runtime.ShakeBehavior('s', 'core:Shake').config,
      punchScale: new runtime.PunchScaleBehavior('p', 'core:PunchScale').config,
      popIn: new runtime.PopInBehavior('i', 'core:PopIn').config,
    };
    for (const [call, config] of Object.entries(components)) {
      const defaults = shown(call);
      expect(Object.keys(defaults).length, call).toBeGreaterThan(2);
      for (const [key, value] of Object.entries(defaults)) {
        const own = key === 'ease' ? config.easing : config[key];
        // `axis` is not in the config until someone sets it: the behaviour reads it as 'all'.
        expect(String(own ?? (key === 'axis' ? 'all' : undefined)), `${call} ${key}`).toBe(value);
      }
    }
  });

  it('asks for no hitFlash warm-up: the runner holds the flash variant (ProgramKeeper)', () => {
    for (const [file, content] of texts) {
      expect(content, file).not.toMatch(/hitFlash\([^)]*amount: 0|warm it in `onStart`/);
    }
    expect(text('.claude/skills/pix3-scripts/SKILL.md')).toContain('Nothing to warm up');
  });

  it('calls only scene.* methods SceneService has, groups included', () => {
    // `this.scene.foo(…)` / `scene.foo(…)` in prose or code: `foo` must be a SceneService member
    // (a method or a getter such as `tween`, whose own members are not checked here).
    const named = new Set<string>();
    for (const [, content] of texts) {
      for (const match of content.matchAll(/\bscene\??\.(\w+)\(/g)) named.add(match[1]);
    }
    expect([...named]).toEqual(
      expect.arrayContaining(['getNodesInGroup', 'callGroup', 'getAutoload', 'changeScene'])
    );
    const prototype = runtime.SceneService.prototype as object;
    expect([...named].filter(name => !(name in prototype))).toEqual([]);
  });

  it('names only sync and bridge reasons the code produces', () => {
    const known = new Set<string>([...BRIDGE_REASONS, ...syncReasons()]);
    expect(known.has('stale_modules')).toBe(true);
    expect(known.has('expect_mismatch')).toBe(true);
    const section = h2Section(text(EDITOR_SKILL), '4. A not-ok sync');
    const named = section
      .split('\n')
      .filter(line => line.startsWith('| `') && !line.startsWith('| `reason`'))
      .flatMap(line => [...line.split('|')[1].matchAll(/`([a-z_]+)`/g)].map(m => m[1]));
    expect(named.length).toBeGreaterThan(4);
    expect(named.filter(reason => !known.has(reason))).toEqual([]);
    // `reason: "…"` anywhere in the kit's prose.
    const problems: string[] = [];
    for (const [file, content] of texts) {
      for (const match of content.matchAll(/reason: "([a-z_]+)"/g)) {
        if (!known.has(match[1])) problems.push(`${file}: ${match[1]}`);
      }
    }
    expect(problems).toEqual([]);
  });

  it('names no retired 1.x tool as if the bridge had it', () => {
    // The 1.x in-editor agent had ~100 tools (frozen in `kit/retired-editor-tools.ts`); the
    // bridge has seven `pix3_*` tools. A kit that tells an agent to call `game_run` /
    // `read_errors` / `set_property` sends it after a tool it does not have. (The scene-format
    // skill's recipe table names in-editor tools on purpose: it translates them into file edits
    // and bridge calls.)
    const editorTools = new Set(RETIRED_EDITOR_TOOL_NAMES);
    expect(editorTools.size).toBeGreaterThan(BRIDGE_TOOL_NAMES.length);
    const files = [
      'AGENTS.md',
      '.claude/skills/pix3-verify/SKILL.md',
      '.claude/skills/pix3-scripts/SKILL.md',
      EDITOR_SKILL,
    ];
    const problems: string[] = [];
    for (const file of files) {
      for (const match of text(file).matchAll(/\b([a-z]+(?:_[a-z0-9]+)+)\b/g)) {
        if (editorTools.has(match[1])) problems.push(`${file}: ${match[1]}`);
      }
    }
    expect(problems).toEqual([]);
  });

  it("documents `pix3 check --json` files entries with the CLI's own key", () => {
    // `CheckReport.files` is `{ file, sha256 }[]`; round 2 of the trial found the kit saying
    // `{ path, sha256 }`. The runtime shape is asserted in the type-check test below.
    // Only the kit's own prose: the included spec documents other `{ path, sha256 }` shapes
    // (`.pix3/ack.json`) that are right as written.
    const problems: string[] = [];
    for (const file of ['AGENTS.md', '.claude/skills/pix3-verify/SKILL.md']) {
      const content = text(file);
      for (const match of content.matchAll(/\{\s*"?(\w+)"?\s*(?::[^,}]*)?,\s*"?sha256"?\b/g)) {
        if (match[1] !== 'file') problems.push(`${file}: ${match[0]}`);
      }
      if (/path \+ sha256/.test(content)) problems.push(`${file}: "path + sha256"`);
    }
    expect(problems).toEqual([]);
  });

  it('names only diagnostic codes that validate / check emit', () => {
    const known = [
      ...Object.keys(DIAGNOSTIC_CODES),
      ...Object.keys(CHECK_CODES),
      ...Object.keys(SMOKE_CODES),
    ];
    const problems: string[] = [];
    for (const [file, content] of texts) {
      for (const match of content.matchAll(/\b([EW]_[A-Z0-9_]+\*?)/g)) {
        const code = match[1];
        const ok = code.endsWith('*')
          ? known.some(k => k.startsWith(code.slice(0, -1)))
          : known.includes(code);
        if (!ok) problems.push(`${file}: ${code}`);
      }
    }
    expect(problems).toEqual([]);
  });

  it("pix3-verify's code table covers the .pix3anim, locale and key checks, and no recipe says nothing checks them", () => {
    const verify = text('.claude/skills/pix3-verify/SKILL.md');
    const rows = [...verify.matchAll(/^\| ((?:`[EW]_[A-Z0-9_]+\*?`(?:, )?)+) \|/gm)].flatMap(m =>
      [...m[1].matchAll(/`([EW]_[A-Z0-9_]+\*?)`/g)].map(c => c[1])
    );
    const covers = (code: string): boolean =>
      rows.some(row => (row.endsWith('*') ? code.startsWith(row.slice(0, -1)) : row === code));
    const resourceCodes = Object.keys(DIAGNOSTIC_CODES).filter(code =>
      /_(ANIM|FRAME|LOCALE)(_|$)/.test(code)
    );
    expect(resourceCodes.length).toBeGreaterThanOrEqual(13);
    expect(resourceCodes.filter(code => !covers(code))).toEqual([]);
    // A key check is not what the table row `E_LOCALE_*` (the tables themselves) describes: each
    // is named by a row of its own.
    const keyCodes = resourceCodes.filter(code => /_KEY$|SPRITE/.test(code));
    expect(keyCodes.length).toBeGreaterThanOrEqual(5);
    expect(keyCodes.filter(code => !rows.includes(code))).toEqual([]);
    const recipes = `${text(PIX3ANIM)}\n${text('.claude/skills/pix3-scene-format/project-files.md')}`;
    expect(recipes).not.toMatch(
      /[Nn]othing checks (them|the tables)|not the frames a `\.pix3anim`|does not look inside `\.pix3anim`|[Kk]eys a script passes to `tr\(\)` are not|does not follow a locale/
    );
    for (const code of keyCodes) {
      // The recipe writes a pair as `E_`/`W_LOCALE_SPRITE_KEY`.
      expect(text('.claude/skills/pix3-scene-format/project-files.md')).toContain(code.slice(2));
    }
    for (const code of ['E_MISSING_FRAME', 'E_ANIM_JSON']) expect(text(PIX3ANIM)).toContain(code);
  });

  it('names only core: components that exist', () => {
    const ids = new Set(coreComponents.map(c => c.id));
    const problems: string[] = [];
    for (const [file, content] of texts) {
      for (const match of content.matchAll(/\bcore:([A-Z][A-Za-z0-9]+)/g)) {
        if (!ids.has(`core:${match[1]}`)) problems.push(`${file}: core:${match[1]}`);
      }
    }
    expect(problems).toEqual([]);
    expect(coreComponents.length).toBeGreaterThan(20);
    expect(text('.claude/skills/pix3-scripts/reference.md')).toContain('### `core:PopIn`');
  });

  const PIX3ANIM = '.claude/skills/pix3-scene-format/pix3anim.md';

  /** `export interface X { … }` of `AnimationResource.ts`: member name → optional + type text. */
  const runtimeAnimationInterfaces = (): Map<
    string,
    Map<string, { optional: boolean; type: string }>
  > => {
    const path = join(repoRootOfCheckout(), 'packages/runtime/src/core/AnimationResource.ts');
    const source = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest);
    const out = new Map<string, Map<string, { optional: boolean; type: string }>>();
    for (const statement of source.statements) {
      if (!ts.isInterfaceDeclaration(statement)) continue;
      const exported = statement.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword);
      if (!exported) continue;
      const members = new Map<string, { optional: boolean; type: string }>();
      for (const member of statement.members) {
        if (!ts.isPropertySignature(member) || !member.type) continue;
        members.set(member.name.getText(source), {
          optional: member.questionToken !== undefined,
          type: member.type.getText(source).replace(/\s+/g, ' '),
        });
      }
      out.set(statement.name.text, members);
    }
    return out;
  };

  /** The reference's `### \`X\`` tables: field → { optional, type cell, default cell }. */
  const referenceTables = (): Map<
    string,
    Map<string, { optional: boolean; type: string; omitted: string }>
  > => {
    const out = new Map<
      string,
      Map<string, { optional: boolean; type: string; omitted: string }>
    >();
    let current: Map<string, { optional: boolean; type: string; omitted: string }> | null = null;
    for (const line of text(PIX3ANIM).split('\n')) {
      const heading = /^### `(\w+)`$/.exec(line);
      if (heading) {
        current = new Map();
        out.set(heading[1], current);
        continue;
      }
      if (/^#{1,3} /.test(line)) current = null;
      if (!current || !line.startsWith('| `')) continue;
      const cells = line
        .split(/(?<!\\)\|/)
        .slice(1, -1)
        .map(cell => cell.trim());
      const field = /^`(\w+)(\?)?`$/.exec(cells[0]);
      if (!field) continue;
      current.set(field[1], {
        optional: field[2] === '?',
        type: cells[1].replace(/`/g, '').replace(/\\\|/g, '|'),
        omitted: cells[2],
      });
    }
    return out;
  };

  it('the .pix3anim reference is the runtime format: every interface, field, type and default', () => {
    // Fails when `AnimationResource.ts` changes and the kit's reference does not (plan §F.5 (б)).
    const runtimeInterfaces = runtimeAnimationInterfaces();
    const reference = referenceTables();
    expect(runtimeInterfaces.has('AnimationResource')).toBe(true);
    expect([...reference.keys()].sort()).toEqual([...runtimeInterfaces.keys()].sort());
    const problems: string[] = [];
    for (const [name, members] of runtimeInterfaces) {
      const documented = reference.get(name) ?? new Map();
      expect([...documented.keys()], name).toEqual([...members.keys()]);
      for (const [field, member] of members) {
        const row = documented.get(field);
        if (!row) continue;
        if (row.optional !== member.optional)
          problems.push(`${name}.${field}: ${member.optional ? 'optional' : 'required'} in code`);
        if (row.type !== member.type)
          problems.push(`${name}.${field}: type ${member.type} in code, ${row.type} in the kit`);
      }
    }
    // The playback-mode union, spelled out in prose.
    const union = readFileSync(
      join(repoRootOfCheckout(), 'packages/runtime/src/core/AnimationResource.ts'),
      'utf8'
    ).match(/export type AnimationPlaybackMode = (.+);/)?.[1];
    expect(union).toBeDefined();
    expect(text(PIX3ANIM)).toContain(
      `\`AnimationPlaybackMode\` is \`${union?.replace(/'/g, '"')}\``
    );

    // "Omitted →": what `normalizeAnimationResource` fills in for an empty file / clip / frame.
    const empty = runtime.normalizeAnimationResource({ clips: [{ frames: [{}] }] });
    const actual: Record<string, Record<string, unknown>> = {
      AnimationResource: { ...empty, clips: [] },
      AnimationClip: { ...empty.clips[0], frames: [] },
      AnimationFrame: { ...empty.clips[0].frames[0] },
    };
    expect(runtime.normalizeAnimationResource({}).clips).toEqual([]);
    expect(empty.clips[0].name).toBe('clip-1');
    expect(reference.get('AnimationClip')?.get('name')?.omitted).toContain('clip-<n>');
    expect(empty.clips[0].frames[0].sourceSize).toEqual({ width: 0, height: 0 });
    expect(reference.get('AnimationFrame')?.get('sourceSize')?.omitted).toContain('boundingBox');
    for (const [name, values] of Object.entries(actual)) {
      for (const [field, value] of Object.entries(values)) {
        if ((name === 'AnimationClip' && field === 'name') || field === 'sourceSize') continue;
        const cell = reference.get(name)?.get(field)?.omitted.replace(/`/g, '') ?? '';
        let documented: unknown;
        try {
          documented = JSON.parse(cell);
        } catch {
          problems.push(`${name}.${field}: "Omitted →" is not JSON (${cell})`);
          continue;
        }
        if (JSON.stringify(documented) !== JSON.stringify(value))
          problems.push(
            `${name}.${field}: loader fills ${JSON.stringify(value)}, kit says ${cell}`
          );
      }
    }
    expect(problems).toEqual([]);
    // The skill and AGENTS.md lead to it.
    expect(text('.claude/skills/pix3-scene-format/SKILL.md')).toContain('pix3anim.md');
    expect(text('AGENTS.md')).toContain('pix3anim.md');
  });

  it('the character in the .pix3anim reference is what pix3 character-compile writes', () => {
    // The example spec in the reference compiles, and the clip names and component it describes
    // are the compiler's.
    const yaml = /```yaml\n(# art\/goblin\.yaml[\s\S]*?)```/.exec(text(PIX3ANIM))?.[1];
    expect(yaml).toBeDefined();
    const spec = parse(yaml ?? '') as {
      name: string;
      anchor: { x: number; y: number };
      clips: { variant?: string; state: string; fps?: number }[];
    };
    const compiled = compileCharacter({
      name: spec.name,
      slug: spec.name.toLowerCase(),
      anchor: spec.anchor,
      clips: spec.clips.map(clip => ({
        variant: clip.variant ?? '',
        state: clip.state,
        frames: [{ path: 'f.png', width: 8, height: 8 }],
        ...(clip.fps !== undefined ? { fps: clip.fps } : {}),
      })),
    });
    expect(compiled.animation.clips.map(clip => clip.name)).toEqual([
      'sword.idle',
      'sword.attack',
      'die',
    ]);
    expect(compiled.prefabPath).toBe('scenes/prefabs/Goblin.pix3scene');
    expect(text(PIX3ANIM)).toContain(`instance: res://${compiled.prefabPath}`);
    expect(compiled.prefabYaml).toContain('core:CharacterVisual2D');
  });

  const NODES_FILES = [
    '.claude/skills/pix3-nodes/SKILL.md',
    '.claude/skills/pix3-nodes/reference.md',
    '.claude/skills/pix3-nodes/reference-3d.md',
  ];

  const BOT_DTS = 'design/tests/bots/pix3-test-bot.d.ts';

  /** Member names of `export interface <name> { … }` (brace-matched: the body nests `{ x; y }`). */
  const interfaceMembers = (source: string, name: string): string[] => {
    const start = source.indexOf(`export interface ${name} {`);
    if (start < 0) return [];
    let depth = 0;
    let end = start;
    for (let index = source.indexOf('{', start); index < source.length; index += 1) {
      if (source[index] === '{') depth += 1;
      else if (source[index] === '}' && --depth === 0) {
        end = index;
        break;
      }
    }
    const members = new Set<string>();
    // A method (`nodes(query: string)`) or a property (`readonly frame: number`, `name?: string`).
    for (const match of source
      .slice(start, end)
      .matchAll(/^\s*(?:readonly\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*[(?:]/gm)) {
      members.add(match[1]);
    }
    return [...members];
  };

  it('the bot policy types are the harness contract (editor-core game-bots.ts)', () => {
    // The policy author's completion list: a member missing here is a member nobody calls, and a
    // policy written without the NEXT-tick rule reads as a game that ignores input.
    const source = readFileSync(
      join(repoRootOfCheckout(), 'packages/editor-core/src/services/game-test/game-bots.ts'),
      'utf8'
    );
    const dts = text(BOT_DTS);
    for (const name of ['Pix3TestBot', 'BotPolicy', 'BotNodeView'] as const) {
      const members = interfaceMembers(source, name);
      expect(members.length, `${name} read off game-bots.ts`).toBeGreaterThan(2);
      expect(dts).toContain(`declare interface ${name} {`);
      const block = dts.slice(dts.indexOf(`declare interface ${name} {`));
      const body = block.slice(0, block.indexOf('\n}\n'));
      expect(
        members.filter(member => !new RegExp(`^\\s*(?:readonly\\s+)?${member}\\b`, 'm').test(body)),
        `${BOT_DTS} is missing members of ${name}`
      ).toEqual([]);
    }
    expect(interfaceMembers(source, 'Pix3TestBot').length).toBeGreaterThanOrEqual(11);
    expect(dts).toContain('NEXT tick');
    // An import would make the file a module and its interfaces invisible to the policies.
    expect(dts).not.toMatch(/^\s*(import|export)\s/m);
  });

  it("the pix3_game_run and pix3_scene {find} answers it shows are the code's shapes", () => {
    const repo = repoRootOfCheckout();
    const read = (file: string): string => readFileSync(join(repo, file), 'utf8');
    const gameTest = read('packages/editor-core/src/services/game-test/GameTestService.ts');
    const bridge = read('packages/editor-core/src/host/debug-bridge.ts');
    const introspection = read('packages/editor-core/src/core/agent-introspection.ts');
    const skill = text(EDITOR_SKILL);
    const examples = [...skill.matchAll(/```json\n([\s\S]*?)\n```/g)].map(
      m => JSON.parse(m[1]) as Record<string, unknown>
    );
    const run = examples.find(example => 'verdict' in example);
    expect(run, 'a pix3_game_run answer example').toBeDefined();
    const problems: string[] = [];
    const keysIn = (where: string, value: unknown, members: string[]): void => {
      expect(members.length, `${where}: members read off the code`).toBeGreaterThan(2);
      for (const key of Object.keys(value as object))
        if (!members.includes(key)) problems.push(`${where}.${key}`);
    };
    // `GameRunResult`'s members include its inline `metrics` type's.
    keysIn('answer', run, interfaceMembers(gameTest, 'GameRunResult'));
    keysIn('outcome', run?.outcome, interfaceMembers(gameTest, 'GameRunOutcome'));
    keysIn('metrics', run?.metrics, interfaceMembers(gameTest, 'GameRunResult'));
    keysIn('game', run?.game, interfaceMembers(gameTest, 'GameRunGameReport'));
    const union = /export type GameRunOutcomeKind =([\s\S]*?);/.exec(gameTest)?.[1] ?? '';
    const kinds = [...union.matchAll(/'([a-z-]+)'/g)].map(m => m[1]);
    const kindLine = /`outcome\.kind` is ([\s\S]*?)\./.exec(skill)?.[1] ?? '';
    const listed = [...kindLine.matchAll(/`([a-z-]+)`/g)].map(m => m[1]);
    expect(listed.sort()).toEqual([...kinds].sort());
    expect(kinds).toContain((run?.outcome as { kind?: string } | undefined)?.kind);
    // The verdict opens with a word `buildVerdict` writes.
    const opener = String(run?.verdict).split(' ')[0];
    expect(gameTest).toContain(`return \`${opener} `);
    for (const field of ['game.snapshot', 'game.changed', 'outcome.kind'])
      expect(skill).toContain(`\`${field}\``);

    // `{find}`: `{ok, path, matches: [{nodeId, type, name}]}` — the bridge's literal and NodeSummary.
    const shown = /`\{ok, path, matches: \[\{([a-zA-Z, ]+)\}\]\}`/.exec(skill)?.[1];
    expect(shown, 'the pix3_scene {find} answer').toBeDefined();
    expect(bridge).toContain('return { ok: true, path, matches: await findNodes(');
    expect(shown?.split(', ').sort()).toEqual(
      interfaceMembers(introspection, 'NodeSummary').sort()
    );
    expect(problems).toEqual([]);
  });

  it('names only node types the loader knows', () => {
    // Words shaped like a node type (`…2D`, `…3D`, `…Node`, `…Light`, `…Mesh`, `…Player`) that
    // the nodes skill uses for something else: base classes and engine classes.
    const notNodeTypes = new Set(['UIControl2D', 'AnimationPlayer', 'InstancedMesh']);
    const nodeShaped = /^[A-Z][A-Za-z0-9]*(?:2D|3D|Node|Light|Mesh|Player|Instance)$/;
    const problems: string[] = [];
    for (const file of NODES_FILES) {
      for (const span of backticked(text(file))) {
        if (!nodeShaped.test(span) || notNodeTypes.has(span)) continue;
        if (resolveSceneNodeType(span) === null) problems.push(`${file}: ${span}`);
      }
      for (const match of text(file).matchAll(/^#{2,4} ([A-Z][A-Za-z0-9]*(?:2D|3D|Node))\b/gm)) {
        if (!KNOWN_SCENE_NODE_TYPES.includes(match[1]))
          problems.push(`${file}: heading ${match[1]}`);
      }
    }
    expect(problems).toEqual([]);
  });

  it('every property in the nodes skill tables is a key the loader reads', () => {
    const expand = (token: string): string[] => {
      const [first, ...rest] = token.split('/');
      const out = [first];
      for (const part of rest) {
        if (first.includes('.')) out.push(`${first.slice(0, first.lastIndexOf('.') + 1)}${part}`);
        else {
          const tail = /[A-Z][a-z0-9]*$/.exec(first);
          out.push(tail ? `${first.slice(0, tail.index)}${part}` : part);
        }
      }
      return out;
    };
    const names = (cell: string, backtickedOnly: boolean): string[] => {
      const spans = [...cell.matchAll(/`([^`]+)`/g)].map(m => m[1]);
      const raw = spans.length > 0 ? spans : backtickedOnly ? [] : cell.split(',');
      return raw
        .map(part =>
          part
            .replace(/\\/g, '')
            .replace(/\(.*?\)/g, '')
            .trim()
        )
        .filter(part => /^[A-Za-z][A-Za-z0-9.]*(?:\/[A-Za-z0-9]+)*\*?$/.test(part))
        .flatMap(expand);
    };
    const accepted = (type: string, name: string, row: string): string | null => {
      const format = getSceneNodeDiskFormat(type);
      if (!format) return `${type} has no disk format`;
      const schema = schemaForType(format);
      if (name.endsWith('*')) {
        const prefix = name.slice(0, -1);
        return schema.some(p => p.name.startsWith(prefix)) ||
          Object.keys(format.extras).some(k => k.startsWith(prefix))
          ? null
          : `nothing starts with ${prefix}`;
      }
      if (name.includes('.')) {
        const [block, key] = name.split('.');
        const rule: SceneDiskKeyRule | undefined = format.extras[block];
        return rule?.nested?.[key] ? null : `${block}.${key} is not read`;
      }
      const resolution = resolveSceneDiskKey(format, schema, name);
      // A schema property the file never stores may be listed if the row says so.
      if (resolution.kind === 'not-stored' && /not saved/i.test(row)) return null;
      return resolution.kind === 'schema' ||
        resolution.kind === 'extra' ||
        resolution.kind === 'write-only'
        ? null
        : `${name}: ${resolution.kind}${'diskPath' in resolution ? ` (belongs at ${resolution.diskPath})` : ''}`;
    };
    const problems: string[] = [];
    let checked = 0;
    for (const file of NODES_FILES) {
      let type: string | null = null;
      let quickReference = false;
      let tableHeader: string | null = null;
      let fenced = false;
      for (const line of text(file).split('\n')) {
        if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
        if (fenced) continue;
        const heading = /^#{2,4} (.+)$/.exec(line);
        if (heading) {
          const word = /^`?([A-Za-z0-9]+)/.exec(heading[1])?.[1] ?? '';
          type = resolveSceneNodeType(word);
          quickReference = /quick reference/i.test(heading[1]);
          continue;
        }
        if (!line.startsWith('|')) {
          tableHeader = null;
          continue;
        }
        if (/^\|\s*-/.test(line)) continue;
        const cells = line
          .split(/(?<!\\)\|/)
          .slice(1, -1)
          .map(c => c.trim());
        if (tableHeader === null) {
          // Only property tables: `| Key |` / `| Property |` (per type), `| Node Type |` (summary).
          tableHeader = cells[0].replace(/`/g, '').toLowerCase();
          continue;
        }
        if (!['key', 'property', 'node type'].includes(tableHeader)) continue;
        if (quickReference) {
          const rowType = resolveSceneNodeType(cells[0]);
          if (!rowType) continue; // NodeBase: not a scene type
          for (const name of names(cells[1] ?? '', false)) {
            checked += 1;
            const problem = accepted(rowType, name, line);
            if (problem) problems.push(`${file} quick reference ${rowType}: ${problem}`);
          }
          continue;
        }
        if (!type) continue;
        for (const name of names(cells[0], true)) {
          checked += 1;
          const problem = accepted(type, name, line);
          if (problem) problems.push(`${file} ${type}: ${problem}`);
        }
      }
    }
    expect(checked).toBeGreaterThan(200);
    expect(problems).toEqual([]);
  });

  const PROJECT_FILES = '.claude/skills/pix3-scene-format/project-files.md';

  /** Member names (`?` kept) of the named interfaces of a TS file of this checkout. */
  const manifestInterfaces = (repoPath: string, ...names: string[]): Map<string, string[]> => {
    const path = join(repoRootOfCheckout(), repoPath);
    const source = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest);
    const out = new Map<string, string[]>();
    for (const statement of source.statements) {
      if (!ts.isInterfaceDeclaration(statement) || !names.includes(statement.name.text)) continue;
      out.set(
        statement.name.text,
        statement.members
          .filter(ts.isPropertySignature)
          .map(m => `${m.name.getText(source)}${m.questionToken ? '?' : ''}`)
      );
    }
    for (const name of names) if (!out.has(name)) throw new Error(`${repoPath}: no ${name}`);
    return out;
  };

  /** `| \`key\` | what |` rows of one `## ` section: key → the second cell. */
  const keyTable = (source: string, section: string): Map<string, string> => {
    const out = new Map<string, string>();
    for (const line of h2Section(source, section).split('\n')) {
      const cells = line
        .split(/(?<!\\)\|/)
        .slice(1, -1)
        .map(c => c.trim());
      const key = /^`(\w+)`$/.exec(cells[0] ?? '');
      if (key) out.set(key[1], cells[1] ?? '');
    }
    return out;
  };

  it('the pix3project.yaml table is the manifest: every key, its sub-keys and its values', async () => {
    const editorManifest = 'packages/editor-core/src/core/ProjectManifest.ts';
    const interfaces = manifestInterfaces(
      editorManifest,
      'ProjectManifest',
      'QualitySettings',
      'LocalizationSettings',
      'ProjectFontFace'
    );
    const rows = keyTable(text(PROJECT_FILES), '`pix3project.yaml`');
    const strip = (names: readonly string[]) => names.map(n => n.replace(/\?$/, ''));
    expect([...rows.keys()].sort()).toEqual(strip(interfaces.get('ProjectManifest') ?? []).sort());
    const braces = (cell: string): string[] =>
      (/`\[?\{ ([^}]+) \}\]?`/.exec(cell)?.[1] ?? '').split(',').map(part => part.trim());
    expect(braces(rows.get('quality') ?? '')).toEqual(interfaces.get('QualitySettings'));
    expect(braces(rows.get('localization') ?? '')).toEqual(interfaces.get('LocalizationSettings'));
    expect(braces(rows.get('fonts') ?? '')).toEqual(interfaces.get('ProjectFontFace'));
    const manifest = (await import(join(repoRootOfCheckout(), editorManifest))) as Record<
      string,
      readonly string[]
    >;
    const values = (cell: string): string[] => [...cell.matchAll(/`([a-z0-9]+)`/g)].map(m => m[1]);
    expect(values(rows.get('projectType') ?? '')).toEqual([...manifest.PROJECT_TYPES]);
    expect(values(rows.get('targetPlatform') ?? '')).toEqual([...manifest.TARGET_PLATFORMS]);
    expect(values(rows.get('textureFiltering') ?? '')).toEqual([
      ...manifest.TEXTURE_FILTERING_MODES,
    ]);
    expect(values(rows.get('ambientOcclusion') ?? '')).toEqual([...manifest.PROJECT_AO_MODES]);
    // Autoloads: the row's fields are the runtime's `AutoloadConfig`, and the recipe holds in a
    // build because the player hands the manifest's list to the runner (the editor's play mode
    // and `pix3 smoke` run the same runtime code).
    const autoloadFields = manifestInterfaces(
      'packages/runtime/src/core/ProjectManifest.ts',
      'AutoloadConfig'
    ).get('AutoloadConfig');
    expect(braces(rows.get('autoloads') ?? '').sort()).toEqual(strip(autoloadFields ?? []).sort());
    const player = readFileSync(
      join(repoRootOfCheckout(), 'packages/vite-plugin/player/index.ts'),
      'utf8'
    );
    expect(player).toMatch(/runner\.setAutoloads\(runtimeAutoloads, scriptRegistry\)/);
    expect(text(PROJECT_FILES)).toContain('this.scene.getAutoload(GameState)');
  });

  it("names a node's scene id `nodeId` (three.js owns `id`)", () => {
    const node = new runtime.NodeBase({ id: 'probe' });
    expect(node.nodeId).toBe('probe');
    expect(typeof node.id).toBe('number');
    for (const file of ['.claude/skills/pix3-scripts/SKILL.md', PROJECT_FILES]) {
      expect(text(file), file).toContain('`nodeId`');
    }
    // The node member lists say `nodeId`, not a bare `id`.
    for (const [file, content] of texts) {
      expect(content, file).not.toMatch(/`name`, `id`,/);
    }
  });

  it('names only pix3() options the plugin has', () => {
    const options = (
      manifestInterfaces('packages/vite-plugin/src/index.ts', 'Pix3Options').get('Pix3Options') ??
      []
    ).map(n => n.replace(/\?$/, ''));
    const named = [...texts.values()].flatMap(content =>
      [...content.matchAll(/pix3\(\{ (\w+):/g)].map(m => m[1])
    );
    expect(named.length).toBeGreaterThan(3);
    expect(named.filter(name => !options.includes(name))).toEqual([]);
  });

  it('says which nodes play a .pix3anim: the ones whose schema has animationResourcePath', () => {
    const playing = KNOWN_SCENE_NODE_TYPES.filter(type => {
      const format = getSceneNodeDiskFormat(type);
      return !!format && schemaForType(format).some(p => p.name === 'animationResourcePath');
    });
    expect(playing).toEqual(['AnimatedSprite2D']);
    const intro = text(PIX3ANIM).split('\n## ')[0];
    expect(intro).toContain('`AnimatedSprite2D`\nplays one');
    // … and `AnimatedSprite3D` takes its own `frames` list.
    const sprite3d = getSceneNodeDiskFormat('AnimatedSprite3D');
    expect(sprite3d).not.toBeNull();
    if (!sprite3d) return;
    expect(resolveSceneDiskKey(sprite3d, schemaForType(sprite3d), 'frames').kind).not.toBe(
      'unknown'
    );
    expect(intro).toMatch(/`AnimatedSprite3D` takes\s+its own `frames` list/);
  });

  it("the recipes' examples load clean in a starter: the extracted prefab twice, the bound flipbook, a locale", async () => {
    const template = listTemplates().find(t => t.id === '2d');
    if (!template) throw new Error('2d starter missing');
    const root = join(scratch, `starter-recipes-${++counter}`);
    createProject({ template, dir: root });
    const recipe = h2Section(text(PROJECT_FILES), 'Extract a branch into a prefab');
    const yamlBlocks = [...recipe.matchAll(/```yaml\n([\s\S]*?)```/g)].map(
      m => parse(m[1]) as Record<string, unknown>[]
    );
    expect(yamlBlocks).toHaveLength(2);
    const [[branch], [instance]] = yamlBlocks;
    // Steps 2–3: the branch is the prefab's one root, at the origin, without its layout block.
    const prefabRoot = structuredClone(branch) as {
      properties: Record<string, unknown>;
    } & Record<string, unknown>;
    expect(prefabRoot.properties.transform).toBeDefined();
    prefabRoot.properties.transform = { position: [0, 0], scale: [1, 1], rotation: 0 };
    delete prefabRoot.properties.layout;
    const prefabPath = /`(scenes\/prefabs\/\w+\.pix3scene)`/.exec(recipe)?.[1] ?? '';
    expect(instance.instance).toBe(`res://${prefabPath}`);
    mkdirSync(join(root, 'scenes/prefabs'), { recursive: true });
    writeFileSync(
      join(root, ...prefabPath.split('/')),
      stringify({ version: '1.0.0', root: [prefabRoot] })
    );
    // Step 6: a second copy, its inner label overridden as the recipe shows.
    const override = parse(/`(coin-count: \{[^`]+\})`/.exec(recipe)?.[1] ?? '') as Record<
      string,
      unknown
    >;
    const second = {
      ...instance,
      id: `${String(instance.id)}-2`,
      properties: { transform: { position: [780, 440] } },
      overrides: { byLocalId: override },
    };
    // The flipbook: the binding block of pix3anim.md, a .pix3anim and one frame.
    const bind = h2Section(text(PIX3ANIM), 'Create one and bind it');
    const [sprite] = parse(/```yaml\n([\s\S]*?)```/.exec(bind)?.[1] ?? '') as {
      properties: { animationResourcePath: string; currentClip: string };
    }[];
    const animPath = sprite.properties.animationResourcePath.replace('res://', '');
    const frame = `${animPath.slice(0, animPath.lastIndexOf('/'))}/${sprite.properties.currentClip}_0001.svg`;
    mkdirSync(join(root, ...frame.split('/').slice(0, -1)), { recursive: true });
    writeFileSync(
      join(root, ...frame.split('/')),
      '<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96"><circle cx="48" cy="48" r="40" fill="#f5c542"/></svg>\n'
    );
    writeFileSync(
      join(root, ...animPath.split('/')),
      JSON.stringify({
        version: '1.0.0',
        texturePath: '',
        clips: [
          { name: sprite.properties.currentClip, frames: [{ texturePath: `res://${frame}` }] },
        ],
      })
    );
    const mainPath = join(root, 'scenes/main.pix3scene');
    const main = parse(readFileSync(mainPath, 'utf8')) as {
      root: { children: unknown[] }[];
    };
    main.root[0].children.push(instance, second, sprite);
    writeFileSync(mainPath, stringify(main));
    // The locale table of the recipe, read the way the runtime reads one.
    const locales = h2Section(text(PROJECT_FILES), 'Add or remove a locale');
    const table = /```json\n([\s\S]*?)```/.exec(locales)?.[1] ?? '';
    const parsedTable = JSON.parse(table) as { $meta: { locale: string } };
    const localization = new runtime.LocalizationService();
    localization.configure({ defaultLocale: parsedTable.$meta.locale });
    localization.attachResources({
      readText: async () => table,
    } as unknown as runtime.ResourceManager);
    await localization.setLocale(parsedTable.$meta.locale);
    expect(localization.tr('menu.play')).toBe('Spielen');
    // The script API the recipe lists is the service's.
    const api =
      /`this\.scene\.localization`: ([^;]+);/.exec(locales.replace(/\n/g, ' '))?.[1] ?? '';
    const members = [...api.matchAll(/`(\w+)(?:\(|`)/g)].map(m => m[1]);
    expect(members.length).toBeGreaterThan(6);
    for (const member of members) expect(member in localization, member).toBe(true);

    const report = await validateProject({ projectRoot: root, hydrate: true });
    const problems = report.diagnostics
      .filter(d => d.severity === 'error')
      .map(d => `${d.file}: ${d.code} ${d.message}`);
    expect(report.level2.state).toBe('ran');
    expect(problems).toEqual([]);

    // Step 4's id rule, by the real loader: the first copy keeps the prefab's inner ids, the
    // second gets `-1`; each copy's inner node is found by name through its instance.
    const disk = new DiskResourceManager(root);
    const registry = new runtime.ScriptRegistry();
    const uninstall = installCanvasOnlyDocument();
    try {
      const loader = new runtime.SceneLoader(new NodeAssetLoader(disk), registry, disk);
      const graph = await loader.parseScene(readFileSync(mainPath, 'utf8'), {
        filePath: 'res://scenes/main.pix3scene',
      });
      const first = graph.nodeMap.get(String(instance.id));
      const copy = graph.nodeMap.get(second.id);
      expect(first?.findById('coin-count')).toBeTruthy();
      expect(copy?.findById('coin-count')).toBeNull();
      expect(copy?.findById('coin-count-1')).toBeTruthy();
      const label = copy?.findByName('Coin Count') as { label?: string } | null;
      expect(label?.label).toBe('10');
      expect((first?.findByName('Coin Count') as { label?: string } | null)?.label).toBe('0');
    } finally {
      uninstall();
    }
  }, 120_000);
});

// --- pix3 kit behaviour ------------------------------------------------------------------------

const sha256 = (path: string): string =>
  createHash('sha256').update(readFileSync(path)).digest('hex');

let counter = 0;
const freshRecipe = (withKit: boolean): string => {
  const template = listTemplates(CORPUS_ROOT).find(t => t.id === 'recipe-tapper-2d');
  if (!template) throw new Error('recipe-tapper-2d missing');
  const dir = join(scratch, `p${++counter}`);
  createProject({
    template,
    dir,
    postCreateSteps: withKit ? [agentKitStep(kit, ensureRuntimeTypes())] : [],
  });
  return dir;
};

describe('pix3 kit', () => {
  it('installs everything into a fresh project', () => {
    const root = freshRecipe(true);
    for (const file of kit.manifest.files) {
      expect(readFileSync(join(root, file), 'utf8')).toBe(text(file));
    }
    expect(readFileSync(join(root, 'tsconfig.json'), 'utf8')).toBe(
      '{ "extends": "./.pix3/tsconfig.check.json" }\n'
    );
    expect(existsSync(join(root, '.pix3/types/@pix3/runtime/index.d.ts'))).toBe(true);
    expect(existsSync(join(root, '.pix3/types/@types/three/index.d.ts'))).toBe(true);
    expect(readFileSync(join(root, '.gitignore'), 'utf8')).toMatch(
      /^\.pix3\/\*\n!\.pix3\/kit-manifest\.json\n!\.pix3\/template\.json$/m
    );
    // The agent's MCP config is `pix3 agent-setup`, not the kit.
    expect(existsSync(join(root, '.mcp.json'))).toBe(false);
    const manifest = parse(readFileSync(join(root, 'pix3project.yaml'), 'utf8')) as {
      metadata: { agentKit: { version: string; files: string[] }; templateId: string };
    };
    expect(manifest.metadata.templateId).toBe('recipe-tapper-2d');
    expect(manifest.metadata.agentKit.version).toBe(CLI_VERSION);
    expect(manifest.metadata.agentKit.files).toEqual(
      expect.arrayContaining(['AGENTS.md', 'CLAUDE.md', 'tsconfig.json'])
    );
    const owned = readProjectKitManifest(root);
    expect(owned?.files['AGENTS.md']).toBe(sha256(join(root, 'AGENTS.md')));
  });

  it('a starter (npm create pix3) keeps its own tsconfig.json and gets no .pix3/types', () => {
    for (const id of ['2d', '3d', 'story']) {
      const template = listTemplates().find(t => t.id === id);
      if (!template) throw new Error(`${id} missing`);
      const root = join(scratch, `starter-${id}-${++counter}`);
      createProject({
        template,
        dir: root,
        postCreateSteps: [agentKitStep(kit, ensureRuntimeTypes())],
      });
      for (const file of kit.manifest.files) {
        if (file === 'tsconfig.json') continue;
        expect(readFileSync(join(root, file), 'utf8')).toBe(text(file));
      }
      const tsconfig = readFileSync(join(root, 'tsconfig.json'), 'utf8');
      expect(tsconfig).toContain('"moduleResolution": "bundler"');
      expect(tsconfig).not.toContain('.pix3/tsconfig.check.json');
      expect(existsSync(join(root, '.pix3/types'))).toBe(false);
      // The template's .gitignore already covers .pix3/: not appended twice.
      expect(readFileSync(join(root, '.gitignore'), 'utf8').match(/^\.pix3\/\*$/gm)).toHaveLength(
        1
      );
    }
  });

  it("keeps a project's own AGENTS.md and CLAUDE.md, and says what to link", () => {
    const root = freshRecipe(false);
    writeFileSync(join(root, 'AGENTS.md'), '# Our rules\n');
    writeFileSync(join(root, 'CLAUDE.md'), '# Claude notes\n');
    writeFileSync(join(root, '.gitignore'), 'node_modules/\n');
    const report = installKit(root, kit, { runtimeTypes: ensureRuntimeTypes() });
    expect(readFileSync(join(root, 'AGENTS.md'), 'utf8')).toBe('# Our rules\n');
    expect(readFileSync(join(root, 'CLAUDE.md'), 'utf8')).toBe('# Claude notes\n');
    const alt = readFileSync(join(root, AGENTS_ALT_FILE), 'utf8');
    expect(alt).toBe(withAltAgentsHeader(text('AGENTS.md')));
    // The TODO survives in the file itself, not only in the one-time report.
    expect(alt.split('\n')[0]).toBe(text('AGENTS.md').split('\n')[0]);
    expect(alt).toContain(PRECEDENCE_SENTENCE);
    expect(alt).toContain('See AGENTS.pix3.md for the Pix3 engine rules.');
    expect(readFileSync(join(root, '.gitignore'), 'utf8')).toMatch(
      /^node_modules\/\n[\s\S]*^\.pix3\/\*$/m
    );
    expect(report.instructions.join('\n')).toContain('AGENTS.pix3.md');
    expect(report.instructions.join('\n')).toContain('@AGENTS.pix3.md');
    expect(report.instructions.join('\n')).toContain(PRECEDENCE_SENTENCE);

    // Repeated on every run until the project's AGENTS.md links ours, then quiet.
    const again = installKit(root, kit, { runtimeTypes: ensureRuntimeTypes() });
    expect(again.instructions.join('\n')).toContain(PRECEDENCE_SENTENCE);
    expect(again.files.find(f => f.path === AGENTS_ALT_FILE)?.action).toBe('unchanged');
    writeFileSync(
      join(root, 'AGENTS.md'),
      '# Our rules\n\nSee AGENTS.pix3.md for the Pix3 engine rules.\n'
    );
    const linked = installKit(root, kit, { runtimeTypes: ensureRuntimeTypes() });
    expect(linked.instructions.join('\n')).not.toContain(PRECEDENCE_SENTENCE);
    writeFileSync(join(root, 'AGENTS.md'), '# Our rules\n');

    // Without a CLAUDE.md of its own, ours imports both.
    rmSync(join(root, 'CLAUDE.md'));
    installKit(root, kit, { runtimeTypes: ensureRuntimeTypes() });
    expect(readFileSync(join(root, 'CLAUDE.md'), 'utf8')).toBe('@AGENTS.md\n@AGENTS.pix3.md\n');
  });

  it('--update replaces kit files the user did not touch and skips the ones they edited', () => {
    const root = freshRecipe(true);
    const edited = '.claude/skills/pix3-nodes/SKILL.md';
    writeFileSync(join(root, edited), `${text(edited)}\nOur own note.\n`);

    // A newer kit: every template gains a line.
    const src = join(scratch, `kit-src-${++counter}`);
    cpSync(kitSrcDir(), src, { recursive: true });
    const walk = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap(entry =>
        entry.isDirectory() ? walk(join(dir, entry.name)) : [join(dir, entry.name)]
      );
    for (const file of walk(src)) writeFileSync(file, `${readFileSync(file, 'utf8')}\nNEW LINE\n`);
    const newer = buildKit(join(scratch, `kit-${counter}`), src);

    const plain = installKit(root, newer, { runtimeTypes: ensureRuntimeTypes() });
    expect(plain.files.find(f => f.path === 'AGENTS.md')?.action).toBe('outdated');
    expect(readFileSync(join(root, 'AGENTS.md'), 'utf8')).toBe(text('AGENTS.md'));

    const update = installKit(root, newer, { update: true, runtimeTypes: ensureRuntimeTypes() });
    const action = (path: string) => update.files.find(f => f.path === path)?.action;
    expect(action('AGENTS.md')).toBe('updated');
    expect(action('.claude/skills/pix3-verify/SKILL.md')).toBe('updated');
    expect(action(edited)).toBe('skipped-edited');
    expect(readFileSync(join(root, 'AGENTS.md'), 'utf8')).toContain('NEW LINE');
    expect(readFileSync(join(root, edited), 'utf8')).toContain('Our own note.');
    expect(readFileSync(join(root, edited), 'utf8')).not.toContain('NEW LINE');
    // The edited file keeps its old ownership hash, so it stays "edited" on the next update too.
    const owned = readProjectKitManifest(root);
    expect(owned?.files[edited]).not.toBe(sha256(join(root, edited)));
    expect(existsSync(join(root, KIT_PROJECT_MANIFEST))).toBe(true);
    // Builds a whole kit from a copied kit-src and installs it twice: over 5 s on a Windows runner.
  }, 60_000);

  it('--update adds the Codex pointers to a project whose kit had none, and keeps an edited one', () => {
    const root = freshRecipe(true);
    const pointers = kit.manifest.files.filter(f => f.startsWith('.agents/'));
    rmSync(join(root, '.agents'), { recursive: true });
    const record = join(root, KIT_PROJECT_MANIFEST);
    const before = JSON.parse(readFileSync(record, 'utf8')) as { files: Record<string, string> };
    for (const file of pointers) delete before.files[file];
    writeFileSync(record, JSON.stringify(before));

    const update = (): Map<string, string> =>
      new Map(
        installKit(root, kit, { update: true, runtimeTypes: ensureRuntimeTypes() }).files.map(f => [
          f.path,
          f.action,
        ])
      );
    const first = update();
    for (const file of pointers) {
      expect(first.get(file), file).toBe('written');
      expect(readFileSync(join(root, file), 'utf8')).toBe(text(file));
    }
    expect(Object.keys(readProjectKitManifest(root)?.files ?? {})).toEqual(
      expect.arrayContaining(pointers)
    );
    writeFileSync(join(root, pointers[0]), 'ours\n');
    const second = update();
    expect(second.get(pointers[0])).toBe('skipped-edited');
    expect(second.get(pointers[1])).toBe('unchanged');
  });

  it.each([
    ['.agents', '.claude'],
    ['.claude', '.agents'],
  ])('writes the skills and no pointers where %s/skills is a link to %s/skills', (link, real) => {
    const root = freshRecipe(false);
    mkdirSync(join(root, real, 'skills'), { recursive: true });
    mkdirSync(join(root, link));
    // 'junction': a directory link Windows makes without special rights.
    symlinkSync(join(root, real, 'skills'), join(root, link, 'skills'), 'junction');
    const skills = kit.manifest.files.filter(f => f.startsWith('.claude/'));
    for (const action of ['written', 'unchanged']) {
      const report = installKit(root, kit, { update: true, runtimeTypes: ensureRuntimeTypes() });
      const outcomes = new Map(report.files.map(f => [f.path, f.action]));
      for (const file of skills) {
        expect(outcomes.get(file), file).toBe(action);
        expect(readFileSync(join(root, file), 'utf8'), file).toBe(text(file));
      }
      const paths = [...outcomes.keys(), ...Object.keys(readProjectKitManifest(root)?.files ?? {})];
      expect(paths.filter(f => f.startsWith('.agents/'))).toEqual([]);
    }
  });

  it("a bot policy in a starter type-checks under pix3 check with the kit's declarations", async () => {
    const template = listTemplates().find(t => t.id === '2d');
    if (!template) throw new Error('2d missing');
    const root = join(scratch, `starter-bots-${++counter}`);
    createProject({
      template,
      dir: root,
      postCreateSteps: [agentKitStep(kit, ensureRuntimeTypes())],
    });
    // Keep the starter's compiler options, but check only the bot contract here. The game's
    // entry and vite.config.ts import the plugin's dist/, which a fresh checkout has not built
    // yet; the packed-project release check covers those imports against the shipped packages.
    const tsconfigPath = join(root, 'tsconfig.json');
    const tsconfig = JSON.parse(readFileSync(tsconfigPath, 'utf8')) as Record<string, unknown>;
    writeFileSync(tsconfigPath, JSON.stringify({ ...tsconfig, include: ['design/tests'] }));
    // `pix3 check` also checks the Node side (tsconfig.node.json: vite.config.ts, the same import).
    rmSync(join(root, 'tsconfig.node.json'));
    symlinkSync(join(repoRootOfCheckout(), 'node_modules'), join(root, 'node_modules'), 'dir');
    writeFileSync(
      join(root, 'design/tests/bots/dodge.ts'),
      [
        'export default {',
        "  name: 'dodge',",
        '  tick(bot) {',
        "    const hero = bot.nodes('Hero')[0];",
        "    if (hero && hero.position.x < 0) bot.press('ArrowRight', 2);",
        "    bot.axis('move', bot.frame % 2 ? 1 : -1);",
        "    if (bot.frame > 30) bot.done(true, 'survived 30 ticks');",
        '  },',
        '} satisfies BotPolicy;',
        '',
      ].join('\n')
    );
    const run = () =>
      checkProject(root, {
        hydrate: false,
        offline: true,
        validate: options => validateProject(options),
      });
    const report = await run();
    expect(report.typecheck).toMatchObject({ mode: 'project', tsconfig: 'tsconfig.json' });
    expect(report.diagnostics.filter(d => d.code === 'E_TYPE')).toEqual([]);
    // The kit's screen list (`pix3 play --screens`) type-checks against ScreenState as shipped.
    expect(report.files.map(f => f.file)).toEqual(
      expect.arrayContaining(['design/tests/bots/dodge.ts', 'design/tests/screens.ts'])
    );

    // A call the harness does not have is a type error at the policy, not a silent no-op.
    writeFileSync(
      join(root, 'design/tests/bots/typo.ts'),
      'export default { tick(bot) { bot.fly(); } } satisfies BotPolicy;\n'
    );
    const typo = (await run()).diagnostics.filter(d => d.code === 'E_TYPE');
    expect(typo).toEqual([expect.objectContaining({ file: 'design/tests/bots/typo.ts', line: 1 })]);
    expect(typo[0].message).toContain("'fly'");
  }, 120_000);

  it("a starter's Node tests reject syntax Node cannot strip, as node itself does (core-tests/game9)", async () => {
    // `node design/tests/x.node.ts` runs by type stripping: a parameter property or an enum in the
    // rules module it imports throws there, while pix3 check passed it.
    const template = listTemplates().find(t => t.id === '2d');
    if (!template) throw new Error('2d missing');
    const root = join(scratch, `starter-node-${++counter}`);
    createProject({
      template,
      dir: root,
      postCreateSteps: [agentKitStep(kit, ensureRuntimeTypes())],
    });
    const nodeConfigPath = join(root, 'tsconfig.node.json');
    const nodeConfig = JSON.parse(readFileSync(nodeConfigPath, 'utf8')) as {
      compilerOptions: Record<string, unknown>;
    };
    expect(nodeConfig.compilerOptions.erasableSyntaxOnly).toBe(true);
    // As above: check only the files under test (vite.config.ts needs the plugin's dist/).
    writeFileSync(
      nodeConfigPath,
      JSON.stringify({ ...nodeConfig, include: ['design/tests/**/*.node.ts'] })
    );
    const appConfigPath = join(root, 'tsconfig.json');
    const appConfig = JSON.parse(readFileSync(appConfigPath, 'utf8')) as Record<string, unknown>;
    writeFileSync(appConfigPath, JSON.stringify({ ...appConfig, include: ['scripts'] }));
    symlinkSync(join(repoRootOfCheckout(), 'node_modules'), join(root, 'node_modules'), 'dir');
    mkdirSync(join(root, 'scripts'), { recursive: true });
    writeFileSync(
      join(root, 'scripts/rules.ts'),
      'export class Board {\n  constructor(readonly size: number) {}\n}\n'
    );
    writeFileSync(
      join(root, 'design/tests/rules.node.ts'),
      "import { Board } from '../../scripts/rules.ts';\nconsole.log(new Board(8).size);\n"
    );
    const report = await checkProject(root, {
      hydrate: false,
      offline: true,
      validate: options => validateProject(options),
    });
    const errors = report.diagnostics.filter(d => d.code === 'E_TYPE');
    expect(errors).toEqual([expect.objectContaining({ file: 'scripts/rules.ts', line: 2 })]);
    expect(errors[0].message).toContain('erasableSyntaxOnly');
  }, 120_000);

  it('the TypeScript examples in the kit type-check against the shipped runtime types', async () => {
    const root = freshRecipe(true);
    const blocks: { file: string; code: string }[] = [];
    for (const file of ['AGENTS.md', '.claude/skills/pix3-scripts/SKILL.md']) {
      for (const match of text(file).matchAll(/^```ts\n([\s\S]*?)^```/gm)) {
        if (/^import /m.test(match[1])) blocks.push({ file, code: match[1] });
      }
    }
    expect(blocks.length).toBeGreaterThanOrEqual(2);
    blocks.forEach((block, index) => {
      // Each example is a module of its own; rename its class so two examples do not collide.
      const name = /export class (\w+)/.exec(block.code)?.[1] ?? 'Example';
      const code = block.code.replace(new RegExp(`\\b${name}\\b`, 'g'), `${name}Example${index}`);
      writeFileSync(join(root, 'scripts', `KitExample${index}.ts`), code);
    });
    const report = await checkProject(root, {
      hydrate: false,
      offline: false,
      validate: options => validateProject(options),
    });
    expect(report.diagnostics.filter(d => d.code === 'E_TYPE')).toEqual([]);
    expect(report.typecheck.files).toBeGreaterThan(blocks.length);
    // The `files` entry shape the verify skill documents (`{ file, sha256 }`).
    expect(report.files.length).toBeGreaterThan(0);
    expect(Object.keys(report.files[0]).sort()).toEqual(['file', 'sha256']);
  }, 60_000);

  const deepCore = join(repoRootOfCheckout(), '..', 'DeepCore');
  it.skipIf(!existsSync(join(deepCore, 'pix3project.yaml')))(
    'DeepCore copy: kit leaves its AGENTS.md and tsconfig.json alone, then check runs its tsconfig',
    async () => {
      const copy = join(scratch, 'DeepCore');
      cpSync(deepCore, copy, {
        recursive: true,
        filter: source => {
          const rel = relative(deepCore, source).split(sep)[0];
          return rel !== '.git' && rel !== 'node_modules';
        },
      });
      const agentsBefore = sha256(join(copy, 'AGENTS.md'));
      const tsconfigBefore = sha256(join(copy, 'tsconfig.json'));
      // `update`: the checkout's kit may be from an older CLI; without it the recorded version stays
      // the old one (by design) and the version assertion below would depend on DeepCore's state.
      const report = installKit(copy, kit, { update: true });
      expect(report.types).toBe('own-tsconfig');
      expect(sha256(join(copy, 'AGENTS.md'))).toBe(agentsBefore);
      expect(sha256(join(copy, 'tsconfig.json'))).toBe(tsconfigBefore);
      expect(existsSync(join(copy, AGENTS_ALT_FILE))).toBe(true);
      expect(existsSync(join(copy, '.pix3', 'types'))).toBe(false);
      const manifest = parse(readFileSync(join(copy, 'pix3project.yaml'), 'utf8')) as {
        metadata: Record<string, unknown>;
      };
      expect(manifest.metadata.pix3Hybrid).toBeDefined(); // kept
      expect((manifest.metadata.agentKit as { version: string }).version).toBe(CLI_VERSION);

      const checked = await checkProject(copy, {
        hydrate: false,
        offline: true,
        validate: options => validateProject(options),
      });
      expect(checked.typecheck.mode).toBe('project');
      expect(checked.typecheck.tsconfig).toBe('tsconfig.json');
      // The copy has no node_modules: one E_DEPENDENCIES_MISSING instead of a tsc cascade of
      // "Cannot find module" errors (the trial run saw ~250 of them).
      expect(checked.typecheck.typescript).toBeNull();
      expect(checked.typecheck.skipped).toContain('npm install');
      const errors = checked.diagnostics.filter(d => d.severity === 'error');
      expect(errors.filter(d => d.code === 'E_TYPE')).toEqual([]);
      expect(errors.filter(d => d.code === 'E_DEPENDENCIES_MISSING')).toHaveLength(1);
      expect(checked.kit.upToDate).toBe(true);
    },
    120_000
  );
});
