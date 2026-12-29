import { registerBuiltInScripts, ScriptRegistry } from '@pix3/runtime';

import {
  isArtNote,
  namedResources,
  namesFile,
  NOT_A_SOURCE,
  resMentions,
  resTree,
  type ResTree,
} from '../../../vite-plugin/src/build/res-paths.ts';
import { compareDiagnostics, diagnostic, type Diagnostic } from './diagnostics.ts';
import {
  checkSceneLevel1,
  PrefabCache,
  type Level1Environment,
  type SceneCheckResult,
} from './level1.ts';
import {
  BARE_SCRIPT_IMPORTS,
  hydrateScene,
  loadUserScripts,
  type ScriptImportMap,
} from './level2.ts';
import {
  isPrefabPath,
  ProjectFiles,
  readManifestInfo,
  sha256OfFile,
  toProjectPath,
} from './project.ts';
import {
  ANIMATION_EXTENSION,
  checkAnimationFile,
  checkLabelKeys,
  checkLineKeys,
  checkSpeakers,
  checkLocaleParity,
  checkLocaleTables,
  checkScriptKeys,
  checkSpriteKeys,
} from './resource-files.ts';
import { resolveLocalization } from './localization-plan.ts';
import { scanUserScripts } from './user-scripts.ts';
import { checkAutoloads, checkAutoloadTypes } from './autoloads.ts';
import { checkManifestExport } from './manifest-export.ts';
import { checkStorageNamespace } from './storage-namespace.ts';
import type { ParsedYaml } from './yaml-doc.ts';
import { checkCutscenes } from './cutscenes.ts';
import { checkDialogues } from './dialogues.ts';
import { checkPixels } from './pixels.ts';

export interface ValidateOptions {
  /** Project folder (the one holding `pix3project.yaml`, or any folder `res://` is relative to). */
  readonly projectRoot: string;
  /** Project-relative scene paths; every `.pix3scene` and `.prefab` in the project when omitted. */
  readonly files?: readonly string[];
  /** Level 2 (real loader + compiled scripts). Default true. */
  readonly hydrate?: boolean;
  /** How compiled user scripts import the runtime; bare specifiers by default. */
  readonly scriptImports?: ScriptImportMap;
  /** Resolved `esbuild` module URL for level 2 (default: resolve `esbuild` from here). */
  readonly esbuildSpecifier?: string;
  /** The pixel warnings of the PNGs the scenes and `.pix3anim` files use. Default true. */
  readonly pixels?: boolean;
}

export interface ValidatedFile {
  readonly file: string;
  /** Of the exact bytes validated — what `pix3 ack` / `expect` take. */
  readonly sha256: string;
}

export type Level2Status =
  | {
      readonly state: 'ran';
      readonly filesHydrated: number;
      readonly filesSkipped: number;
      /** Of `filesSkipped`: scenes with `user:` components left out because the scripts failed to load. */
      readonly filesSkippedForScripts?: number;
    }
  | { readonly state: 'disabled' }
  | { readonly state: 'skipped'; readonly reason: string };

export interface ValidateReport {
  readonly projectRoot: string;
  readonly files: readonly ValidatedFile[];
  readonly diagnostics: readonly Diagnostic[];
  readonly errorCount: number;
  readonly warningCount: number;
  readonly level2: Level2Status;
  /** Plain-language caveats about what was not checked. */
  readonly notes: readonly string[];
}

export const USER_PROPERTIES_NOT_CHECKED = '(user: component properties not checked)';

/** Text files that can reference an asset by path. */
const REFERENCING_EXTENSIONS = [
  '.pix3scene',
  '.prefab',
  '.ts',
  '.js',
  '.json',
  '.pix3anim',
  '.atlas',
  '.yaml',
  '.yml',
  '.html',
  '.css',
];

const ASSET_DIRECTORIES = ['sprites/', 'audio/'];

/**
 * `res://` literals in project scripts that name no file. The build ships the files a script
 * names, so a typo — or a list written as one string the scan cannot split — leaves the asset out
 * of `dist` while check and smoke stay green (a board of white squares in the built game). A path
 * the script goes on building (`res://sprites/${name}.svg`, `'res://sprites/' + name`) is not
 * checked: the build ships its directory.
 */
