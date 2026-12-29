// @vitest-environment node
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { toClassicScriptHtml } from './classic-script.ts';
import { devSceneManifestSource } from './dev-manifest.ts';
import { parseProjectManifest, readProjectManifest } from './project-manifest.ts';
import { isPrefabPath, scanProject } from './scan.ts';
import { decideStrip, runtimeDependents } from './strip-decision.ts';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const project = (files: Record<string, string>): string => {
  const root = mkdtempSync(join(tmpdir(), 'pix3-scan-'));
  roots.push(root);
  for (const [path, content] of Object.entries(files)) {
    const absolute = join(root, ...path.split('/'));
    mkdirSync(dirname(absolute), { recursive: true });
    writeFileSync(absolute, content);
  }
  return root;
};

const manifest = (text = ''): ReturnType<typeof parseProjectManifest> =>
  parseProjectManifest(text, 'fixture');

describe('scanProject (plan §B.6 item 1)', () => {
  it('reads every text source outside node_modules/dist/.pix3 and collects mentions', async () => {
    const root = project({
      'scenes/main.pix3scene':
        'root:\n  - id: a\n    type: Slider2D\n    components:\n      - type: core:Follow\n',
      'src/game.ts': "import { GeometryMesh } from '@pix3/runtime';\nnew GeometryMesh();\n",
      'scripts/Hud.ts': 'export const x = 1; // mentions Checkbox2D\n',
      'scripts/Hud.spec.ts': 'Joystick2D',
      'node_modules/dep/index.js': 'Bar2D',
      'dist/index.html': 'PointLightNode',
      '.pix3/types/kit.d.ts': 'SpotLightNode',
      'package-lock.json': '{"NetworkService": 1}',
    });
    const scan = await scanProject({ root, resRoot: '.', manifest: manifest() });
    expect(scan.mentionedNames.has('Slider2D')).toBe(true);
    expect(scan.mentionedNames.has('core:Follow')).toBe(true);
    expect(scan.mentionedNames.has('GeometryMesh')).toBe(true);
    expect(scan.mentionedNames.has('Checkbox2D')).toBe(true);
    // Specs, declarations, node_modules, dist, .pix3 and lockfiles do not count.
    expect(scan.mentionedNames.has('Joystick2D')).toBe(false);
    expect(scan.mentionedNames.has('Bar2D')).toBe(false);
    expect(scan.mentionedNames.has('PointLightNode')).toBe(false);
    expect(scan.mentionedNames.has('SpotLightNode')).toBe(false);
    expect(scan.usesNetwork).toBe(false);
    expect(scan.textSourceCount).toBe(3);
  });

  it('reads single-file components, and tells an import of postprocessing from a mention', async () => {
    const root = project({
      'src/Hud.vue': '<script setup lang="ts">import { Bar2D } from "@pix3/runtime";</script>',
      'src/Menu.svelte': '<script>const kind = "Checkbox2D";</script>',
      'src/Page.astro': '---\nconst n = "Joystick2D";\n---',
      // The starter's package.json names postprocessing: a dependency list, not a use.
      'package.json': '{"dependencies":{"postprocessing":"^6.39.2"}}',
    });
    let scan = await scanProject({ root, resRoot: '.', manifest: manifest() });
    expect(scan.mentionedNames.has('Bar2D')).toBe(true);
    expect(scan.mentionedNames.has('Checkbox2D')).toBe(true);
    expect(scan.mentionedNames.has('Joystick2D')).toBe(true);
    expect(scan.usesPostProcessing).toBe(false);

    writeFileSync(
      join(root, 'src/fx.ts'),
      "import { EffectComposer } from 'postprocessing';\nexport const fx = EffectComposer;\n"
    );
    scan = await scanProject({ root, resRoot: '.', manifest: manifest() });
    expect(scan.importedSpecifiers.has('postprocessing')).toBe(true);
    expect(scan.usesPostProcessing).toBe(true);

    // A dependency's import counts the same.
    rmSync(join(root, 'src/fx.ts'));
    scan = await scanProject({
      root,
      resRoot: '.',
      manifest: manifest(),
      dependencies: {
        mentionedNames: new Set(['netNodes']),
        importedSpecifiers: new Set(['postprocessing']),
      },
    });
    expect(scan.usesPostProcessing).toBe(true);
    expect(scan.usesNetwork).toBe(true);
  });

  it('ships every scene and prefab, what they reference, and expands directories', async () => {
    const root = project({
      'scenes/main.pix3scene':
        'root:\n  - id: a\n    type: Sprite2D\n    properties:\n      texture: res://sprites/hero.png\n  - id: p\n    instance: res://prefabs/coin.pix3scene\n',
      'prefabs/coin.pix3scene':
        'root:\n  - id: c\n    type: AnimatedSprite2D\n    properties:\n      animation: res://anims/spin.pix3anim\n',
      'anims/spin.pix3anim': '{"frames":["res://frames/a.png","res://frames/b.png"]}',
      'scripts/Fx.ts':
        'const BASE = `res://sfx/boom/ex${i}.png`;\nconst dir = "res://levels";\n' +
        // A list in one string: the scan splits it at `,` (it read one path and shipped neither).
        "const pair = 'res://pair/a.png,res://pair/b.png';\n",
      'pair/a.png': 'a',
      'pair/b.png': 'b',
      'sprites/hero.png': 'png',
      'frames/a.png': 'a',
      'frames/b.png': 'b',
      'sfx/boom/ex1.png': '1',
      'sfx/boom/ex2.png': '2',
      // A source/licence note beside the art (AGENTS.md asks for one) is not shipped.
      'sfx/boom/SOURCES.md': 'hand-made',
      'sfx/boom/LICENSE': 'CC0',
      'levels/1.pix3scene': 'root: []\n',
      'levels/2.pix3scene': 'root: []\n',
      'sprites/unused.png': 'x',
      'README.md': 'not shipped',
    });
    const scan = await scanProject({ root, resRoot: '.', manifest: manifest() });
    expect(scan.assetPaths).toEqual([
      'anims/spin.pix3anim',
      'frames/a.png',
      'frames/b.png',
      'levels/1.pix3scene',
      'levels/2.pix3scene',
      'pair/a.png',
      'pair/b.png',
      'prefabs/coin.pix3scene',
      'scenes/main.pix3scene',
      'sfx/boom/ex1.png',
      'sfx/boom/ex2.png',
      'sprites/hero.png',
    ]);
    expect(scan.scenePaths).toEqual([
      'levels/1.pix3scene',
      'levels/2.pix3scene',
      'scenes/main.pix3scene',
    ]);
    expect(scan.entryScenePath).toBe('scenes/main.pix3scene');
    expect(scan.netKindPrefabs).toEqual(['prefabs/coin.pix3scene']);
    expect(scan.warnings).toEqual([]);
  });

  it('ships the directory a path built by a script starts in, however the script spells it', async () => {
    const root = project({
      'scenes/main.pix3scene':
        'root:\n  - id: a\n    config:\n      folder: res://yaml/ # the cards\n' +
        '      sets: [{ dir: res://flow/one/, count: 2 }, { dir: res://flow/two/tile- }]\n' +
        '      tight: [{dir: res://flow/three/}, {picture: {url: res://sprites/used.png}}]\n',
      'scripts/Pictures.ts': [
        "/* The cards. */ const DIR = 'res://constant/';",
        "const icon = (name: string) => 'res://plus/' + name + '.svg';",
        "const cell = (kind: number) => 'res://head/cells/cell-' + kind + '.png';",
        "const size = (big: boolean) => (big ? 'res://big/' : 'res://small/');",
        'const template = (name: string) => `res://template/` + name;',
        'const inside = (name: string) => `url(res://inside/${name}.png)`;',
        "const dotted = (name: string) => 'res://v1.2/' + name;",
        // The disk tells a directory from the head of a name, and a file from both.
        "const directory = 'res://sprites/npc';",
        "const file = 'res://data/blob';",
        // More after the quote: neither the folder of that name nor the dot ends the path.
        "const tile = (kind: number) => 'res://tiles/hex' + kind + '.png';",
        "const sheet = 'res://sheets/v2.1' +\n  '.png';",
        "const inFolder = (name: string) => 'res://folder/in' + '/' + name;",
        "label.text = 'Card # 1 // 2'; card.texturePath = 'res://cards/c-' + 1;",
        // Texts beside the pictures are notes, but for those the path itself asks for.
        'const level = (n: number) => `res://levels/level-${n}.txt`;',
        "const page = (id: string) =>\n  'res://story/' +\n  id +\n  '.md';",
        "const mission = (n: number) => `res://missions/${String(n).padStart(2, '0')}.txt`;",
        "const intro = (n: number) => 'res://intro/' + pad(String(n), 2) + '.txt';",
        "const rule = (n: number) => 'res://rules/pages' + '/' + n + '.txt';",
        "const scroll = (n: number) => 'res://scrolls' + '/' + n + '.txt';",
        "const twice = (n: number) => 'res://twice/' + '/' + n;",
        // Named on its own as well: its texts ship all the same.
        "const MISSIONS = 'res://missions';",
        // A name that goes on is not the directory called like its start.
        "const world = (w: string) => `res://worlds/world${w}` + '/tile-' + 1 + '.png';",
        // No licence, for all its name.
        "const popup = (kind: string) => 'res://popups/' + kind + '.png';",
        // The full name of a file: what follows makes no other name of it.
        "const fresh = 'res://fresh/a.png' + '?v=1';",
      ].join('\n'),
      'data/sets.json': '{"dir":"res://json/"}',
      // One line, longer than the scan looks back.
      'data/worlds.json': JSON.stringify([{ note: 'World # 1 '.repeat(60), dir: 'res://world/' }]),
      'yaml/1.png': '1',
      'flow/one/1.png': '1',
      'flow/two/tile-1.png': '1',
      'flow/three/1.png': '1',
      'sprites/used.png': '1',
      'constant/1.png': '1',
      'plus/1.svg': '1',
      'head/cells/cell-1.png': '1',
      'head/cells/cell-': 'the start of a name all the same',
      'head/other.png': 'not in the directory the path starts in',
      'big/1.png': '1',
      'small/1.png': '1',
      'template/1.png': '1',
      'inside/1.png': '1',
      'v1.2/1.png': '1',
      'sprites/npc/1.png': '1',
      'sprites/unused.png': 'x',
      'data/blob': 'b',
      'json/1.png': '1',
      'json/SOURCES.md': 'hand-made',
      'json/.DS_Store': 'x',
      'tiles/hex/plain.png': '1',
      'tiles/hex1.png': '1',
      'sheets/v2.1.png': '1',
      'folder/in/1.png': '1',
      'folder/out.png': 'not in the directory the path goes on in',
      'cards/c-1.png': '1',
      'world/1.png': '1',
      'missions/01.txt': '#..#',
      'intro/01.txt': 'Once',
      'levels/level-1.txt': '#..#',
      'levels/level-1.png': '1',
      'levels/SOURCES.txt': 'hand-made',
      'story/one.md': 'Once',
      'rules/pages/1.txt': 'Once',
      'rules/draft.png': 'not in the directory the path goes on in',
      'scrolls/1.txt': 'Once',
      'scrolls/back.png': '1',
      'twice/1.png': '1',
      'worlds/world/tile-1.png': '1',
      'worlds/world2/tile-1.png': '1',
      'popups/notice.png': '1',
      'popups/LICENSE.html': 'CC0',
      'popups/LICENSE-CC-BY-4.0': 'by',
      'fresh/a.png': '1',
      'fresh/b.png': 'nobody names it',
    });
    const scan = await scanProject({ root, resRoot: '.', manifest: manifest() });
    expect(scan.assetPaths).toEqual([
      'big/1.png',
      'cards/c-1.png',
      'constant/1.png',
      'data/blob',
      'flow/one/1.png',
      'flow/three/1.png',
      'flow/two/tile-1.png',
      'folder/in/1.png',
      'fresh/a.png',
      'head/cells/cell-',
      'head/cells/cell-1.png',
      'inside/1.png',
      'intro/01.txt',
      'json/1.png',
      'levels/level-1.png',
      'levels/level-1.txt',
      'missions/01.txt',
      'plus/1.svg',
      'popups/notice.png',
      'rules/pages/1.txt',
      'scenes/main.pix3scene',
      'scrolls/1.txt',
      'scrolls/back.png',
      'sheets/v2.1.png',
      'small/1.png',
      'sprites/npc/1.png',
      'sprites/used.png',
      'story/one.md',
      'template/1.png',
      'tiles/hex/plain.png',
      'tiles/hex1.png',
      'twice/1.png',
      'v1.2/1.png',
      'world/1.png',
      'worlds/world/tile-1.png',
      'worlds/world2/tile-1.png',
      'yaml/1.png',
    ]);
    expect(scan.warnings).toEqual([]);
  });

  it('reports a built path that starts in no directory, and never ships the root for one', async () => {
    const root = project({
      'scenes/main.pix3scene': 'root:\n  - id: a\n    config:\n      folder: res://nowhere\n',
      'scripts/Lost.ts': [
        "const slash = (name: string) => 'res://lost/' + name;",
        'const interpolated = (at: number) => `res://gone/${names[at]}.png`;',
        // Its directory holds a note only.
        "const planned = (name: string) => 'res://planned/' + name;",
        // This one holds texts, and stands in a directory that has pictures.
        "const LEVELS = 'res://data/levels';",
        // One level up is another directory, not the one the script names.
        "const nested = (name: string) => 'res://sprites/none/' + name;",
        "const apart = (name: string) => 'res://sprites/away' + '/' + name + '.png';",
        // Named like build output, which no build takes in.
        "const house = (name: string) => 'res://sprites/build/' + name;",
        "const inRoot = (kind: number) => 'res://cell-' + kind + '.png';",
        'const inRootToo = (kind: number) => `res://tile-${kind}.png`;',
      ].join('\n'),
      'sprites/a.png': 'a',
      'sprites/build/house.png': 'h',
      'planned/SOURCES.md': 'to be drawn',
      'data/levels/1.txt': '#..#',
      'data/big.png': 'nobody names it',
      'cell-1.png': '1',
      'tile-1.png': '1',
    });
    const scan = await scanProject({ root, resRoot: '.', manifest: manifest() });
    expect(scan.assetPaths).toEqual(['scenes/main.pix3scene']);
    expect(scan.warnings).toEqual(
      [
        'cell-',
        'data/levels (.md and .txt notes only, which do not ship)',
        'gone/',
        'lost/',
        'nowhere',
        'planned/ (.md and .txt notes only, which do not ship)',
        'sprites/away/',
        'sprites/build/ (no directory of that name ships: rename it)',
        'sprites/none/',
        'tile-',
      ].map(path => `Referenced resource not found: res://${path}`)
    );
  });

  it('takes a comment, a placeholder and a prefix test for no reference', async () => {
    const root = project({
      'level-1.pix3scene': [
        'root: []',
        '# folder: res://sprites/',
        '# old: res://old/',
        'about: |',
        '  The pictures were in res://old/',
        'note: res://old/ went away',
      ].join('\n'),
      'scripts/Prose.ts': [
        "// 'res://sprites/' + name, once 'res://old/' + name (see res://old/cell-).",
        '/** Pictures of `res://sprites/`, or `res://old/`. */',
        '/*',
        " * const DIR = 'res://sprites/';",
        " * const OLD = 'res://old/';",
        ' */',
        "const hints = ['res://…', 'res://...', 'res://path/to/pictures', 'res://<name>'];",
        "const inside = ['res://sprites/…', 'res://sprites/...', 'res://sprites/<name>', 'res://sprites/*'];",
        "const isOwn = (path: string) => path.startsWith('res://') && !path.startsWith('res://old/');",
        "const own = (path: string) => path.replace('res://old/', '');",
        "const named = (path: string) => path.replaceAll('res://sprites/', '').split('res://old/');",
        "const at = (path: string) => path.indexOf('res://old/') + 'res://sprites/'.length;",
        "const isDir = (path: string) => path === 'res://sprites/' || path !== 'res://old/';",
        "const same = (path: string) => 'res://sprites/' === path || path?.startsWith?.('res://old/');",
        "const cut = (path: string) => path.endsWith('res://old/') || path.lastIndexOf('res://sprites/');",
        "switch (dir) { case 'res://sprites/': case 'res://old/': break; }",
        "const url = (path: string) => ['res://' + path, `res://${path}`];",
        String.raw`console.warn('res://old/ is empty', "{\"dir\":\"res://old/\"}");`,
        "throw new Error('Put the pictures into res://sprites/ or res://old/');",
        // Every scene ships, so this one in the root is no hole.
        "const level = (n: number) => 'res://level-' + n + '.pix3scene';",
      ].join('\n'),
      // Russian as Python writes it: an open string of escapes, each of them read once. Read in
      // every way there is, they take minutes.
      'data/about.json': `{"about":"${String.raw`\u0430`.repeat(28)} res://sprites/ res://old/"}`,
      // Nor is a long run of braces read again from each of them.
      'data/braces.json': `{"about":"res://old/${'}'.repeat(200_000)}x"}`,
      'sprites/a.png': 'a',
    });
    const scan = await scanProject({ root, resRoot: '.', manifest: manifest() });
    expect(scan.assetPaths).toEqual(['level-1.pix3scene']);
    expect(scan.warnings).toEqual([]);
  });

  it("reads no page in Vite's public folder, and still its data and its files", async () => {
    const root = project({
      'scenes/main.pix3scene': 'root: []\n',
      'public/privacy.html':
        '<p>No network, no storage.</p><img src="res://sprites/gone.png">' +
        '<script type="module">import \'postprocessing\';</script>',
      'public/privacy.css': '.network { color: red }',
      // What a script fetches: the names of nodes and pictures in it are the game's.
      'public/levels.json': '{"kind":"Slider2D","texture":"res://sprites/a.png"}',
      'public/logo.png': 'l',
      'sprites/a.png': 'a',
      'scripts/Hud.ts': "export const LOGO = 'res://public/logo.png';\n",
    });
    const publicDir = join(root, 'public');
    let scan = await scanProject({ root, resRoot: '.', publicDir, manifest: manifest() });
    expect(scan.usesNetwork).toBe(false);
    expect(scan.mentionedNames.has('storage')).toBe(false);
    expect(scan.usesPostProcessing).toBe(false);
    expect(scan.mentionedNames.has('Slider2D')).toBe(true);
    expect(scan.textSourceCount).toBe(3);
    expect(scan.assetPaths).toEqual(['public/logo.png', 'scenes/main.pix3scene', 'sprites/a.png']);
    expect(scan.warnings).toEqual([]);

    // `publicDir: false` (resolved to ''): a folder of that name is the project's like any other.
    scan = await scanProject({ root, resRoot: '.', publicDir: '', manifest: manifest() });
    expect(scan.usesNetwork).toBe(true);
    expect(scan.textSourceCount).toBe(5);

    // `res://` itself in there.
    const assets = project({
      'public/privacy.html': '<p>No network, no storage.</p>',
      'public/assets/scenes/main.pix3scene': 'root: []\n',
      'public/assets/levels.json': '{"kind":"Slider2D","texture":"res://a.png"}',
      'public/assets/a.png': 'a',
    });
    scan = await scanProject({
      root: assets,
      resRoot: 'public/assets',
      publicDir: join(assets, 'public'),
      manifest: manifest(),
    });
    expect(scan.usesNetwork).toBe(false);
    expect(scan.mentionedNames.has('Slider2D')).toBe(true);
    expect(scan.assetPaths).toEqual(['a.png', 'scenes/main.pix3scene']);
  });

  it('honours resRoot: scenes live under it, paths are res://-relative', async () => {
    const root = project({
      'src/assets/scenes/main.pix3scene':
        'root:\n  - id: a\n    type: Sprite2D\n    properties:\n      texture: res://textures/a.png\n',
      'src/assets/textures/a.png': 'a',
      'src/main.ts': "console.log('res://textures/missing.png')",
    });
    const scan = await scanProject({ root, resRoot: 'src/assets', manifest: manifest() });
    expect(scan.scenePaths).toEqual(['scenes/main.pix3scene']);
    expect(scan.assetPaths).toEqual(['scenes/main.pix3scene', 'textures/a.png']);
    expect(scan.warnings).toEqual(['Referenced resource not found: res://textures/missing.png']);
  });

  it('adds fonts, declared locale tables with their sprites and voices, and atlas pages (no packed atlas)', async () => {
    const root = project({
      'pix3project.yaml': '',
      'scenes/main.pix3scene':
        'root:\n  - id: s\n    type: SpineSkeleton2D\n    properties:\n      atlasPath: res://spine/hero.atlas\n  - id: fx\n    type: PostProcess\n',
      'spine/hero.atlas': '\nhero.png\nsize: 1024,1024\n\nregion\n  bounds: 1,2,3,4\n',
      'spine/hero.png': 'p',
      'fonts/nunito.woff2': 'f',
      'locales/en.json': '{"strings":{},"sprites":{"logo":"res://sprites/logo-en.png"}}',
      'locales/ru.json':
        '{"strings":{},"sprites":{"logo":"res://sprites/logo-ru.png"},"voices":{"hi":{"file":"res://audio/hi-ru.wav","seconds":1}}}',
      'audio/hi-ru.wav': 'v',
      'locales/de.json': '{"strings":{}}',
      'sprites/logo-en.png': 'e',
      'sprites/logo-ru.png': 'r',
      'assets/.atlas/atlas-manifest.json':
        '{"formatVersion":1,"sheets":[{"id":"s0","file":"s0.png"}]}',
      'assets/.atlas/s0.png': 's',
    });
    const scan = await scanProject({
      root,
      resRoot: '.',
      manifest: manifest(
        'fonts:\n  - family: Nunito\n    path: fonts/nunito.woff2\nlocalization:\n  defaultLocale: en\n  locales: [en, ru]\n'
      ),
    });
    expect(scan.usesSpine).toBe(true);
    expect(scan.usesPostProcessing).toBe(true);
    expect(scan.assetPaths).toContain('fonts/nunito.woff2');
    expect(scan.assetPaths).toContain('spine/hero.png');
    expect(scan.assetPaths).toContain('locales/en.json');
    expect(scan.assetPaths).toContain('locales/ru.json');
    expect(scan.assetPaths).not.toContain('locales/de.json');
    expect(scan.assetPaths).toContain('sprites/logo-ru.png');
    expect(scan.assetPaths).toContain('audio/hi-ru.wav');
    // Nothing in 2.x writes a packed atlas and the player does not read one (P26): an unreferenced
    // `assets/.atlas/` is not shipped.
    expect(scan.assetPaths).not.toContain('assets/.atlas/atlas-manifest.json');
    expect(scan.assetPaths).not.toContain('assets/.atlas/s0.png');
    expect(scan.localization).toEqual({ defaultLocale: 'en', locales: ['en', 'ru'] });
  });

  it('discovers locales/ when the manifest has no block, en first', async () => {
    const root = project({
      'scenes/main.pix3scene': 'root: []\n',
      'locales/ru.json': '{}',
      'locales/en.json': '{}',
    });
    const scan = await scanProject({ root, resRoot: '.', manifest: manifest() });
    expect(scan.localization).toEqual({ defaultLocale: 'en', locales: ['en', 'ru'] });
    expect(scan.assetPaths).toContain('locales/ru.json');
  });

  it('resolves the entry scene: option, then the manifest, then scenes/main, then the first', async () => {
    const files = {
      'scenes/b.pix3scene': 'root: []\n',
      'scenes/a.pix3scene': 'root: []\n',
      'scenes/ui/end.pix3scene': 'root: []\n',
      'prefabs/x.pix3scene': 'root: []\n',
    };
    let scan = await scanProject({ root: project(files), resRoot: '.', manifest: manifest() });
    expect(scan.scenePaths).toEqual(['scenes/a.pix3scene', 'scenes/b.pix3scene']);
    expect(scan.entryScenePath).toBe('scenes/a.pix3scene');

    scan = await scanProject({
      root: project(files),
      resRoot: '.',
      manifest: manifest('defaultExportScenePath: res://scenes/b.pix3scene\n'),
    });
    expect(scan.entryScenePath).toBe('scenes/b.pix3scene');

    scan = await scanProject({
      root: project(files),
      resRoot: '.',
      manifest: manifest('defaultExportScenePath: scenes/gone.pix3scene\n'),
      entryScene: 'res://scenes/a.pix3scene',
    });
    expect(scan.entryScenePath).toBe('scenes/a.pix3scene');

    scan = await scanProject({
      root: project({ ...files, 'scenes/main.pix3scene': 'root: []\n' }),
      resRoot: '.',
      manifest: manifest('defaultExportScenePath: scenes/gone.pix3scene\n'),
      entryScene: 'scenes/nope.pix3scene',
    });
    expect(scan.entryScenePath).toBe('scenes/main.pix3scene');
    expect(scan.warnings).toEqual([
      'Requested entry scene is not a project scene: scenes/nope.pix3scene',
      'defaultExportScenePath is not a project scene: scenes/gone.pix3scene',
    ]);
  });

  it('dev and build boot the same entry scene, a missing pix3({ entryScene }) included', async () => {
    const scenes = {
      'scenes/main.pix3scene': 'root: []\n',
      'scenes/level.pix3scene': 'root: []\n',
      'scenes/a.pix3scene': 'root: []\n',
    };
    const cases: { manifest: string; entryScene: string | null; expected: string }[] = [
      // The case that differed: a missing option fell back to scenes/main in dev only.
      {
        manifest: 'defaultExportScenePath: res://scenes/level.pix3scene\n',
        entryScene: 'scenes/missing.pix3scene',
        expected: 'scenes/level.pix3scene',
      },
      {
        manifest: 'defaultExportScenePath: res://scenes/level.pix3scene\n',
        entryScene: 'res://scenes/a.pix3scene',
        expected: 'scenes/a.pix3scene',
      },
      {
        manifest: 'defaultExportScenePath: scenes/gone.pix3scene\n',
        entryScene: 'scenes/missing.pix3scene',
        expected: 'scenes/main.pix3scene',
      },
      { manifest: '', entryScene: null, expected: 'scenes/main.pix3scene' },
    ];
    for (const { manifest: text, entryScene, expected } of cases) {
      const root = project({ ...scenes, 'pix3project.yaml': text });
      const scan = await scanProject({
        root,
        resRoot: '.',
        manifest: readProjectManifest(root),
        entryScene,
      });
      const devWarnings: string[] = [];
      const dev = await devSceneManifestSource({
        root,
        resRoot: '.',
        entryScene,
        base: '/',
        warn: line => devWarnings.push(line),
      });
      expect(scan.entryScenePath, `${text} ${entryScene}`).toBe(expected);
      expect(dev).toContain(`export const activeScenePath = ${JSON.stringify(expected)};`);
      expect(devWarnings).toEqual(
        scan.warnings.filter(line => /entry scene|defaultExport/.test(line))
      );
    }
  });

  it('classifies prefabs by folder and extension', () => {
    expect(isPrefabPath('prefabs/coin.pix3scene')).toBe(true);
    expect(isPrefabPath('scenes/ui/result.pix3scene')).toBe(true);
    expect(isPrefabPath('things/enemy.prefab')).toBe(true);
    expect(isPrefabPath('scenes/main.pix3scene')).toBe(false);
  });
});

