#!/usr/bin/env node
import { relative, resolve } from 'node:path';

import type { CliIo } from './io.ts';
import { createProject } from './new-project.ts';
import { listTemplates, oneLine, resolveTemplate } from './templates.ts';
import { COMMAND_USAGE, isCommandName, USAGE, type CommandName } from './usage.ts';
import { CLI_VERSION } from './version.ts';

/**
 * `pix3` — entry point of `@pix3/cli`. Deliberately free of heavy imports: `new` must stay instant
 * under a cold `npx`, so every other command is imported on demand.
 */

interface ParsedArgs {
  readonly positionals: string[];
  readonly flags: Map<string, string | true>;
}

const parseArgs = (argv: readonly string[]): ParsedArgs => {
  const positionals: string[] = [];
  const flags = new Map<string, string | true>();
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith('--')) {
      const eq = arg.indexOf('=');
      if (eq > 0) {
        flags.set(arg.slice(2, eq), arg.slice(eq + 1));
      } else if (i + 1 < argv.length && !argv[i + 1].startsWith('-')) {
        flags.set(arg.slice(2), argv[++i]);
      } else {
        flags.set(arg.slice(2), true);
      }
    } else if (arg === '-v') {
      flags.set('version', true);
    } else if (arg === '-h') {
      flags.set('help', true);
    } else {
      positionals.push(arg);
    }
  }
  return { positionals, flags };
};

const stringFlag = (args: ParsedArgs, name: string): string | undefined => {
  const value = args.flags.get(name);
  return typeof value === 'string' ? value : undefined;
};

const io: CliIo = {
  cwd: process.cwd(),
  stdout: text => void process.stdout.write(text),
  stderr: text => void process.stderr.write(text),
};

const printTemplateList = (): void => {
  const templates = listTemplates().filter(t => !t.hidden);
  const width = Math.max(...templates.map(t => t.id.length));
  io.stdout('Starters:\n');
  for (const t of templates) {
    io.stdout(`  ${t.id.padEnd(width)}  ${t.title} — ${oneLine(t.description)}\n`);
  }
  io.stdout('\nCreate one:  pix3 new <id> [dir]   (or: npm create pix3)\n');
};

const runNew = async (args: ParsedArgs, argv: readonly string[]): Promise<number> => {
  if (argv.includes('--help') || argv.includes('-h')) {
    io.stdout(COMMAND_USAGE.new);
    return 0;
  }
  const [query, dirArg] = args.positionals;
  if (!query) {
    printTemplateList();
    return 0;
  }
  const resolved = resolveTemplate(query, listTemplates());
  if ('error' in resolved) {
    io.stderr(`pix3: ${resolved.error}\n`);
    return 1;
  }
  if (args.flags.has('portrait') && args.flags.has('landscape')) {
    io.stderr('pix3: --portrait and --landscape exclude each other.\n');
    return 1;
  }
  const orientation = args.flags.has('portrait')
    ? 'portrait'
    : args.flags.has('landscape')
      ? 'landscape'
      : undefined;
  const dir = resolve(process.cwd(), dirArg ?? `pix3-${resolved.template.id}`);
  // The kit and the script types are prebuilt in a published package (plain file copies); a repo
  // checkout regenerates them first when their sources changed (printed).
  const log = (line: string): void => io.stderr(`${line}\n`);
  const { ensureKit } = await import('./kit/kit-source.ts');
  const { ensureRuntimeTypes } = await import('./types/runtime-types.ts');
  const { agentKitStep } = await import('./kit/install.ts');
  const kit = await ensureKit({ log });
  const runtimeTypes = ensureRuntimeTypes({ log });
  const project = createProject({
    template: resolved.template,
    dir,
    projectName: stringFlag(args, 'name'),
    orientation,
    postCreateSteps: [agentKitStep(kit, runtimeTypes)],
  });
  // A `cd ../../../..` back out of a deep cwd reads worse than the folder itself.
  const relativeDir = relative(process.cwd(), project.dir) || '.';
  const where = relativeDir.startsWith('..') ? project.dir : relativeDir;
  io.stdout(
    `Created ${project.projectName} (${project.template.title}, ${project.template.viewport.width}×${project.template.viewport.height}) in ${project.dir}\n` +
      `  ${project.files.length} files, project id ${project.projectId}, agent kit ${kit.manifest.version}\n\n` +
      'Next:\n' +
      (where === '.' ? '' : `  cd ${where}\n`) +
      '  npm install\n' +
      '  npm run dev          # the game at /, the Pix3 editor at /__pix3/\n' +
      '  npm run build        # dist/index.html\n' +
      '  npm run editor       # the editor in Chrome for your coding agent (starts dev if needed)\n' +
      '  npx pix3 agent-setup # once per project: connects Codex / Claude Code to that Chrome\n\n' +
      'AGENTS.md / CLAUDE.md and the skills (.claude/, .agents/) tell the agent how,\n' +
      '`npm run check` (pix3 check) verifies its work.\n'
  );
  return 0;
};

