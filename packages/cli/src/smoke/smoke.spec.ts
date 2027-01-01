// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

import {
  formatGameSnapshot,
  formatSmokeHuman,
  formatSmokeSetHuman,
  runSmoke,
  runSmokeCli,
  runSmokeSet,
  selectScenesFor,
  smokeExitCode,
  smokeSetExitCode,
} from './command.ts';
import { isSmokeFailure, type SmokeOutcome, type SmokeReport, type SmokeRunSet } from './report.ts';

/**
 * `pix3 smoke` against small fixture projects: the real CLI path (smoke bundle built from source,
 * the game run in a worker thread), so what is asserted here is what an agent gets.
 */

const scratch = mkdtempSync(join(tmpdir(), 'pix3-smoke-spec-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const write = (root: string, files: Record<string, string>): void => {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
};

const MANIFEST = `version: 1.0.0
viewportBaseSize:
  width: 1080
  height: 1920
projectType: 2d
targetPlatform: mobile
`;

const scene = (components: string, extraNodes = ''): string => `version: 1.0.0
root:
  - id: game-root
    type: Group2D
    name: Game Root
    properties:
      width: 1080
      height: 1920
    components:
${components}
    children:
      - id: backdrop
        type: ColorRect2D
        name: Backdrop
        properties:
          width: 1080
          height: 1920
          color: "#202838"
${extraNodes}
`;

const script = (
  name: string,
  body: string
): string => `import { Script, type PropertySchema } from '@pix3/runtime';

export class ${name} extends Script {
  private frames = 0;

  static getPropertySchema(): PropertySchema {
    return { nodeType: '${name}', properties: [] };
  }

${body}
}
`;

let counter = 0;
const project = (files: Record<string, string>): string => {
  const root = join(scratch, `p${++counter}`);
  write(root, { 'pix3project.yaml': MANIFEST, ...files });
  return root;
};

const component = (type: string): string => `      - id: ${type.replace(/\W/g, '-').toLowerCase()}
        type: ${type}
        enabled: true
        config: {}`;

const MAIN = 'scenes/main.pix3scene';

const asReport = (outcome: SmokeOutcome): SmokeReport => {
  if (isSmokeFailure(outcome))
    throw new Error(`smoke could not run: ${outcome.code} ${outcome.reason}`);
  return outcome;
};

// Each case runs the smoke bundle, some of them twice: a cold Windows runner took over 5 s.
describe('pix3 smoke', { timeout: 20_000 }, () => {
  it('prints the game snapshot whole: one line when short, pretty-printed when long, capped far out', () => {
    expect(formatGameSnapshot({ ready: true, gold: 0 })).toBe('{"ready":true,"gold":0}');
    const long = {
      ready: true,
      gold: 0,
      droppables: { active: 0, sleeping: 0 },
      cascade: { active: false, blocksDestroyed: 0, maxClusterSize: 0, totalFallenBlocks: 0 },
      lootMultiplier: 1.5,
      inventory: { pickaxe: 'iron', bombs: 3, upgrades: ['speed', 'depth'] },
    };
    const pretty = formatGameSnapshot(long);
    // Nothing is cut: every key of the snapshot is there, each on its own indented line.
    expect(pretty).toContain('    "lootMultiplier": 1.5');
    expect(pretty).toContain('"upgrades"');
    expect(pretty).not.toContain('…');
    const huge = formatGameSnapshot({ blob: 'x'.repeat(5000) });
    expect(huge).toMatch(/… \(\d+ more characters; pix3 smoke --json has it whole\)/);
  });

  it('runs a clean scene: no errors, every frame stepped, node counts and timings', async () => {
    const root = project({
      'scenes/main.pix3scene': scene(component('user:Ticker')),
      'scripts/Ticker.ts': script('Ticker', '  onUpdate(): void {\n    this.frames += 1;\n  }'),
    });
    const report = asReport(await runSmoke({ projectRoot: root, scene: MAIN, frames: 30 }));
    expect(report.errors).toEqual([]);
    expect(report).toMatchObject({
      ok: true,
      scene: 'scenes/main.pix3scene',
      frames: 30,
      framesRequested: 30,
      firstFrameOk: true,
      nodes: { start: 2, end: 2 },
      scripts: ['user:Ticker'],
    });
    expect(report.timingsMs.step.max).toBeGreaterThanOrEqual(report.timingsMs.step.mean);
    expect(smokeExitCode(report)).toBe(0);
  });

  it('runs a scene with a WorldEnvironment; only a PostProcess is said not to run', async () => {
    const world = `version: 1.0.0
root:
  - id: camera
    type: Camera3D
  - id: world
    type: WorldEnvironment
    properties: { fog: linear, toneMapping: aces, exposure: 1.2, shadowType: vsm }
`;
    const root = project({
      'scenes/main.pix3scene': world,
      'scenes/post.pix3scene': `${world}  - id: post\n    type: PostProcess\n`,
    });
    const run = async (scene: string): Promise<SmokeReport> =>
      asReport(await runSmoke({ projectRoot: root, scene, frames: 10 }));
    const report = await run(MAIN);
    expect(report).toMatchObject({ ok: true, frames: 10, errors: [] });
    expect(report.notes.join()).not.toContain('PostProcess');
    expect((await run('scenes/post.pix3scene')).notes.join()).toContain('active PostProcess');
  });

  it('runs the autoloads of pix3project.yaml with the scene (getAutoload, ticked every frame)', async () => {
    const root = project({
      'pix3project.yaml': `${MANIFEST}autoloads:\n  - singleton: Score\n    scriptPath: scripts/Score.ts\n  - singleton: Gone\n    scriptPath: scripts/Gone.ts\n    enabled: false\n`,
      'scenes/main.pix3scene': scene(component('user:Reader')),
      'scripts/Score.ts': script(
        'Score',
        '  ticks = 0;\n  onUpdate(): void {\n    this.ticks += 1;\n  }'
      ),
      'scripts/Reader.ts': `import { Script, registerGameDebug, type PropertySchema } from '@pix3/runtime';
import type { Score } from './Score';

export class Reader extends Script {
  static getPropertySchema(): PropertySchema {
    return { nodeType: 'Reader', properties: [] };
  }
  onStart(): void {
    const score = this.scene?.getAutoload<Score>('Score');
    registerGameDebug({ name: 'reader', snapshot: () => ({ ticks: score?.ticks ?? -1 }) });
  }
}
`,
    });
    const report = asReport(await runSmoke({ projectRoot: root, scene: MAIN, frames: 20 }));
    expect(report.errors).toEqual([]);
    // The pre-roll frame plus 20 stepped ones.
    expect(report.game).toEqual({ name: 'reader', snapshot: { ticks: 21 } });
  });

  it('localizes as the player does: locales/*.json with no localization: block', async () => {
    const root = project({
      'locales/en.json': '{ "strings": { "hello": "Hi" } }',
      'scenes/main.pix3scene': scene(component('user:Greeter')),
      'scripts/Greeter.ts': `import { Script, registerGameDebug, type PropertySchema } from '@pix3/runtime';

export class Greeter extends Script {
  static getPropertySchema(): PropertySchema {
    return { nodeType: 'Greeter', properties: [] };
  }
  onStart(): void {
    registerGameDebug({ name: 'greeter', snapshot: () => ({ hello: this.scene?.localization.tr('hello') }) });
  }
}
`,
    });
    const report = asReport(await runSmoke({ projectRoot: root, scene: MAIN, frames: 5 }));
    expect(report.errors).toEqual([]);
    // Smoke passed only a declared defaultLocale on, so a discovered table never loaded: "hello".
    expect(report.game).toEqual({ name: 'greeter', snapshot: { hello: 'Hi' } });
  });

  it('reports a throw in onStart with the script name, the node and frame 0', async () => {
    const root = project({
      'scenes/main.pix3scene': scene(component('user:StartBoom')),
      'scripts/StartBoom.ts': script(
        'StartBoom',
        "  onStart(): void {\n    throw new Error('start went wrong');\n  }"
      ),
    });
    const report = asReport(await runSmoke({ projectRoot: root, scene: MAIN, frames: 10 }));
    expect(report.errors).toHaveLength(1);
    expect(report.errors[0]).toMatchObject({
      code: 'E_SMOKE_SCRIPT',
      frame: 0,
      script: 'user:StartBoom',
      nodeId: 'game-root',
      nodeName: 'Game Root',
      phase: 'start',
      message: 'Error: start went wrong',
    });
    // Source-mapped: the stack names the project's own file.
    expect(report.errors[0].stack).toMatch(/scripts[/\\]StartBoom\.ts:\d+/);
    expect(report.firstFrameOk).toBe(false);
    expect(smokeExitCode(report)).toBe(1);
    const human = formatSmokeHuman(report, root);
    expect(human).toContain(
      'frame 0  E_SMOKE_SCRIPT user:StartBoom on "Game Root" (start): Error: start went wrong'
    );
    // The project root is stripped from stack lines: they name the project's own file.
    expect(human).toMatch(/at StartBoom\.onStart \(scripts[/\\]StartBoom\.ts:\d+:\d+\)/);
  });

  it('reports a throw in onUpdate on the frame it happened (frame 3)', async () => {
    const root = project({
      'scenes/main.pix3scene': scene(component('user:LateBoom')),
      'scripts/LateBoom.ts': script(
        'LateBoom',
        // The pre-roll update of frame 0 runs with dt = 0; stepped frames carry 1/60 s.
        "  onUpdate(dt: number): void {\n    if (dt > 0) this.frames += 1;\n    if (this.frames === 3) throw new Error('third frame');\n  }"
      ),
    });
    const report = asReport(await runSmoke({ projectRoot: root, scene: MAIN, frames: 10 }));
    expect(report.errors).toEqual([
      expect.objectContaining({
        code: 'E_SMOKE_SCRIPT',
        frame: 3,
        script: 'user:LateBoom',
        phase: 'update',
      }),
    ]);
    // The engine disabled the component; the game kept stepping.
    expect(report.frames).toBe(10);
    expect(report.firstFrameOk).toBe(true);
  });

  it('a Sprite2D a script builds with new + adoptChild gets its texture (no W_SMOKE_UNTEXTURED)', async () => {
    const root = project({
      'scenes/main.pix3scene': scene(component('user:Spawner')),
      'sprites/gem.svg':
        '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect width="32" height="32" fill="#f00"/></svg>',
      'scripts/Spawner.ts': `import { Script, Sprite2D, type PropertySchema } from '@pix3/runtime';

export class Spawner extends Script {
  private gem: Sprite2D | null = null;
  private frames = 0;

  static getPropertySchema(): PropertySchema {
    return { nodeType: 'Spawner', properties: [] };
  }

  onStart(): void {
    this.gem = new Sprite2D({ id: 'gem', texturePath: 'res://sprites/gem.svg', width: 64, height: 64 });
    this.node?.adoptChild(this.gem);
  }

  onUpdate(): void {
    this.frames += 1;
    if (this.frames === 5 && !this.gem?.hasTexture) throw new Error('gem has no texture');
  }
}
`,
    });
    const report = asReport(await runSmoke({ projectRoot: root, scene: MAIN, frames: 10 }));
    expect(report.errors).toEqual([]);
    expect(report.warnings.filter(w => w.code === 'W_SMOKE_UNTEXTURED')).toEqual([]);
  });

  it('--command dispatches a game command before its frame; an unknown one warns', async () => {
    const root = project({
      'scenes/main.pix3scene': scene(component('user:Rules')),
      'scripts/Rules.ts': script(
        'Rules',
        `  onStart(): void {
    this.scene?.commands.register('restart', args => {
      console.log('restarted at ' + this.frames + ' by ' + String(args?.by));
      return true;
    });
  }
  onUpdate(): void {
    this.frames += 1;
  }`
      ),
    });
    const report = asReport(
      await runSmoke({
        projectRoot: root,
        scene: MAIN,
        frames: 10,
        commands: [
          { name: 'restart', frame: 5, args: { by: 'smoke' } },
          { name: 'nope', frame: 6 },
        ],
      })
    );
    expect(report.errors).toEqual([]);
    expect(report.logs.lines).toContainEqual(
      expect.stringMatching(/^\[frame 5\] restarted at \d+ by smoke$/)
    );
    expect(report.warnings.map(w => w.code)).toContain('W_SMOKE_COMMAND');
  });

  it('--seed and --config: scene.random replays and the config reaches onStart (core-tests/game10)', async () => {
    const root = project({
      'scenes/main.pix3scene': scene(component('user:Rules')),
      'scripts/Rules.ts': script(
        'Rules',
        `  constructor(id: string, type: string) {
    super(id, type);
    this.config = { moves: 20 };
  }
  onStart(): void {
    console.log('moves ' + String(this.config.moves) + ' draw ' + String(this.scene?.random.int(0, 1e9)));
  }`
      ),
    });
    const run = async (overrides?: { seed?: number; config?: Record<string, never> | object }) =>
      asReport(
        await runSmoke({
          projectRoot: root,
          scene: MAIN,
          frames: 2,
          ...(overrides ? { run: overrides as never } : {}),
        })
      );
    const overrides = { seed: 7, config: { 'game-root': { 'user-rules': { moves: 3 } } } };
    const a = await run(overrides);
    const b = await run(overrides);
    const line = (report: SmokeReport) => report.logs.lines.find(l => l.includes('moves ')) ?? '';
    expect(a.errors).toEqual([]);
    expect(line(a)).toMatch(/moves 3 draw \d+$/);
    expect(line(b)).toBe(line(a));
    expect(line(await run())).toMatch(/moves 20 draw/);
    // A key the component does not have is an error of the run, not a silent skip.
    const typo = await run({ config: { 'game-root': { 'user-rules': { mvoes: 3 } } } });
    expect(typo.errors.map(e => e.message).join('\n')).toContain('no config key "mvoes"');
  });

  it('--ads decides what a platform ad show does headless; without it a show is unavailable', async () => {
    const root = project({
      'scenes/main.pix3scene': scene(component('user:Ads')),
      'scripts/Ads.ts': `import { Script, platform, type PropertySchema } from '@pix3/runtime';

export class Ads extends Script {
  static getPropertySchema(): PropertySchema {
    return { nodeType: 'Ads', properties: [] };
  }
  onStart(): void {
    void platform
      .showRewarded('revive', { onReward: () => console.log('rewarded') })
      .then(result => console.log('ad ' + result.outcome));
  }
}
`,
    });
    const lines = async (ads?: 'reward') =>
      asReport(
        await runSmoke({
          projectRoot: root,
          scene: MAIN,
          frames: 3,
          ...(ads ? { run: { ads } } : {}),
        })
      ).logs.lines.join('\n');
    const rewarded = await lines('reward');
    expect(rewarded).toContain('rewarded');
    expect(rewarded).toContain('ad closed');
    expect(await lines()).toContain('ad unavailable');
  });

  it('reports the events scene.analytics tracked, with their frames', async () => {
    const root = project({
      'scenes/main.pix3scene': scene(component('user:Track')),
      'scripts/Track.ts': script(
        'Track',
        `  onStart(): void {
    this.scene?.analytics.track('level_start', { level: 1 });
  }
  onUpdate(): void {
    this.frames += 1;
    if (this.frames === 2) this.scene?.analytics.track('tap');
  }`
      ),
    });
    const report = asReport(await runSmoke({ projectRoot: root, scene: MAIN, frames: 3 }));
    expect(report.analytics).toEqual({
      total: 2,
      dropped: 0,
      events: [
        { name: 'level_start', props: { level: 1 }, frame: 0 },
        { name: 'tap', props: {}, frame: 1 },
      ],
    });
    expect(formatSmokeHuman(report, root)).toContain(
      'analytics: 2 event(s) tracked (level_start, tap)'
    );
    // A game that never tracks reports nothing.
    const quiet = project({ 'scenes/main.pix3scene': scene('') });
    expect(
      asReport(await runSmoke({ projectRoot: quiet, scene: MAIN, frames: 1 })).analytics
    ).toBeUndefined();
  });

  it('--json reports every scene.haptics call with its frame, though nothing buzzes headless', async () => {
    const root = project({
      'scenes/main.pix3scene': scene(component('user:Buzz')),
      'scripts/Buzz.ts': script(
        'Buzz',
        `  onUpdate(): void {
    this.frames += 1;
    if (this.frames === 2) this.scene?.haptics.play('light');
  }`
      ),
    });
    let out = '';
    const io = { cwd: root, stdout: (text: string) => void (out += text), stderr: () => {} };
    expect(await runSmokeCli([MAIN, '--frames', '3', '--json'], io)).toBe(0);
    expect((JSON.parse(out) as { haptics: unknown }).haptics).toEqual({
      calls: 1,
      byKind: { light: 1 },
      byResult: { unavailable: 1 },
      eventsDropped: 0,
      events: [{ kind: 'light', result: 'unavailable', frame: 1 }],
    });
    out = '';
    expect(await runSmokeCli([MAIN, '--frames', '3'], io)).toBe(0);
    expect(out).toContain('haptics: 1 call(s) (light 1; unavailable 1)');
    // A game that never calls haptics says so: 0 is what a touch game must not report.
    const quiet = project({ 'scenes/main.pix3scene': scene('') });
    expect(
      asReport(await runSmoke({ projectRoot: quiet, scene: MAIN, frames: 1 })).haptics
    ).toMatchObject({ calls: 0, events: [] });
  });

  it('--golden: --write pins the end state and the events, a later run matches or names the paths', async () => {
    const root = project({
      'scenes/main.pix3scene': scene(component('user:Count')),
      'scripts/Count.ts': `import { Script, registerGameDebug, type PropertySchema } from '@pix3/runtime';

export class Count extends Script {
  private frames = 0;
  static getPropertySchema(): PropertySchema {
    return { nodeType: 'Count', properties: [] };
  }
  onStart(): void {
    registerGameDebug({ name: 'count', snapshot: () => ({ frames: this.frames, roll: this.roll }) });
    this.scene?.analytics.track('level_start', { level: 1 });
  }
  private roll = 0;
  onUpdate(): void {
    this.frames += 1;
    this.roll = this.scene?.random.int(0, 1000) ?? -1;
  }
}
`,
    });
    let out = '';
    let err = '';
    const io = {
      cwd: root,
      stdout: (text: string) => void (out += text),
      stderr: (text: string) => void (err += text),
    };
    const smoke = (...extra: string[]) =>
      runSmokeCli([MAIN, '--frames', '3', '--seed', '7', '--golden', 'g/run.json', ...extra], io);

    expect(await smoke()).toBe(2);
    expect(err).toContain('no golden g/run.json');
    expect(await runSmokeCli(['--golden', 'g/run.json'], io)).toBe(2);
    expect(err).toContain('name its scene');

    expect(await smoke('--write')).toBe(0);
    expect(out).toContain('golden: WRITTEN g/run.json');
    expect(JSON.parse(readFileSync(join(root, 'g', 'run.json'), 'utf8'))).toMatchObject({
      gameState: { frames: 4 },
      analytics: [{ name: 'level_start', props: { level: 1 } }],
    });

    out = '';
    expect(await smoke('--json')).toBe(0);
    expect((JSON.parse(out) as { golden: unknown }).golden).toEqual({
      file: 'g/run.json',
      status: 'match',
    });

    // Another seed is another run: the roll differs, and the frames are still the same.
    out = '';
    expect(
      await runSmokeCli([MAIN, '--frames', '3', '--seed', '8', '--golden', 'g/run.json'], io)
    ).toBe(1);
    expect(out).toMatch(/golden: MISMATCH g\/run.json — 1 path\(s\) differ/);
    expect(out).toMatch(/gameState\.roll: \d+ → \d+/);
    out = '';
    expect(
      await runSmokeCli(
        [
          MAIN,
          '--frames',
          '3',
          '--seed',
          '8',
          '--golden',
          'g/run.json',
          '--tolerance',
          'gameState.roll=1000',
        ],
        io
      )
    ).toBe(0);
    expect(out).toContain('golden: MATCH g/run.json');
  });

  it('scene.audio.play of an existing file runs silent headless (no error, no warning)', async () => {
    const root = project({
      'scenes/main.pix3scene': scene(component('user:Sound')),
      'audio/coin.wav': 'RIFF....WAVEfmt ',
      'scripts/Sound.ts': script(
        'Sound',
        `  onUpdate(): void {
    this.frames += 1;
    if (this.frames === 2) void this.scene?.audio.play('res://audio/coin.wav');
  }`
      ),
    });
    const report = asReport(await runSmoke({ projectRoot: root, scene: MAIN, frames: 6 }));
    expect(report.errors).toEqual([]);
    expect(report.warnings).toEqual([]);
  });

  it('changeScene with its default fade completes inside a stepped run (menu → game)', async () => {
    const root = project({
      'scenes/main.pix3scene': scene(component('user:Menu')),
      'scenes/game.pix3scene': scene(component('user:Game')),
      'scripts/Menu.ts': script(
        'Menu',
        `  onUpdate(): void {
    this.frames += 1;
    if (this.frames === 3) void this.scene?.changeScene('res://scenes/game.pix3scene');
  }`
      ),
      'scripts/Game.ts': script(
        'Game',
        `  onUpdate(): void {
    this.frames += 1;
    if (this.frames === 2) console.log('game scene is running');
  }`
      ),
    });
    const report = asReport(await runSmoke({ projectRoot: root, scene: MAIN, frames: 20 }));
    expect(report.errors).toEqual([]);
    expect(report.logs.lines.some(line => line.includes('game scene is running'))).toBe(true);
  });

  it('reports a file that is missing or does not read as a warning, not an error', async () => {
    const root = project({
      'scenes/main.pix3scene': scene(
        component('user:Board'),
        `      - id: coin
        type: Sprite2D
        name: Coin
        properties:
          width: 64
          height: 64
          texture:
            type: texture
            url: res://sprites/missing-coin.png
      - id: puff
        type: AnimatedSprite2D
        name: Puff
        properties:
          animationResourcePath: res://puff.pix3anim
`
      ),
      'puff.pix3anim': 'clips: [',
      'scripts/Board.ts': script(
        'Board',
        "  onStart(): void {\n    console.warn('[Board] Error loading level 3: there are two');\n  }"
      ),
    });
    const report = asReport(await runSmoke({ projectRoot: root, scene: MAIN, frames: 5 }));
    expect(report.errors).toEqual([]);
    expect(report.warnings).toEqual([
      expect.objectContaining({
        code: 'W_SMOKE_MISSING_RESOURCE',
        message:
          'res://sprites/missing-coin.png does not exist ([Sprite2D] Error loading texture for ' +
          'Sprite2D "coin" from "res://sprites/missing-coin.png").',
      }),
      expect.objectContaining({
        code: 'W_SMOKE_LOADER',
        message: expect.stringMatching(
          /^\[AnimatedSprite2D\] Error loading animation for AnimatedSprite2D "puff" from "res:\/\/puff\.pix3anim":/
        ),
      }),
      expect.objectContaining({ code: 'W_SMOKE_CONSOLE_WARN' }), // the script's own words
    ]);
    expect(smokeExitCode(report)).toBe(0);
  });

  it('names the missing browser API when a script needs one the shim does not provide', async () => {
    const root = project({
      'scenes/main.pix3scene': scene(component('user:Vibrate')),
      'scripts/Vibrate.ts': script(
        'Vibrate',
        '  onStart(): void {\n    (window as unknown as { webkitRequestFullscreen: () => void }).webkitRequestFullscreen();\n  }'
      ),
    });
    const report = asReport(await runSmoke({ projectRoot: root, scene: MAIN, frames: 3 }));
    expect(report.errors).toEqual([
      expect.objectContaining({
        code: 'E_SMOKE_DOM',
        frame: 0,
        script: 'user:Vibrate',
        domAccess: ['window.webkitRequestFullscreen'],
      }),
    ]);
    expect(report.domMissing).toContain('window.webkitRequestFullscreen');
  });

  it('juice.flash runs headless: the canvas has a parent, so no overlay warning', async () => {
    const root = project({
      'scenes/main.pix3scene': scene(component('user:Flasher')),
      'scripts/Flasher.ts': script(
        'Flasher',
        "  onUpdate(dt: number): void {\n    if (dt > 0) this.frames += 1;\n    if (this.frames === 2) this.scene?.juice.flash({ color: '#ff0000', intensity: 0.5, durationSec: 0.1 });\n  }"
      ),
    });
    const report = asReport(await runSmoke({ projectRoot: root, scene: MAIN, frames: 10 }));
    expect(report.errors).toEqual([]);
    expect(report.warnings).toEqual([]);
  });

  it('catches console.error and unhandled rejections from scripts', async () => {
    const root = project({
      'scenes/main.pix3scene': scene(component('user:Noisy')),
      'scripts/Noisy.ts': script(
        'Noisy',
        "  onStart(): void {\n    console.error('state is bad');\n    void Promise.reject(new Error('nobody waits for me'));\n  }"
      ),
    });
    const report = asReport(await runSmoke({ projectRoot: root, scene: MAIN, frames: 3 }));
    expect(report.errors.map(e => [e.code, e.message])).toEqual([
      ['E_SMOKE_CONSOLE_ERROR', 'state is bad'],
      ['E_SMOKE_UNHANDLED', 'Error: nobody waits for me'],
    ]);
  });

  it('reports scripts that do not compile', async () => {
    const root = project({
      'scenes/main.pix3scene': scene(component('user:Broken')),
      'scripts/Broken.ts':
        "import { Script } from '@pix3/runtime';\nexport class Broken extends Script {\n  onStart( {\n}\n",
    });
    const report = asReport(await runSmoke({ projectRoot: root, scene: MAIN }));
    expect(report.errors[0]).toMatchObject({ code: 'E_SMOKE_SCRIPT_COMPILE', frame: 0 });
    expect(report.errors[0].message).toContain('scripts/Broken.ts');
  });

  it('stops a script stuck in an endless loop: exit 2, E_SMOKE_TIMEOUT', async () => {
    const root = project({
      'scenes/main.pix3scene': scene(component('user:Spin')),
      'scripts/Spin.ts': script(
        'Spin',
        '  onUpdate(dt: number): void {\n    while (dt > 0) this.frames += 1;\n  }'
      ),
    });
    const outcome = await runSmoke({ projectRoot: root, scene: MAIN, frames: 5, timeoutSec: 2 });
    expect(outcome).toMatchObject({
      ok: false,
      code: 'E_SMOKE_TIMEOUT',
      scene: 'scenes/main.pix3scene',
    });
    expect(smokeExitCode(outcome)).toBe(2);
  });

  it('exit 2 with a clear reason when the named scene does not exist, or there are no scenes', async () => {
    const root = project({ 'scenes/a.pix3scene': scene('') });
    const missing = await runSmoke({ projectRoot: root, scene: 'scenes/nope.pix3scene' });
    expect(missing).toMatchObject({ ok: false, code: 'E_SMOKE_NO_SCENE' });

    const empty = project({ 'README.md': 'nothing here' });
    expect(await runSmokeSet({ projectRoot: empty })).toMatchObject({
      ok: false,
      code: 'E_SMOKE_NO_SCENE',
      reason: 'the project has no .pix3scene files.',
    });
  });

  it('refuses to run (exit 2, E_RUNTIME_VERSION) when the project installs another runtime', async () => {
    const root = project({
      'scenes/a.pix3scene': scene(''),
      'node_modules/@pix3/runtime/package.json': JSON.stringify({
        name: '@pix3/runtime',
        version: '1.6.2',
      }),
    });
    const one = await runSmoke({ projectRoot: root, scene: 'scenes/a.pix3scene' });
    expect(one).toMatchObject({ ok: false, code: 'E_RUNTIME_VERSION' });
    expect(isSmokeFailure(one) && one.reason).toContain('1.6.2');
    expect(smokeExitCode(one)).toBe(2);
    expect(await runSmokeSet({ projectRoot: root })).toMatchObject({ code: 'E_RUNTIME_VERSION' });
  });

  describe('no scene argument: which scenes run', () => {
    // A recipe's shape: a menu (the manifest's entry scene) that never leaves itself headless, and
    // the game, whose onStart throws. The old default ran only the menu and smoked green (D1).
    const recipe = (): string =>
      project({
        'pix3project.yaml': `${MANIFEST}defaultExportScenePath: scenes/menu.pix3scene\n`,
        // The menu names the game as its PLAY target: a changeScene, not a dependency.
        'scenes/menu.pix3scene': scene(
          component('user:MenuFlow'),
          `      - id: play
        type: Group2D
        name: Play
        properties:
          target: res://scenes/main.pix3scene
`
        ),
        'scenes/main.pix3scene': scene(
          component('user:GameBoom'),
          `      - id: coin
        instance: res://scenes/prefabs/coin.pix3scene
`
        ),
        'scenes/prefabs/coin.pix3scene': scene(component('user:CoinSpin')),
        'scenes/ui/result.pix3scene': scene(''),
        'scripts/MenuFlow.ts': script(
          'MenuFlow',
          '  onUpdate(): void {\n    this.frames += 1;\n  }'
        ),
        'scripts/CoinSpin.ts': script(
          'CoinSpin',
          '  onUpdate(): void {\n    this.frames += 1;\n  }'
        ),
        'scripts/GameBoom.ts': script(
          'GameBoom',
          "  onStart(): void {\n    throw new Error('game start broke');\n  }"
        ),
        'scripts/util.ts': 'export const two = 2;\n',
        'design/recipe.md': '# notes\n',
      });

    it('without git: every top-level scene, the game first, and the throw in the game fails the run', async () => {
      const root = recipe();
      const set = (await runSmokeSet({
        projectRoot: root,
        frames: 5,
        changedFiles: null,
      })) as SmokeRunSet;
      expect(set).toMatchObject({ ok: false, selection: 'all' });
      expect(set.runs.map(run => run.scene)).toEqual([
        'scenes/main.pix3scene',
        'scenes/menu.pix3scene',
      ]);
      expect(set.runs.map(run => smokeExitCode(run))).toEqual([1, 0]);
      expect(smokeSetExitCode(set)).toBe(1);
      const human = formatSmokeSetHuman(set, root);
      expect(human).toMatch(/scenes\/main\.pix3scene\s+FAILED — 5 frames, 1 error/);
      expect(human).toMatch(/scenes\/menu\.pix3scene\s+ok — 5 frames, 0 errors/);
      expect(human).toContain('Error: game start broke');
    });

    it('changed files pick the scenes they reach: a script, a prefab, the scene itself', () => {
      const root = recipe();
      const pick = (changedFiles: string[] | null) =>
        selectScenesFor({ projectRoot: root, changedFiles });
      expect(pick(['scripts/GameBoom.ts'])).toMatchObject({
        mode: 'changed',
        scenes: ['scenes/main.pix3scene'],
      });
      expect(pick(['scenes/prefabs/coin.pix3scene'])).toMatchObject({
        scenes: ['scenes/main.pix3scene'],
      });
      expect(pick(['scripts/CoinSpin.ts'])).toMatchObject({ scenes: ['scenes/main.pix3scene'] });
      expect(pick(['scripts/MenuFlow.ts'])).toMatchObject({
        mode: 'changed',
        scenes: ['scenes/menu.pix3scene'],
      });
      expect(pick(['scenes/menu.pix3scene', 'scripts/GameBoom.ts'])).toMatchObject({
        scenes: ['scenes/main.pix3scene', 'scenes/menu.pix3scene'],
      });
      // Nothing to narrow it down with, or a change that reaches no scene: everything, never a guess.
      expect(pick([])).toMatchObject({ mode: 'all' });
      expect(pick(['design/recipe.md'])).toMatchObject({ mode: 'all' });
      expect(pick(['scripts/util.ts', 'scripts/MenuFlow.ts'])).toMatchObject({
        mode: 'all',
        reason: expect.stringContaining('scripts/util.ts'),
      });
      expect(pick(['pix3project.yaml', 'scripts/MenuFlow.ts'])).toMatchObject({ mode: 'all' });
      // A linked package copy or a dependency is not project code: it neither widens the run to
      // everything nor counts as a change (`.yalc/**` alone = nothing changed).
      expect(
        pick([
          '.yalc/@pix3/runtime/src/nodes/Node2D.ts',
          'node_modules/x/index.js',
          'scripts/MenuFlow.ts',
        ])
      ).toMatchObject({
        mode: 'changed',
        scenes: ['scenes/menu.pix3scene'],
        changed: ['scripts/MenuFlow.ts'],
      });
      expect(pick(['.yalc/@pix3/runtime/src/nodes/Node2D.ts'])).toMatchObject({
        mode: 'all',
        reason: expect.stringContaining('nothing changed'),
      });
      // A unit test next to the scripts is not game code either: it neither reaches a scene nor
      // counts as an orphan script that widens the run.
      expect(pick(['scripts/GameBoom.spec.ts', 'scripts/MenuFlow.ts'])).toMatchObject({
        mode: 'changed',
        scenes: ['scenes/menu.pix3scene'],
      });
      expect(
        selectScenesFor({ projectRoot: root, changedFiles: ['scripts/MenuFlow.ts'], all: true })
      ).toMatchObject({
        mode: 'all',
      });
      expect(
        selectScenesFor({ projectRoot: root, changedFiles: null, changedOnly: true })
      ).toMatchObject({
        code: 'E_SMOKE_NO_SCENE',
      });
      expect(
        selectScenesFor({ projectRoot: root, changedFiles: [], changedOnly: true })
      ).toMatchObject({
        code: 'E_SMOKE_NO_SCENE',
      });
    });

    it('reads an instance path and a script export the way the loader and the registry do', () => {
      const root = project({
        'scenes/main.pix3scene': scene(
          component('user:Boss'),
          `      - id: bat
        instance: ./scenes/bat.pix3scene
`
        ),
        'scenes/bat.pix3scene': scene(''),
        'scripts/boss.ts':
          "import { Script } from '@pix3/runtime';\nclass Impl extends Script {}\nexport { Impl as Boss };\n",
      });
      // Before: `./scenes/bat…` was not normalised (bat ran as a top-level scene of its own) and
      // `export { Impl as Boss }` reached no scene (a change to it widened the run to everything).
      expect(selectScenesFor({ projectRoot: root, changedFiles: null })).toMatchObject({
        scenes: ['scenes/main.pix3scene'],
      });
      expect(
        selectScenesFor({ projectRoot: root, changedFiles: ['scripts/boss.ts'] })
      ).toMatchObject({ mode: 'changed', scenes: ['scenes/main.pix3scene'] });
    });

    it('asks git: an uncommitted edit to a game script smokes the game, not the menu', () => {
      const root = recipe();
      const git = (...args: string[]) =>
        execFileSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
          stdio: 'ignore',
        });
      try {
        git('init', '-q');
      } catch {
        return; // no git on this machine: the fallback is covered above
      }
      git('add', '-A');
      git('commit', '-q', '-m', 'baseline');
      expect(selectScenesFor({ projectRoot: root })).toMatchObject({
        mode: 'all',
        reason: expect.stringContaining('nothing changed'),
      });
      write(root, { 'scripts/GameBoom.ts': script('GameBoom', '  onStart(): void {}') });
      expect(selectScenesFor({ projectRoot: root })).toMatchObject({
        mode: 'changed',
        scenes: ['scenes/main.pix3scene'],
        changed: ['scripts/GameBoom.ts'],
      });
      write(root, { 'scripts/Extra.ts': 'export const x = 1;\n' });
      expect(selectScenesFor({ projectRoot: root })).toMatchObject({ mode: 'all' });
    });

    it('prefabs, .prefab files and scenes/ui are never run on their own', async () => {
      const root = project({
        'levels/start.pix3scene': scene(
          `      - id: enemy
        instance: res://things/enemy.prefab
`
        ),
        'scenes/prefabs/coin.pix3scene': scene(''),
        'scenes/ui/result.pix3scene': scene(''),
        // A .prefab is only ever instanced or spawned, wherever it lives.
        'things/enemy.prefab': scene(''),
        'things/spawned.prefab': scene(''),
      });
      const set = (await runSmokeSet({
        projectRoot: root,
        frames: 1,
        changedFiles: null,
      })) as SmokeRunSet;
      expect(set.runs.map(run => run.scene)).toEqual(['levels/start.pix3scene']);
      expect(set.ok).toBe(true);
      // A changed .prefab smokes the scenes that instance it.
      expect(
        selectScenesFor({ projectRoot: root, changedFiles: ['things/enemy.prefab'] })
      ).toMatchObject({ mode: 'changed', scenes: ['levels/start.pix3scene'] });
    });
  });

  it('E_EDITOR_UNSYNCED when a live editor cannot flush; --no-sync reads the disk', async () => {
    const root = project({
      'scenes/main.pix3scene': scene(''),
    });
    const server = createServer((req, res) => {
      res.setHeader('Content-Type', 'application/json');
      if (req.url?.endsWith('/__pix3/api/hello')) {
        res.end('{"root":"/no/such/root","revision":"r1","versions":{"plugin":"2.0.0"}}');
      } else res.end('{"ok":false,"reason":"timeout","editor":true}');
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    const port = typeof address === 'object' && address ? address.port : 0;
    write(root, {
      '.pix3/dev.json': JSON.stringify({ url: `http://127.0.0.1:${port}/`, port, pid: 0 }),
    });
    try {
      let out = '';
      const io = { cwd: root, stdout: (text: string) => void (out += text), stderr: () => {} };
      expect(await runSmokeCli(['scenes/main.pix3scene', '--json', '--frames', '2'], io)).toBe(2);
      expect(JSON.parse(out)).toMatchObject({ ok: false, code: 'E_EDITOR_UNSYNCED' });
      expect((JSON.parse(out) as { reason: string }).reason).toContain('timeout');
      out = '';
      expect(
        await runSmokeCli(['scenes/main.pix3scene', '--json', '--frames', '2', '--no-sync'], io)
      ).toBe(0);
      expect(JSON.parse(out)).toMatchObject({ ok: true, frames: 2 });
    } finally {
      server.close();
    }
  }, 60_000);

  it('CLI: --json output, exit codes, usage errors', async () => {
    const root = project({
      'scenes/main.pix3scene': scene(component('user:StartBoom')),
      'scripts/StartBoom.ts': script(
        'StartBoom',
        "  onStart(): void {\n    throw new Error('nope');\n  }"
      ),
    });
    let out = '';
    const io = { cwd: root, stdout: (text: string) => void (out += text), stderr: () => {} };
    expect(await runSmokeCli(['scenes/main.pix3scene', '--json', '--frames', '2'], io)).toBe(1);
    const json = JSON.parse(out) as SmokeReport;
    expect(json).toMatchObject({
      ok: false,
      frames: 2,
      errors: [{ frame: 0, script: 'user:StartBoom' }],
    });
    expect(json.errors[0].stack).not.toContain(root);

    out = '';
    expect(await runSmokeCli(['--all', '--json', '--frames', '2'], io)).toBe(1);
    const set = JSON.parse(out) as SmokeRunSet;
    expect(set).toMatchObject({ ok: false, selection: 'all', runs: [{ scene: MAIN, frames: 2 }] });

    expect(await runSmokeCli(['--frames', 'lots'], io)).toBe(2);
    expect(await runSmokeCli(['--all', '--changed'], io)).toBe(2);
    expect(await runSmokeCli(['scenes/main.pix3scene', '--all'], io)).toBe(2);
  });
});