const scriptMissingResources = (project: ProjectFiles, { directories }: ResTree): Diagnostic[] => {
  const out: Diagnostic[] = [];
  for (const file of project.files) {
    if (!/^(scripts|src)\/.*\.[cm]?[jt]s$/.test(file) || NOT_A_SOURCE.test(file)) continue;
    let text: string;
    try {
      text = project.readText(file);
    } catch {
      continue;
    }
    for (const mention of resMentions(text)) {
      const { path, start } = mention;
      const target = namesFile(mention) ? toProjectPath(`res://${path}`) : null;
      if (!target || project.has(target) || directories.has(target)) continue;
      const line = text.slice(0, start).split('\n').length;
      const caseMatch = project.files.find(f => f.toLowerCase() === target.toLowerCase());
      out.push(
        diagnostic({
          code: 'W_SCRIPT_MISSING_RESOURCE',
          file,
          line,
          message: `res://${path} does not exist — the build will not ship it.`,
          fix: caseMatch
            ? `the file is res://${caseMatch} (case differs)`
            : 'fix the path; write each path as its own string (the build ships the files the scripts name)',
        })
      );
    }
  }
  return out;
};

const unusedAssets = (
  project: ProjectFiles,
  tree: ResTree,
  sceneReferences: ReadonlySet<string>
): Diagnostic[] => {
  const texts = project.files
    .filter(file => REFERENCING_EXTENSIONS.some(ext => file.endsWith(ext)))
    .map(file => {
      try {
        return { file, text: project.readText(file) };
      } catch {
        return { file, text: '' };
      }
    });
  // `res://sprites/gem-${kind}.svg`, `'res://sprites/gem-' + kind`, `'res://sprites'` in a script:
  // the build ships the whole directory, so its files are used.
  const usedDirs = new Set<string>();
  for (const { file, text } of texts) {
    if (NOT_A_SOURCE.test(file)) continue;
    for (const path of namedResources(text, tree).paths) {
      if (tree.directories.has(path)) usedDirs.add(`${path}/`);
    }
  }
  const out: Diagnostic[] = [];
  for (const asset of project.files) {
    if (!ASSET_DIRECTORIES.some(dir => asset.startsWith(dir))) continue;
    if ([...usedDirs].some(dir => asset.startsWith(dir))) continue;
    const base = asset.slice(asset.lastIndexOf('/') + 1);
    if (base.startsWith('.') || REFERENCING_EXTENSIONS.some(ext => asset.endsWith(ext))) continue;
    // Documentation, not an unused asset; the build does not ship it either.
    if (isArtNote(asset)) continue;
    if (sceneReferences.has(asset)) continue;
    const dir = asset.slice(0, asset.lastIndexOf('/') + 1);
    const referenced = texts.some(
      ({ file, text }) =>
        file !== asset &&
        (text.includes(asset) ||
          // atlases, animations and kit manifests name their pages relative to themselves
          (file.startsWith(dir) &&
            file.slice(dir.length).indexOf('/') === -1 &&
            text.includes(base)))
    );
    if (!referenced) {
      out.push(
        diagnostic({
          code: 'W_UNUSED_ASSET',
          file: asset,
          message: `${asset} is not referenced by any scene, script or resource file.`,
          fix: 'use it, or delete it to keep exports small',
        })
      );
    }
  }
  return out;
};