describe('parseProjectManifest', () => {
  it('normalises like the editor: defaults, clamps, platform quality, fonts, locales', () => {
    const info = parseProjectManifest(
      [
        'defaultExportScenePath: res://scenes/menu.pix3scene',
        'viewportBaseSize: { width: 10, height: 1920.4 }',
        'targetPlatform: mobile',
        'quality: { maxPixelRatio: 9 }',
        'fonts:',
        '  - { family: A, path: res://fonts/a.woff2 }',
        '  - { family: A, path: fonts/a.woff2 }',
        '  - { family: "", path: x }',
        'localization: { locales: [ru, en] }',
        'metadata: { projectName: "  Game  " }',
      ].join('\n'),
      'dir-name'
    );
    expect(info.projectName).toBe('Game');
    expect(info.defaultScenePath).toBe('scenes/menu.pix3scene');
    expect(info.viewportBaseSize).toEqual({ width: 64, height: 1920 });
    expect(info.quality).toEqual({ antialias: false, shadows: false, maxPixelRatio: 4 });
    expect(info.fonts).toEqual([
      { family: 'A', path: 'fonts/a.woff2', weight: 400, style: 'normal' },
    ]);
    expect(info.localization).toEqual({ defaultLocale: 'ru', locales: ['ru', 'en'] });
    expect(parseProjectManifest('', 'dir-name')).toMatchObject({
      projectName: 'dir-name',
      defaultScenePath: null,
      viewportBaseSize: { width: 1920, height: 1080 },
      quality: { antialias: true, shadows: true, maxPixelRatio: 2 },
      fonts: [],
      localization: null,
      autoloads: [],
      backButton: null,
    });
    expect(parseProjectManifest(':::bad', 'x').projectName).toBe('x');
    expect(parseProjectManifest('app: { backButton: true }', 'x').backButton).toBe(true);
    expect(parseProjectManifest('app: { backButton: yes-please }', 'x').backButton).toBeNull();
  });
});

