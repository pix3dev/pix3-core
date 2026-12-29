import {
  LocalizationService,
  normalizeKeyframeAnimationSet,
  resolveClipTimeline,
  resolveSceneNodeType,
  spokenSeconds,
} from '@pix3/runtime';

import { diagnostic, type Diagnostic, type DiagnosticCode } from './diagnostics.ts';
import type { PrefabCache } from './level1.ts';
import type { LocalizationPlan } from './localization-plan.ts';
import { isSceneFile, type ProjectFiles } from './project.ts';
import type { LabelKeyUse, LoadedLocales } from './resource-files.ts';
import { formatPath, isRecord, type DocPath, type ParsedYaml } from './yaml-doc.ts';

/**
 * The clips of `core:AnimationPlayer` that talk and cut (`kind: dialogue`, `kind: shot`): what the
 * game would only show at that very second of the scene. Times are the runtime's own
 * (`resolveClipTimeline`), worked out for every locale.
 */

/** A clip that ends this much before a line does is taken for rounding. */
const CUT_TOLERANCE = 0.05;

const PLAYER_TYPE = 'core:AnimationPlayer';

const listOf = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const textOf = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

/** One localization per locale, as the game has it after a switch to that locale. */
const localizationsOf = (
  plan: LocalizationPlan | null,
  tables: LoadedLocales
): Map<string, LocalizationService | null> => {
  const out = new Map<string, LocalizationService | null>();
  for (const locale of plan ? tables.keys() : []) {
    const service = new LocalizationService();
    service.configure({ defaultLocale: locale, fallbackLocale: plan?.fallbackLocale });
    for (const [id, { strings, sprites, voices }] of tables)
      service.setTable({ locale: id, strings, sprites, voices });
    out.set(locale, service);
  }
  // Without tables a line is its own text.
  if (out.size === 0) out.set('', null);
  return out;
};

/** Whether anything in the project switches virtual cameras. */
const hasCameraBrain = (project: ProjectFiles): boolean =>
  project.files.some(
    file =>
      (isSceneFile(file) || /\.[jt]s$/.test(file)) && project.readText(file).includes('CameraBrain')
  );

/** The nodes of a scene tree with the players on them. */
const playersOf = (
  parsed: ParsedYaml
): { node: Record<string, unknown>; config: Record<string, unknown>; at: DocPath }[] => {
  const out: ReturnType<typeof playersOf> = [];
  const visit = (node: unknown, at: DocPath): void => {
    if (!isRecord(node)) return;
    listOf(node.components).forEach((component, index) => {
      if (!isRecord(component) || component.type !== PLAYER_TYPE) return;
      if (!isRecord(component.config)) return;
      out.push({ node, config: component.config, at: [...at, 'components', index, 'config'] });
    });
    listOf(node.children).forEach((child, index) => visit(child, [...at, 'children', index]));
  };
  const roots = isRecord(parsed.data) ? listOf(parsed.data.root) : [];
  roots.forEach((root, index) => visit(root, ['root', index]));
  return out;
};

/**
 * Type of the node a name path leads to from `host` (`NodeBase.findByPath`): null when there is no
 * such node, undefined when a prefab on the way does not read (that is its own error).
 */
const typeAt = (
  prefabs: PrefabCache,
  host: Record<string, unknown>,
  path: string
): string | null | undefined => {
  let current = host;
  const segments = path.split('/').map(segment => segment.trim());
  for (const segment of segments.filter(name => name && name !== '.')) {
    let next: Record<string, unknown> | null = null;
    for (const child of listOf(current.children)) {
      if (!isRecord(child)) continue;
      const node = prefabs.effectiveDefinition(child);
      if (!node) return undefined;
      const type = resolveSceneNodeType(textOf(node.type) || 'Node3D') ?? textOf(node.type);
      if ((child.name ?? node.name ?? type) !== segment) continue;
      next = node;
      break;
    }
    if (!next) return null;
    current = next;
  }
  return resolveSceneNodeType(textOf(current.type) || 'Node3D');
};