/** Validate scenes of one project. Never throws for problems in the project; returns them. */
export const validateProject = async (options: ValidateOptions): Promise<ValidateReport> => {
  const project = new ProjectFiles(options.projectRoot);
  const registry = new ScriptRegistry();
  // `registerBuiltInScripts` announces itself through console.log; not output of ours.
  const log = console.log;
  console.log = () => {};
  try {
    registerBuiltInScripts(registry);
  } finally {
    console.log = log;
  }
  const tree = resTree(project.files);
  const env: Level1Environment = {
    project,
    tree,
    registry,
    userScripts: scanUserScripts(project),
    prefabs: new PrefabCache(project),
  };
  const wholeProject = options.files === undefined;
  const targets = [...(options.files ?? project.scenes())].sort();
  const diagnostics: Diagnostic[] = [];
  const files: ValidatedFile[] = [];
  const results = new Map<string, SceneCheckResult>();
  const texts = new Map<string, string>();

  for (const file of targets) {
    if (!project.has(file)) {
      diagnostics.push(diagnostic({ code: 'E_SHAPE', file, message: `${file} does not exist.` }));
      continue;
    }
    const text = project.readText(file);
    texts.set(file, text);
    // Of the raw bytes (a BOM or invalid UTF-8 must not make two reads of one file differ).
    files.push({ file, sha256: sha256OfFile(project, file) });
    const result = checkSceneLevel1(env, file, text);
    results.set(file, result);
    diagnostics.push(...result.diagnostics);
  }

  if (wholeProject) {
    const references = new Set<string>();
    for (const result of results.values()) for (const ref of result.references) references.add(ref);
    diagnostics.push(...unusedAssets(project, tree, references));
    diagnostics.push(...scriptMissingResources(project, tree));
  }

  // What the scenes reach through other files: the frames of a `.pix3anim` (every one in the
  // project on a whole-project run, else those the validated scenes name) and the locale tables.
  const animations = new Set<string>(
    wholeProject ? project.files.filter(file => file.endsWith(ANIMATION_EXTENSION)) : []
  );
  for (const result of results.values()) {
    for (const ref of result.references) {
      if (ref.endsWith(ANIMATION_EXTENSION) && project.has(ref)) animations.add(ref);
    }
  }
  for (const file of [...animations].sort()) diagnostics.push(...checkAnimationFile(project, file));
  if (options.pixels !== false) {
    const sceneImages = new Map<string, string[]>();
    for (const [scene, result] of results) {
      for (const ref of result.references)
        sceneImages.set(ref, [...(sceneImages.get(ref) ?? []), scene]);
    }
    diagnostics.push(...checkPixels(project, sceneImages, [...animations].sort()));
  }
  const localization = resolveLocalization(project);
  const tables = localization ? checkLocaleTables(project, localization) : null;
  const parsedScenes = new Map<string, ParsedYaml>();
  for (const [file, { parsed }] of results) if (parsed) parsedScenes.set(file, parsed);
  const cutscenes = checkCutscenes(
    project,
    env.prefabs,
    localization,
    tables?.tables ?? new Map(),
    parsedScenes
  );
  // Files of their own that name clips of any scene: on whole-project runs, as the tables.
  const dialogues = wholeProject
    ? checkDialogues(project, cutscenes.clipNames)
    : { diagnostics: [], lineKeys: [], speakers: [] };
  diagnostics.push(...cutscenes.diagnostics, ...dialogues.diagnostics);
  if (localization && tables) {
    // The tables themselves (with the images their `sprites` name) and the keys the scripts pass
    // on whole-project runs (as W_UNUSED_ASSET); the keys of the scenes checked on every run.
    if (wholeProject) {
      diagnostics.push(...tables.diagnostics);
      diagnostics.push(...checkLocaleParity(project, localization, tables.tables));
      diagnostics.push(...checkScriptKeys(project, localization, tables.tables));
    }
    const all = [...results.values()];
    const labelKeys = all.flatMap(result => result.labelKeys);
    diagnostics.push(...checkLabelKeys(localization, tables.tables, labelKeys));
    diagnostics.push(
      ...checkLineKeys(
        localization,
        tables.tables,
        [...cutscenes.lineKeys, ...dialogues.lineKeys],
        wholeProject
      ),
      ...checkSpeakers(localization, tables.tables, [...cutscenes.speakers, ...dialogues.speakers])
    );
    const spriteKeys = all.flatMap(result => result.spriteKeys);
    diagnostics.push(...checkSpriteKeys(localization, tables.tables, spriteKeys));
  }

  // `pix3project.yaml` `autoloads:` — project-level, checked on every run.
  const autoloadDiagnostics = checkAutoloads(project);
  diagnostics.push(...autoloadDiagnostics);
  diagnostics.push(...checkManifestExport(project));
  diagnostics.push(...checkStorageNamespace(project));

  const usesUserComponents = [...results.values()].some(result => result.usesUserComponents);
  const notes: string[] = [];
  let level2: Level2Status;

  if (options.hydrate === false) {
    level2 = { state: 'disabled' };
    if (usesUserComponents)
      notes.push(
        `Scenes not loaded as the game loads them (--no-hydrate) ${USER_PROPERTIES_NOT_CHECKED}.`
      );
  } else {
    const cleanFiles = targets.filter(file => {
      const result = results.get(file);
      return result?.parsed && !result.diagnostics.some(d => d.severity === 'error');
    });
    const scripts = await loadUserScripts(
      project,
      env.userScripts.entries,
      registry,
      options.scriptImports ?? BARE_SCRIPT_IMPORTS,
      options.esbuildSpecifier
    );
    let userSchemasAvailable = true;
    let skipUserScenes = false;
    if (scripts.status === 'unavailable') {
      userSchemasAvailable = false;
      skipUserScenes = true;
      diagnostics.push(
        diagnostic({
          code: 'W_HYDRATE_SKIPPED',
          file: 'scripts',
          message: `Scenes with user: components not loaded as the game loads them: ${scripts.reason} ${USER_PROPERTIES_NOT_CHECKED}.`,
          fix: 'npm install esbuild next to @pix3/cli, or run with --no-hydrate',
        })
      );
    } else if (scripts.status === 'failed') {
      userSchemasAvailable = false;
      skipUserScenes = true;
      diagnostics.push(...scripts.diagnostics);
    }
    if (scripts.status === 'loaded') {
      // An entry level 1 already reported is not reported twice.
      const entryOf = (path: string | undefined): string => (path ?? '').split('.')[0];
      const reported = new Set(autoloadDiagnostics.map(d => entryOf(d.path)));
      diagnostics.push(
        ...checkAutoloadTypes(project, registry).filter(d => !reported.has(entryOf(d.path)))
      );
    }
    const prefabTargets = new Set<string>();
    for (const scene of project.scenes()) {
      for (const target of env.prefabs.instanceTargets(scene)) prefabTargets.add(target);
    }
    const { targetPlatform } = readManifestInfo(project);
    let hydrated = 0;
    let skippedForScripts = 0;
    for (const file of cleanFiles) {
      const result = results.get(file);
      if (!result?.parsed) continue;
      if (skipUserScenes && result.usesUserComponents) {
        skippedForScripts += 1;
        continue;
      }
      diagnostics.push(
        ...(await hydrateScene({
          env,
          registry,
          file,
          text: texts.get(file) ?? '',
          parsed: result.parsed,
          targetPlatform,
          // A prefab is only ever instanced (or spawned): no camera or light of its own to want.
          // Instanced by a scene, or in a prefab folder (spawned from a script only).
          isPrefab: prefabTargets.has(file) || isPrefabPath(file),
          checkUserConfig: userSchemasAvailable,
        }))
      );
      hydrated += 1;
    }
    level2 = {
      state: 'ran',
      filesHydrated: hydrated,
      filesSkipped: targets.length - hydrated,
      ...(skippedForScripts > 0 ? { filesSkippedForScripts: skippedForScripts } : {}),
    };
    if (targets.length - hydrated > 0) {
      notes.push(
        `${targets.length - hydrated} of ${targets.length} scene file(s) were not loaded as the game loads them: that runs only on files with no structural errors${skipUserScenes ? ' and, while scripts cannot be loaded, without user: components' : ''}.`
      );
    }
    if (scripts.status === 'failed' && skippedForScripts > 0) {
      // Explicit, because the symptom is silence: a compile error makes every scene/component
      // diagnostic of those scenes vanish, and "0 scene file(s) loaded" read as a clean pass.
      notes.push(
        `SKIPPED: ${skippedForScripts} scene(s) with user: components were not loaded as the game loads them because the project scripts do not compile (E_SCRIPT_COMPILE above) — E_UNKNOWN_CONFIG_KEY, E_PROPERTY_TYPE and every other user: component check are missing from this report, not passed. Fix the compile error and run again.`
      );
    }
    if (!userSchemasAvailable && usesUserComponents) {
      notes.push(`Project scripts could not be loaded ${USER_PROPERTIES_NOT_CHECKED}.`);
    }
  }

  diagnostics.sort(compareDiagnostics);
  return {
    projectRoot: project.root,
    files,
    diagnostics,
    errorCount: diagnostics.filter(d => d.severity === 'error').length,
    warningCount: diagnostics.filter(d => d.severity === 'warning').length,
    level2,
    notes,
  };
};
