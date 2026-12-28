// @vitest-environment node
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';

import { unzipSync } from 'fflate';
import { afterEach, describe, expect, it } from 'vitest';
import { build as viteBuild, createLogger, type InlineConfig, type Plugin } from 'vite';

import { pix3, type Pix3Options } from '../index.ts';
import {
  DOT_PNG,
  FIXTURE_FILES,
  FIXTURE_MANIFEST,
  GLTF_LIB,
  NAMED_IMPORT_LIB,
  NAMESPACE_IMPORT_LIB,
  POLYGON_LIB,
  SCENE_API_LIB,
  UNDECLARED_IMPORT_LIB,
  UNDECLARED_POLYGON_LIB,
  usesLibScript,
  writeFixtureProject,
  type FixtureProjectOptions,
} from '../test-support/build-fixture.ts';
import { buildRecordPath, type BuildRecord } from './record.ts';
import type { BuildReport } from './report.ts';

/**
 * `vite build` with `pix3()` on the fixture project (plan §B.6): the single-file html, the zip,
 * `build: false`, the strip decisions and the option handling — judged by what lands in
 * `dist/` and `.pix3/build.json`, not by the plugin's own log.
 */

/** `.pix3/build.json` as the build left it, or null (nothing but specs reads it back). */
const readBuildRecord = (root: string): BuildRecord | null => {
  try {
    return JSON.parse(readFileSync(buildRecordPath(root), 'utf8')) as BuildRecord;
  } catch {
    return null;
  }
};

const roots: string[] = [];
const BUILD_TIMEOUT_MS = 120_000;

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  delete process.env.PIX3_NO_SYNC;
});

const project = (files = FIXTURE_FILES, options: FixtureProjectOptions = {}): string => {
  const root = writeFixtureProject(files, options);
  roots.push(root);
  return root;
};

const runBuild = async (
  root: string,
  options: Pix3Options = {},
  extra: InlineConfig = {}
): Promise<string> => {
  await viteBuild({
    configFile: false,
    root,
    logLevel: 'silent',
    plugins: [pix3(options)],
    ...extra,
  });
  return join(root, 'dist');
};

const html = (dist: string): string => readFileSync(join(dist, 'index.html'), 'utf8');
const report = (root: string): BuildReport =>
  JSON.parse(readFileSync(readBuildRecord(root)?.report as string, 'utf8')) as BuildReport;

/**
 * The embedded bytes of one asset, decoded from the page: a binary asset is `base64`, a text one
 * (a scene as JSON, an SVG) its `text` — a string literal the minifier may have re-quoted.
 */
const embeddedAsset = (page: string, resPath: string): Buffer => {
  const key = resPath.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
  const binary = new RegExp(
    `${key}[\`"']?\\s*:\\s*\\{\\s*base64\\s*:\\s*[\`"']([A-Za-z0-9+/=]+)`
  ).exec(page);
  if (binary) return Buffer.from(binary[1], 'base64');
  const text = new RegExp(
    `${key}[\`"']?\\s*:\\s*\\{\\s*text\\s*:\\s*("(?:[^"\\\\]|\\\\.)*"|'(?:[^'\\\\]|\\\\.)*'|\`(?:[^\`\\\\]|\\\\.)*\`)`
  ).exec(page);
  if (!text) throw new Error(`${resPath} is not embedded`);
  // A JS string literal from the bundle under test (its own output, not foreign input).
  return Buffer.from(new Function(`return ${text[1]};`)() as string, 'utf8');
};

const withLib = (
  lib: Readonly<Record<string, string>>,
  fn: string,
  declared = true
): { files: Record<string, string | Buffer>; options: FixtureProjectOptions } => {
  const name = (JSON.parse(lib['package.json']) as { name: string }).name;
  return {
    files: {
      ...FIXTURE_FILES,
      'package.json': JSON.stringify({
        name: 'fixture',
        private: true,
        dependencies: declared ? { [name]: '*' } : {},
      }),
      'scripts/UsesLib.ts': usesLibScript(name, fn),
    },
    options: { packages: { [name]: lib } },
  };
};