/**
 * Run one command with the arguments after its name. Every command parses its own arguments and
 * answers `--help` / `-h` with its entry of {@link COMMAND_USAGE}; all but `new` load on demand.
 */
const dispatch = async (
  command: CommandName | '__chrome-owner',
  argv: readonly string[]
): Promise<number> => {
  switch (command) {
    case 'new':
      return runNew(parseArgs(argv), argv);
    case 'check': // validator, TypeScript and types load lazily
      return (await import('./check/check.ts')).runCheck(argv, io);
    case 'kit':
      return (await import('./kit/command.ts')).runKitCli(argv, io);
    case 'editor': // finds or starts the dev server, opens Chrome
      return (await import('./editor/command.ts')).runEditorCli(argv, io);
    case '__chrome-owner': // hidden: the detached process `pix3 editor` starts (Chrome + proxy)
      return (await import('./editor/chrome-owner.ts')).runChromeOwner(argv);
    case 'agent-setup': // writes the project's MCP config files
      return (await import('./agent-setup/command.ts')).runAgentSetupCli(argv, io);
    case 'smoke': // the game runs in a worker from the smoke bundle
      return (await import('./smoke/command.ts')).runSmokeCli(argv, io);
    case 'tree': // plain YAML (the runtime loads only for --props)
      return (await import('./tree/command.ts')).runTreeCli(argv, io);
    case 'validate': // `--json` takes no value; the runtime loads lazily
      return (await import('./validate/entry.ts')).runValidateCli(argv, io);
    case 'character-compile': // plain Node (PNG headers, yaml)
      return (await import('./character/command.ts')).runCharacterCompileCli(argv, io);
    case 'play': // a private headless Chrome on the game's page (dev or dist)
      return (await import('./play/command.ts')).runPlayCli(argv, io);
    case 'render': // a private headless Chrome draws a scene / prefab from several sides
      return (await import('./render/command.ts')).runRenderCli(argv, io);
    case 'bridge': // CDP to the editor tab through the token proxy
      return (await import('./bridge/command.ts')).runBridgeCli(argv, io);
    case 'model': // the model-job journal in .pix3/model-jobs/ (plain Node)
      return (await import('./model/command.ts')).runModelCli(argv, io);
    case 'gap': // appends to .pix3/gaps.jsonl
      return (await import('./gap/command.ts')).runGapCli(argv, io);
    case 'font': // copies a bundled face into fonts/, edits pix3project.yaml
      return (await import('./font/command.ts')).runFontCli(argv, io);
    case 'grid': // plain YAML: rows × cols prefab instances written into a scene
      return (await import('./grid/command.ts')).runGridCli(argv, io);
    case 'slice': // plain Node: PNG on node:zlib
      return (await import('./slice/command.ts')).runSliceCli(argv, io);
    case 'image': // Gemini / OpenAI over plain fetch, with the person's key
      return (await import('./image-gen/command.ts')).runImageCli(argv, io);
    case 'voice': // the project's own command, or files; no service of ours
      return (await import('./voice/command.ts')).runVoiceCli(argv, io);
    case 'sound': // a local model on ONNX Runtime, both downloaded into ~/.pix3 on first use
      return (await import('./sound/command.ts')).runSoundCli(argv, io);
    case 'sfx': // offline synth, no dependencies
      return (await import('./sfx/command.ts')).runSfx(argv, io);
  }
};

const main = async (): Promise<number> => {
  const all = process.argv.slice(2);
  const args = parseArgs(all);
  const command = args.positionals[0];
  if (args.flags.has('version')) {
    process.stdout.write(`${CLI_VERSION}\n`);
    return 0;
  }
  // `pix3 help [command]`, `pix3 --help [command]`
  const help = args.flags.get('help');
  const topic =
    command === 'help'
      ? args.positionals[1]
      : command === undefined && typeof help === 'string'
        ? help
        : undefined;
  if (command === 'help' || (command === undefined && help !== undefined)) {
    if (topic === undefined) {
      process.stdout.write(USAGE);
      return 0;
    }
    if (!isCommandName(topic)) {
      process.stderr.write(`pix3: unknown command "${topic}".\n\n${USAGE}`);
      return 1;
    }
    return dispatch(topic, ['--help']);
  }
  if (!command) {
    process.stdout.write(USAGE);
    return 1;
  }
  if (!isCommandName(command) && command !== '__chrome-owner') {
    process.stderr.write(`pix3: unknown command "${command}".\n\n${USAGE}`);
    return 1;
  }
  return dispatch(command, all.slice(all.indexOf(command) + 1));
};

main().then(
  code => {
    if (code >= 0) process.exitCode = code;
  },
  (error: unknown) => {
    process.stderr.write(`pix3: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
);