export const checkCutscenes = (
  project: ProjectFiles,
  prefabs: PrefabCache,
  plan: LocalizationPlan | null,
  tables: LoadedLocales,
  scenes: ReadonlyMap<string, ParsedYaml>
): {
  diagnostics: Diagnostic[];
  lineKeys: LabelKeyUse[];
  speakers: LabelKeyUse[];
  clipNames: Set<string>;
} => {
  const diagnostics: Diagnostic[] = [];
  const lineKeys: LabelKeyUse[] = [];
  const speakers: LabelKeyUse[] = [];
  const clipNames = new Set<string>();
  let localizations: ReturnType<typeof localizationsOf> | null = null;
  let brain: boolean | null = null;

  for (const [file, parsed] of scenes) {
    for (const { node, config, at } of playersOf(parsed)) {
      const nodeId = textOf(node.id) || undefined;
      const report = (code: DiagnosticCode, where: DocPath, message: string, fix: string): void => {
        diagnostics.push(
          diagnostic({
            code,
            file,
            nodeId,
            path: formatPath(where),
            line: parsed.lineOf(where),
            message,
            fix,
          })
        );
      };
      const raw = isRecord(config.animations) ? listOf(config.animations.clips) : [];
      const { clips } = normalizeKeyframeAnimationSet(config.animations);
      let shots = 0;
      raw.forEach((rawClip, clipIndex) => {
        if (!isRecord(rawClip)) return;
        listOf(rawClip.tracks).forEach((track, trackIndex) => {
          if (!isRecord(track)) return;
          listOf(track.keys).forEach((key, keyIndex) => {
            if (!isRecord(key)) return;
            const keyAt: DocPath = [
              ...at,
              ...['animations', 'clips', clipIndex, 'tracks', trackIndex, 'keys', keyIndex],
            ];
            if (track.kind === 'dialogue' && textOf(key.line)) {
              const use = (name: 'line' | 'speaker'): LabelKeyUse => {
                const path = [...keyAt, name];
                const line = parsed.lineOf(path);
                return { file, key: textOf(key[name]), nodeId, path: formatPath(path), line };
              };
              lineKeys.push(use('line'));
              if (textOf(key.speaker)) speakers.push(use('speaker'));
            }
            if (track.kind === 'shot') {
              shots += 1;
              const camera = textOf(key.camera);
              const type = typeAt(prefabs, node, camera);
              if (type === undefined || type === 'VirtualCamera3D') return;
              report(
                'E_CLIP_SHOT',
                [...keyAt, 'camera'],
                type === null
                  ? `No node "${camera}" below the node of the AnimationPlayer: the shot does not happen.`
                  : `"${camera || '.'}" is a ${type}, not a VirtualCamera3D: the shot does not happen.`,
                'camera: the names from the player\'s node down to a VirtualCamera3D, "Cameras/Close"'
              );
            }
          });
        });
      });
      if (shots > 0 && !(brain ??= hasCameraBrain(project))) {
        report(
          'E_CLIP_SHOT',
          at,
          'The clip has shots, but no core:CameraBrain in the project looks through the virtual cameras.',
          'components: [{ type: core:CameraBrain }] on the Camera3D of the scene'
        );
      }

      clips.forEach((clip, clipIndex) => {
        clipNames.add(clip.name);
        const clipAt: DocPath = [...at, 'animations', 'clips', clipIndex];
        const cut = new Map<string, string[]>();
        localizations ??= localizationsOf(plan, tables);
        let told = false;
        for (const [locale, localization] of localizations) {
          const timeline = resolveClipTimeline(clip, line => spokenSeconds(localization, line));
          // The same in every locale.
          for (const { kind, line } of told ? [] : timeline.problems) {
            report(
              'E_CLIP_ANCHOR',
              clipAt,
              kind === 'cycle'
                ? `Clip "${clip.name}": the line "${line}" waits for a key that waits for that line; one of them stays at its own time.`
                : `Clip "${clip.name}": a key (or end:) is anchored to the line "${line}", which no dialogue track of the clip has; it stays at its own time.`,
              'anchor: { line: "<line: of a dialogue key of this clip>", edge: end, offset: 0.4 }'
            );
          }
          told = true;
          if (clip.loop) continue;
          for (const { line, end } of timeline.lines) {
            const late = end - timeline.clip.duration;
            if (late <= CUT_TOLERANCE) continue;
            const said = `${late.toFixed(1)} s${locale ? ` in ${locale}` : ''}`;
            cut.set(line, [...(cut.get(line) ?? []), said]);
          }
        }
        for (const [line, late] of cut) {
          report(
            'W_CLIP_CUTS_LINE',
            clipAt,
            `Clip "${clip.name}" is over before its line "${line}" is: by ${late.join(', ')}. The subtitle goes with the clip.`,
            `end the clip by the line: end: { line: "${line}", edge: end, offset: 0.5 }`
          );
        }
      });
    }
  }
  return { diagnostics, lineKeys, speakers, clipNames };
};