describe('build: html (single file)', () => {
  it(
    'produces one classic-script index.html with the assets embedded and unmentioned modules stubbed',
    async () => {
      const root = project();
      const dist = await runBuild(root);
      const page = html(dist);

      // One artifact and its report: no chunks, no assets beside it.
      expect(readdirSync(dist).sort()).toEqual(['index.html', 'index.report.json']);
      // Classic script (DeepCore's compatibility rewrite), at the end of body, no ESM residue.
      expect(page).not.toMatch(/type="module"/);
      expect(page).not.toMatch(/crossorigin/);
      expect(page).not.toMatch(/import\.meta/);
      expect(page.indexOf('<div id="app">')).toBeLessThan(page.lastIndexOf('<script'));
      expect(page).toContain('</script>\n</body>');
      // The assets: the scene (as JSON — plan §B.6 item 4) and the sprite; nothing else.
      expect(page).toContain('"scenes/main.pix3scene"');
      expect(page).toContain(DOT_PNG.toString('base64'));
      expect(page).not.toContain('not shipped');
      const scene = JSON.parse(embeddedAsset(page, 'scenes/main.pix3scene').toString('utf8')) as {
        root: { id: string; children: { type: string }[] }[];
      };
      expect(scene.root[0].id).toBe('stage');
      expect(scene.root[0].children.map(child => child.type)).toEqual([
        'ColorRect2D',
        'Sprite2D',
        'Label2D',
      ]);
      expect(embeddedAsset(page, 'sprites/dot.png')).toEqual(DOT_PNG);
      // Strip: what the scene names stays, what nothing mentions is a stub (the throw survives
      // minification; the stub's comment does not).
      expect(page).toContain('Slider2D was stripped from this build');
      expect(page).toContain('NetworkService was stripped from this build');
      expect(page).not.toContain('ColorRect2D was stripped');
      expect(page).not.toContain('Label2D was stripped');
      // No PostProcess node: `postprocessing` resolved to the stub, not inlined.
      expect(page).toContain('postprocessing was stripped from this build');
      expect(page).not.toContain('EffectComposer.prototype');
      // No model: `GLTFLoader` is the stub. No YAML parser: the scenes are JSON.
      expect(page).toContain('GLTFLoader was stripped from this build');
      expect(page).not.toContain('KHR_materials');
      expect(page).not.toMatch(/YAMLParseError|LineCounter|composeDoc/);
      // The player's manifest from pix3project.yaml.
      expect(page).toMatch(/width:640,height:360|"width":640,"height":360/);
      // The dev tools are dev-only: neither the overlay, the editor link nor ?scene= ship.
      expect(page).not.toContain('pix3-debug-overlay');
      expect(page).not.toContain('pix3-editor-link');
      expect(page).not.toMatch(/get\(["'`]scene["'`]\)/);
      expect(page).not.toContain('Pix3 debug');
      expect(page).not.toMatch(/has\(["'`]debug["'`]\)/);

      const record = readBuildRecord(root);
      expect(record?.format).toBe('html');
      expect(record?.path).toBe(join(dist, 'index.html'));
      expect(record?.bytes).toBe(Buffer.byteLength(page));
      expect(record?.entryScene).toBe('scenes/main.pix3scene');
      expect(record?.assets).toBe(2);
      expect(record?.stripped).toContain('nodes/2D/UI/Slider2D');
      expect(record?.stripped).toContain('net/NetworkService');
      expect(record?.stripped).not.toContain('nodes/2D/ColorRect2D');
      expect(record?.report).toBe(join(dist, 'index.report.json'));

      // The report: sizes by group, the stubs, the assets — enough for "why is it this big".
      const sizes = report(root);
      expect(sizes.format).toBe('html');
      expect(sizes.bytes).toBe(record?.bytes);
      expect(sizes.gzipBytes).toBeGreaterThan(0);
      expect(sizes.gzipBytes).toBeLessThan(sizes.bytes);
      expect(sizes.compress).toEqual({ enabled: false });
      expect(sizes.code.bundleBytes).toBeGreaterThan(500_000);
      expect(sizes.code.groups.three.renderedBytes).toBeGreaterThan(
        sizes.code.groups.runtime.renderedBytes
      );
      expect(sizes.code.groups.three.share + sizes.code.groups.runtime.share).toBeGreaterThan(0.9);
      expect(sizes.code.groups.project.modules).toBeGreaterThan(0);
      expect(sizes.code.groups.assets.modules).toBe(1);
      expect(Object.keys(sizes.code.packages)).toContain('three');
      expect(Object.keys(sizes.code.packages)).not.toContain('yaml');
      expect(Object.keys(sizes.code.packages)).not.toContain('postprocessing');
      expect(sizes.code.largestModules[0].id).toMatch(/^three\//);
      expect(sizes.code.largestModules.some(m => m.id.startsWith('@pix3/runtime/src/'))).toBe(true);
      expect(sizes.strip).toMatchObject({
        enabled: true,
        keep: [],
        dependencies: {},
        dependencyImports: [],
      });
      expect(sizes.strip.stripped).toEqual(record?.stripped);
      expect(sizes.libraries.yaml).toMatch(/^stub/);
      expect(sizes.libraries.GLTFLoader).toMatch(/^stub/);
      expect(sizes.libraries.postprocessing).toMatch(/^stub/);
      expect(sizes.assets.count).toBe(2);
      expect(sizes.assets.entries.map(entry => entry.path)).toEqual([
        'scenes/main.pix3scene',
        'sprites/dot.png',
      ]);
      expect(sizes.assets.entries[1].rawBytes).toBe(DOT_PNG.byteLength);
      expect(sizes.assets.base64Bytes).toBeGreaterThan(sizes.assets.rawBytes);
    },
    BUILD_TIMEOUT_MS
  );

  it(
    'ships the autoloads of pix3project.yaml with their script (the player builds them)',
    async () => {
      const root = project({
        ...FIXTURE_FILES,
        'pix3project.yaml': FIXTURE_MANIFEST.replace(
          'autoloads: []',
          'autoloads:\n  - singleton: Counter\n    scriptPath: scripts/Counter.ts\n'
        ),
        'scripts/Counter.ts':
          "import { Script } from '@pix3/runtime';\nexport class Counter extends Script {\n  count = 0;\n  onUpdate(): void { this.count += 1; (globalThis as { __autoloadMarker?: number }).__autoloadMarker = this.count; }\n}\n",
      });
      const page = html(await runBuild(root));
      // The player hands the manifest's list to the runner (string quotes vary with the minifier).
      expect(page).toMatch(/singleton:\s*["'`]Counter["'`]/);
      expect(page).toMatch(/scriptPath:\s*["'`]scripts\/Counter\.ts["'`]/);
      expect(page).toMatch(/\.setAutoloads\(/);
      // The class itself is in the bundle (the project-scripts glob), registered as user:Counter.
      expect(page).toContain('__autoloadMarker');
    },
    BUILD_TIMEOUT_MS
  );

  it(
    'keeps a module a script mentions, and strips nothing with strip: false',
    async () => {
      const root = project({
        ...FIXTURE_FILES,
        'scripts/UsesTween.ts':
          "import { Script } from '@pix3/runtime';\nexport class UsesTween extends Script {\n  onStart(): void { void this.scene?.tween; }\n}\n",
      });
      await runBuild(root);
      let record = readBuildRecord(root);
      expect(record?.stripped).not.toContain('core/TweenApi');
      expect(record?.stripped).toContain('nodes/2D/UI/Slider2D');

      await runBuild(root, { strip: false });
      record = readBuildRecord(root);
      expect(record?.stripped).toEqual([]);
      const page = html(join(root, 'dist'));
      expect(page).not.toContain('was stripped from this build');
      // Nothing stubbed: the real parser and loader ship, the scene stays YAML.
      const sizes = report(root);
      expect(Object.keys(sizes.code.packages)).toContain('yaml');
      expect(sizes.libraries.yaml).toBe('bundled');
      expect(sizes.libraries.GLTFLoader).toBe('bundled');
      expect(embeddedAsset(page, 'scenes/main.pix3scene').toString('utf8')).toContain(
        'type: Group2D'
      );
    },
    BUILD_TIMEOUT_MS
  );

  it(
    'keeps GLTFLoader when a scene or script names a model',
    async () => {
      const root = project({
        ...FIXTURE_FILES,
        'scripts/LoadsModel.ts':
          "import { Script } from '@pix3/runtime';\nexport class LoadsModel extends Script {\n  onStart(): void { void 'res://models/crate.glb'; }\n}\n",
      });
      await runBuild(root);
      expect(report(root).libraries.GLTFLoader).toBe('bundled');
      expect(html(join(root, 'dist'))).not.toContain('GLTFLoader was stripped');
    },
    BUILD_TIMEOUT_MS
  );

  it(
    'boots the entry scene from the option or pix3project.yaml',
    async () => {
      const root = project({
        ...FIXTURE_FILES,
        'scenes/other.pix3scene': FIXTURE_FILES['scenes/main.pix3scene'],
        'scenes/ui/overlay.pix3scene': FIXTURE_FILES['scenes/main.pix3scene'],
      });
      await runBuild(root);
      expect(readBuildRecord(root)?.entryScene).toBe('scenes/main.pix3scene');
      // A `scenes/ui/` overlay is a prefab: shipped (embedded), never navigable. (The scene list
      // itself is constant-folded away once the entry is known, so it is not in the bundle.)
      expect(html(join(root, 'dist'))).toMatch(/[`"']scenes\/ui\/overlay\.pix3scene[`"']/);
      expect(html(join(root, 'dist'))).toMatch(/[`"']scenes\/other\.pix3scene[`"']/);

      await runBuild(root, { entryScene: 'res://scenes/other.pix3scene' });
      expect(readBuildRecord(root)?.entryScene).toBe('scenes/other.pix3scene');
    },
    BUILD_TIMEOUT_MS
  );

  it(
    'compress: the bundle ships gzip + base64 behind a DecompressionStream bootstrap, as an iife',
    async () => {
      const root = project();
      await runBuild(root);
      const plainBytes = readBuildRecord(root)?.bytes as number;

      const dist = await runBuild(root, { compress: true });
      const page = html(dist);
      expect(readdirSync(dist).sort()).toEqual(['index.html', 'index.report.json']);
      // One classic script: the bootstrap. No module script, no blob/data URL, no eval.
      expect(page.match(/<script\b/g)).toHaveLength(1);
      expect(page).not.toMatch(/type="module"/);
      expect(page).toContain("new DecompressionStream('gzip')");
      expect(page).toContain('script.textContent = code');
      expect(page).not.toMatch(/createObjectURL|data:text\/javascript|\beval\(|new Function/);
      // The payload inflates to the whole bundle, wrapped as an iife.
      const payload = /var payload = "([A-Za-z0-9+/=]+)"/.exec(page);
      expect(payload).not.toBeNull();
      const code = gunzipSync(Buffer.from(payload?.[1] as string, 'base64')).toString('utf8');
      expect(code.startsWith('(function(){')).toBe(true);
      expect(code.trimEnd().endsWith('})();')).toBe(true);
      expect(code).toContain('WebGLRenderer');
      expect(code).toContain('Slider2D was stripped from this build');
      expect(code).toContain(DOT_PNG.toString('base64'));
      expect(code).not.toMatch(/import\.meta/);
      // About two thirds off the file.
      const record = readBuildRecord(root);
      expect(record?.bytes).toBeLessThan(plainBytes * 0.45);
      const sizes = report(root);
      expect(sizes.compress.enabled).toBe(true);
      if (sizes.compress.enabled) {
        expect(sizes.compress.bundleBytes).toBe(Buffer.byteLength(code, 'utf8'));
        expect(sizes.compress.base64Bytes).toBe((payload?.[1] as string | undefined)?.length);
        expect(sizes.compress.ratio).toBeLessThan(0.4);
        expect(sizes.compress.savedBytes).toBeGreaterThan(plainBytes * 0.5);
      }
    },
    BUILD_TIMEOUT_MS
  );

  it(
    'ships a second page as it is: from public/, or emitted by a plugin of the project (Lakes)',
    async () => {
      const rules =
        '<!doctype html><html><head><script>document.title = "Rules"</script></head><body>No network needed.</body></html>';
      const root = project({ ...FIXTURE_FILES, 'public/credits.html': rules });
      const emitsRules: Plugin = {
        name: 'rules',
        generateBundle() {
          // Bytes, as `readFileSync()` gives them: the inliner takes text only.
          this.emitFile({ type: 'asset', fileName: 'rules.html', source: Buffer.from(rules) });
        },
      };
      const dist = await runBuild(root, {}, { plugins: [pix3({ compress: true }), emitsRules] });
      expect(readFileSync(join(dist, 'rules.html'), 'utf8')).toBe(rules);
      expect(readFileSync(join(dist, 'credits.html'), 'utf8')).toBe(rules);
      expect(html(dist)).toContain("new DecompressionStream('gzip')");
      // Its words are not the game's: no multiplayer for the page's "network".
      expect(report(root).libraries.network).toBe('no-op');
    },
    BUILD_TIMEOUT_MS
  );

  it(
    'names the files beside the page in the log and the record',
    async () => {
      const page = '<!doctype html><title>Privacy</title>No network, no analytics.';
      const root = project({
        ...FIXTURE_FILES,
        'public/privacy.html': page,
        'public/pictures/board.png': DOT_PNG,
        // A pages branch checked out in `dist/`: Vite empties the folder around it.
        'dist/.git/HEAD': 'ref: refs/heads/pages',
      });
      const lines: string[] = [];
      const customLogger = { ...createLogger('silent'), info: (line: string) => lines.push(line) };
      const copiesRules: Plugin = {
        name: 'rules',
        writeBundle({ dir }) {
          writeFileSync(join(dir as string, 'rules.html'), page);
        },
      };
      await runBuild(
        root,
        {},
        { plugins: [pix3(), copiesRules], customLogger, build: { sourcemap: true } }
      );
      expect(readBuildRecord(root)?.beside).toEqual([
        'pictures/board.png',
        'privacy.html',
        'rules.html',
      ]);
      expect(lines.join('\n')).toContain(
        "index.html is not alone, beside it: pictures/, privacy.html, rules.html. Upload the whole folder, or set pix3({ build: 'zip' })"
      );

      // The zip holds them all; what it leaves in a folder Vite does not empty is not the page's.
      await runBuild(root, { build: 'zip' });
      expect(readBuildRecord(root)?.beside).toBeUndefined();
      const kept = { build: { emptyOutDir: false } };
      await runBuild(root, {}, kept);
      expect(readBuildRecord(root)?.beside).toEqual(['pictures/board.png', 'privacy.html']);

      // Without a public folder `public/` is a folder of the project like any other.
      await runBuild(root, {}, { ...kept, publicDir: false });
      expect(readBuildRecord(root)?.beside).toBeUndefined();
      expect(report(root).libraries.network).toMatch(/^bundled/);
    },
    BUILD_TIMEOUT_MS
  );

  it(
    'refuses a second input with the way out, and takes one input under any spelling',
    async () => {
      const root = project({ ...FIXTURE_FILES, 'rules.html': '<!doctype html>Rules' });
      const buildOf = (input: string | string[] | Record<string, string>): Promise<string> =>
        runBuild(root, {}, { build: { rollupOptions: { input } } });
      await expect(buildOf({ main: 'index.html', rules: 'rules.html' })).rejects.toThrow(
        /2 inputs \(index\.html, rules\.html\): put the other page into public\/.* pix3\(\{ build: 'zip' \}\)/
      );
      for (const input of ['index.html', ['index.html'], { main: 'index.html' }]) {
        const files = readdirSync(await buildOf(input)).sort();
        expect(files).toEqual(['index.html', 'index.report.json']);
      }
    },
    BUILD_TIMEOUT_MS
  );
});

describe('build: a dependency that imports @pix3/runtime (N11, plan §B.6 item 2)', () => {
  it(
    'keeps what a declared dependency imports by name: GeometryMesh is not stubbed',
    async () => {
      const { files, options } = withLib(NAMED_IMPORT_LIB, 'makeBox');
      const root = project(files, options);
      await runBuild(root);
      const record = readBuildRecord(root);
      // Strip is on (the P1 rule switched it off for any such dependency), the named import kept.
      expect(record?.stripped).toContain('nodes/2D/UI/Slider2D');
      expect(record?.stripped).not.toContain('nodes/3D/GeometryMesh');
      const page = html(join(root, 'dist'));
      expect(page).not.toContain('GeometryMesh was stripped');
      expect(page).toContain('Slider2D was stripped');
      const sizes = report(root);
      expect(sizes.strip.dependencies).toEqual({ 'named-import-lib': 1 });
      expect(sizes.strip.dependencyImports).toEqual(['GeometryMesh']);
    },
    BUILD_TIMEOUT_MS
  );

  it(
    'import * as: strip goes off with a message naming pix3({ strip: { keep } }); keep turns it back on',
    async () => {
      const { files, options } = withLib(NAMESPACE_IMPORT_LIB, 'makeBox');
      const root = project(files, options);
      await runBuild(root);
      let record = readBuildRecord(root);
      expect(record?.stripped).toEqual([]);
      let sizes = report(root);
      expect(sizes.strip.enabled).toBe(false);
      expect(sizes.strip.reason).toContain(
        "namespace-import-lib/index.js: import * as pix3 from '@pix3/runtime'"
      );
      expect(sizes.strip.reason).toContain('pix3({ strip: { keep:');
      expect(html(join(root, 'dist'))).not.toContain('was stripped from this build');

      await runBuild(root, { strip: { keep: ['GeometryMesh'] } });
      record = readBuildRecord(root);
      expect(record?.stripped).toContain('nodes/2D/UI/Slider2D');
      expect(record?.stripped).not.toContain('nodes/3D/GeometryMesh');
      sizes = report(root);
      expect(sizes.strip.enabled).toBe(true);
      expect(sizes.strip.keep).toEqual(['GeometryMesh']);
      expect(sizes.strip.reason).toContain('stripping anyway');
    },
    BUILD_TIMEOUT_MS
  );

  it(
    'the transform net: a dependency that never declared the runtime fails the build with the fix',
    async () => {
      const { files, options } = withLib(UNDECLARED_IMPORT_LIB, 'makeSlider', false);
      const root = project(files, options);
      await expect(runBuild(root)).rejects.toThrow(
        /undeclared-import-lib\/index\.js imports Slider2D from @pix3\/runtime, which this build stripped[\s\S]*pix3\(\{ strip: \{ keep \} \}\)/
      );
      // Named, it builds and keeps the module.
      await runBuild(root, { strip: { keep: ['Slider2D'] } });
      expect(readBuildRecord(root)?.stripped).not.toContain('nodes/2D/UI/Slider2D');
      expect(html(join(root, 'dist'))).not.toContain('Slider2D was stripped');
    },
    BUILD_TIMEOUT_MS
  );
});

describe('build: what keeps a stripped module or a library stub (review findings)', () => {
  const script = (
    name: string,
    body: string,
    imports = "import { Script } from '@pix3/runtime';"
  ) =>
    `${imports}\nexport class ${name} extends Script {\n  onStart(): void {\n    ${body}\n  }\n}\n`;

  it(
    'a project script importing postprocessing itself gets the real library, and so does the runtime',
    async () => {
      const root = project({
        ...FIXTURE_FILES,
        'scripts/Fx.ts': script(
          'Fx',
          'void new EffectComposer();',
          "import { Script } from '@pix3/runtime';\nimport { EffectComposer } from 'postprocessing';"
        ),
      });
      await runBuild(root);
      const page = html(join(root, 'dist'));
      expect(page).not.toContain('postprocessing was stripped from this build');
      expect(report(root).libraries.postprocessing).toBe('bundled (static import)');
      expect(Object.keys(report(root).code.packages)).toContain('postprocessing');
    },
    BUILD_TIMEOUT_MS
  );

  it(
    'a dependency importing GLTFLoader gets the real loader (only the runtime importer is stubbed)',
    async () => {
      const { files, options } = withLib(GLTF_LIB, 'makeLoader', false);
      const root = project(
        {
          ...files,
          // Called, so the loader survives tree-shaking.
          'scripts/UsesLib.ts': script(
            'UsesLib',
            '(globalThis as { loader?: unknown }).loader = makeLoader();',
            "import { Script } from '@pix3/runtime';\nimport { makeLoader } from 'model-kit';"
          ),
        },
        options
      );
      await runBuild(root);
      // The real loader is in the bundle for the library (the extension table is its body).
      expect(html(join(root, 'dist'))).toContain('KHR_materials');
    },
    BUILD_TIMEOUT_MS
  );

  it(
    'a behaviour attached from code keeps the service it reaches through scene.physics2d',
    async () => {
      const root = project({
        ...FIXTURE_FILES,
        'scripts/AddsBody.ts': script(
          'AddsBody',
          'this.node?.addComponent(new PhysicsBody2DBehavior());',
          "import { Script, PhysicsBody2DBehavior } from '@pix3/runtime';"
        ),
      });
      await runBuild(root);
      const stripped = readBuildRecord(root)?.stripped ?? [];
      expect(stripped).not.toContain('behaviors/PhysicsBody2DBehavior');
      expect(stripped).not.toContain('core/Physics2DService');
      expect(html(join(root, 'dist'))).not.toContain('Physics2DService was stripped');
    },
    BUILD_TIMEOUT_MS
  );

  it(
    'a non-class export (pointInPolygon) keeps its module, from a script or a declared library',
    async () => {
      const fromScript = project({
        ...FIXTURE_FILES,
        'scripts/Hit.ts': script(
          'Hit',
          'void pointInPolygon;',
          "import { Script, pointInPolygon } from '@pix3/runtime';"
        ),
      });
      await runBuild(fromScript);
      expect(readBuildRecord(fromScript)?.stripped).not.toContain('core/collision-shapes-2d');
      expect(html(join(fromScript, 'dist'))).not.toContain('pointInPolygon was stripped');

      const { files, options } = withLib(POLYGON_LIB, 'inside');
      const fromLib = project(files, options);
      await runBuild(fromLib);
      expect(readBuildRecord(fromLib)?.stripped).not.toContain('core/collision-shapes-2d');
      expect(readBuildRecord(fromLib)?.stripped).toContain('nodes/2D/UI/Slider2D');
    },
    BUILD_TIMEOUT_MS
  );

  it(
    'the transform net knows every stubbed value export, not only the keep-names',
    async () => {
      const { files, options } = withLib(UNDECLARED_POLYGON_LIB, 'inside', false);
      const root = project(files, options);
      await expect(runBuild(root)).rejects.toThrow(
        /undeclared-polygon-lib\/index\.js imports pointInPolygon from @pix3\/runtime, which this build stripped/
      );
    },
    BUILD_TIMEOUT_MS
  );

  it(
    'a library script reaching scene.tween / scene.physics2d keeps them (its text is scanned)',
    async () => {
      const { files, options } = withLib(SCENE_API_LIB, 'pulse');
      const root = project(files, options);
      await runBuild(root);
      const stripped = readBuildRecord(root)?.stripped ?? [];
      expect(stripped).not.toContain('core/TweenApi');
      expect(stripped).not.toContain('core/Physics2DService');
      expect(stripped).toContain('nodes/2D/UI/Slider2D');
    },
    BUILD_TIMEOUT_MS
  );

  it(
    'resolve.preserveSymlinks still strips (real paths compared), and the report says what was',
    async () => {
      const root = project();
      await runBuild(root, {}, { resolve: { preserveSymlinks: true } });
      const page = html(join(root, 'dist'));
      expect(page).toContain('Slider2D was stripped from this build');
      expect(page).toContain('GLTFLoader was stripped from this build');
      const sizes = report(root);
      expect(sizes.strip.enabled).toBe(true);
      expect(sizes.strip.stripped).toContain('nodes/2D/UI/Slider2D');
      expect(sizes.libraries.GLTFLoader).toMatch(/^stub/);
      expect(sizes.libraries.yaml).toMatch(/^stub/);
    },
    BUILD_TIMEOUT_MS
  );

  it(
    'a model named in upper case (crate.GLB) keeps GLTFLoader',
    async () => {
      const root = project({
        ...FIXTURE_FILES,
        'scripts/LoadsModel.ts': script('LoadsModel', "void 'res://models/crate.GLB';"),
      });
      await runBuild(root);
      expect(report(root).libraries.GLTFLoader).toBe('bundled');
    },
    BUILD_TIMEOUT_MS
  );
});

describe('build: zip', () => {
  it(
    'archives the plain build with the assets beside index.html, nothing inlined',
    async () => {
      const root = project({ ...FIXTURE_FILES, 'public/rules.html': '<!doctype html>Rules' });
      const dist = await runBuild(root, { build: 'zip' });
      const record = readBuildRecord(root);
      expect(record?.format).toBe('zip');
      expect(record?.path).toBe(join(dist, 'Fixture Game.zip'));
      expect(record?.report).toBe(join(dist, 'Fixture Game.report.json'));
      const entries = unzipSync(new Uint8Array(readFileSync(record?.path as string)));
      const names = Object.keys(entries).sort();
      expect(names).toContain('index.html');
      expect(names).toContain('rules.html');
      expect(names).toContain('scenes/main.pix3scene');
      expect(names).toContain('sprites/dot.png');
      expect(names.some(name => name.endsWith('.js'))).toBe(true);
      expect(names).not.toContain('Fixture Game.zip');
      expect(names).not.toContain('Fixture Game.report.json');
      expect(Buffer.from(entries['sprites/dot.png'])).toEqual(DOT_PNG);
      // The scene beside index.html is the JSON document (the runtime's `yaml` is the stub).
      const scene = JSON.parse(Buffer.from(entries['scenes/main.pix3scene']).toString('utf8')) as {
        root: { id: string }[];
      };
      expect(scene.root[0].id).toBe('stage');
      const page = Buffer.from(entries['index.html']).toString('utf8');
      // Not single-file: the script is a separate chunk, loaded by a relative URL.
      expect(page).toMatch(/<script type="module" crossorigin src="\.\/[^"]+\.js"/);
      expect(page).not.toContain(DOT_PNG.toString('base64'));
      // Strip applies to every format.
      const code = names
        .filter(name => name.endsWith('.js'))
        .map(name => Buffer.from(entries[name]).toString('utf8'))
        .join('');
      expect(code).toContain('Slider2D was stripped from this build');
      expect(code).toContain('GLTFLoader was stripped from this build');
      expect(code).not.toMatch(/YAMLParseError|LineCounter/);
      const sizes = report(root);
      expect(sizes.format).toBe('zip');
      expect(sizes.compress).toEqual({ enabled: false });
      expect(sizes.assets.entries.map(entry => entry.path)).toEqual([
        'scenes/main.pix3scene',
        'sprites/dot.png',
      ]);
      expect(sizes.code.groups.three.renderedBytes).toBeGreaterThan(0);
    },
    BUILD_TIMEOUT_MS
  );
});

describe('build: false', () => {
  it(
    'leaves vite build alone: module script, assets dir, no record, no stubs',
    async () => {
      const root = project();
      const dist = await runBuild(root, { build: false });
      expect(readBuildRecord(root)).toBeNull();
      expect(existsSync(join(root, '.pix3', 'build.json'))).toBe(false);
      expect(readdirSync(dist).some(name => name.endsWith('.report.json'))).toBe(false);
      const page = html(dist);
      expect(page).toMatch(/<script type="module" crossorigin src="\/assets\//);
      const chunks = readdirSync(join(dist, 'assets')).filter(name => name.endsWith('.js'));
      expect(chunks.length).toBeGreaterThan(0);
      const code = chunks.map(name => readFileSync(join(dist, 'assets', name), 'utf8')).join('');
      expect(code).not.toContain('was stripped from this build');
      // The player's modules still generate (scene manifest, no embedded assets).
      expect(code).toContain('scenes/main.pix3scene');
    },
    BUILD_TIMEOUT_MS
  );
});