describe('decideStrip (plan §B.6 item 2, N11)', () => {
  const withDeps = (deps: Record<string, Record<string, unknown>>): string =>
    project({
      'package.json': JSON.stringify({
        dependencies: Object.fromEntries(Object.keys(deps).map(name => [name, '*'])),
        devDependencies: { '@pix3/vite-plugin': '*' },
      }),
      ...Object.fromEntries(
        Object.entries(deps).map(([name, pkg]) => [
          `node_modules/${name}/package.json`,
          JSON.stringify({ name, ...pkg }),
        ])
      ),
      'node_modules/@pix3/vite-plugin/package.json': JSON.stringify({
        name: '@pix3/vite-plugin',
        peerDependencies: { '@pix3/runtime': '*' },
      }),
    });

  it('is on when no dependency depends on the runtime (own packages do not count)', () => {
    const root = withDeps({ three: {}, lit: { dependencies: { 'lit-html': '*' } } });
    expect(runtimeDependents(root)).toEqual([]);
    expect(decideStrip(undefined)).toEqual({ enabled: true, reason: null, keep: [] });
  });

  it('names the dependencies that declare @pix3/runtime in deps or peerDeps (parsed by N11)', () => {
    const root = withDeps({
      'game-kit': { peerDependencies: { '@pix3/runtime': '*' } },
      'ui-pack': { dependencies: { '@pix3/runtime': '*' } },
      three: {},
    });
    expect(runtimeDependents(root)).toEqual(['game-kit', 'ui-pack']);
    // Their named imports keep modules; nothing opaque → strip stays on.
    expect(decideStrip(undefined, { opaque: [] })).toEqual({
      enabled: true,
      reason: null,
      keep: [],
    });
  });

  it('is off, with the keep hint, when a dependency imports the runtime opaquely', () => {
    const opaque = ["game-kit/dist/index.js: import * as pix3 from '@pix3/runtime'"];
    const decision = decideStrip(undefined, { opaque });
    expect(decision.enabled).toBe(false);
    expect(decision.reason).toContain('game-kit/dist/index.js');
    expect(decision.reason).toContain('pix3({ strip: { keep:');
    expect(decision.reason).toContain('strip: true');
    // The owner names what it uses: strip stays on, the names are kept.
    const kept = decideStrip({ keep: ['GeometryMesh'] }, { opaque });
    expect(kept.enabled).toBe(true);
    expect(kept.keep).toEqual(['GeometryMesh']);
    expect(kept.reason).toContain('stripping anyway');
    expect(decideStrip(true, { opaque })).toEqual({
      enabled: true,
      reason: 'forced by pix3({ strip: true })',
      keep: [],
    });
  });

  it('strip: false wins; strip: { keep } with nothing opaque only adds names', () => {
    expect(decideStrip(false)).toEqual({
      enabled: false,
      reason: 'pix3({ strip: false })',
      keep: [],
    });
    expect(decideStrip({ keep: ['Slider2D'] })).toEqual({
      enabled: true,
      reason: 'keeping Slider2D by pix3({ strip: { keep } })',
      keep: ['Slider2D'],
    });
  });
});

describe('toClassicScriptHtml', () => {
  it('moves the inlined module script to the end of body as a classic script', () => {
    const out = toClassicScriptHtml(
      '<!doctype html><html><head><meta charset="utf-8"><script type="module" crossorigin>const u = import.meta.url; const r = import.meta.resolve ? 1 : 2; const h = import.meta.hot;</script><title>t</title></head><body><div id="app"></div></body></html>'
    );
    expect(out).toBe(
      '<!doctype html><html><head><meta charset="utf-8"><title>t</title></head><body><div id="app"></div><script>const u = document.baseURI; const r = undefined ? 1 : 2; const h = ({}).hot;</script>\n</body></html>'
    );
  });

  it('finds a head that carries attributes', () => {
    const out = toClassicScriptHtml(
      '<html><head data-x="1"><script type="module">go()</script></head><body><div id="app"></div></body></html>'
    );
    expect(out).toBe(
      '<html><head data-x="1"></head><body><div id="app"></div><script>go()</script>\n</body></html>'
    );
  });

  it('leaves a page without a head script alone', () => {
    const html = '<html><head></head><body><script src="a.js"></script></body></html>';
    expect(toClassicScriptHtml(html)).toBe(html);
  });
});
